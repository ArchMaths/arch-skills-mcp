// End-to-end tests against the real Arch page (needs Chrome/Chromium).
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, mkdtempSync, copyFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inflateSync} from 'node:zlib';
import {ArchEngine} from '../src/engine.js';
import {decompile} from '../src/decompile.js';
import {convertSvg} from '../src/svg/index.js';
import {archOver, archShown, CLEAR} from '../src/svg/layers.js';

const engine = new ArchEngine({keepWarm: true});
after(() => engine.close());
const example = name => readFileSync(new URL(`../examples/${name}`, import.meta.url), 'utf8');
const byName = (result, name) => result.objects.find(o => o.name === name);

for (const file of readdirSync(new URL('../examples/', import.meta.url)).filter(f => f.endsWith('.arch') && f !== 'bad.arch')) {
    test(`example ${file} builds, reloads identically, and has no warnings`, async () => {
        const result = await engine.run(example(file), {screenshot: true});
        assert.deepEqual(result.errors, []);
        assert.ok(result.ok);
        assert.ok(result.png && result.png.length > 10000, 'screenshot captured');
        const state = JSON.parse(result.json);
        assert.ok(Array.isArray(state.entries) && state.entries.length === result.objects.length);
        const unexpected = result.warnings.filter(w => !/Arch also created/.test(w.message));
        assert.deepEqual(unexpected, []);
    });
}

test('computed values are correct', async () => {
    const result = await engine.run(example('parabola-tangents.arch'));
    assert.equal(byName(result, 'I').details, '(1.414, 2.000)');
    assert.equal(byName(result, 'J').details, '(-1.414, 2.000)');
    assert.equal(byName(result, 't1').details, 'y = 2.00x - 1.00');
    assert.deepEqual(result.refs, {parab: 'func1', level: 'func2'});
});

test('slider, autoplay, style and view options reach the save file', async () => {
    const result = await engine.run(example('circle-motion.arch'));
    const state = JSON.parse(result.json);
    const a = state.entries.find(e => e.name === 'a');
    assert.deepEqual([a.value, a.min, a.max, a.step, a.playMode, a.playState], [0.1, 0, 1, 0.0025, 1, 1]);
    const op = state.entries.find(e => e.name === 'op');
    assert.equal(op.lineDash, 'long');
    const px = state.entries.find(e => e.name === 'Px');
    assert.deepEqual([px.labelMode, px.labelText], ['label', 'foot']);
    assert.equal(state.name, 'Circular motion');
    assert.equal(state.gridStyle, 'dots');
    assert.deepEqual(state.viewportCenter2D, {x: 0, y: 0});
});

test('mistakes are reported per line and nothing is marked ok', async () => {
    const result = await engine.run(example('bad.arch'));
    assert.equal(result.ok, false);
    const lines = result.errors.map(e => e.line);
    assert.deepEqual(lines, [3, 5, 6, 7]);
    // Arch 12202 refuses the taken name (earlier builds renamed the new variable to a_1).
    assert.match(result.errors[0].message, /"a" is already taken by a variable that line 2 auto-created/);
    assert.match(result.errors[1].message, /unknown name\(s\) "cc"/);
    assert.match(result.errors[2].message, /"A", "B"/);
    // Since Arch 12201, Arch keeps unreadable input as a text note; the tool reports it as an error.
    assert.match(result.errors[3].message, /could not read "sin\(": unbalanced brackets/);
    assert.ok(result.warnings.some(w => w.line === 2 && /auto-created variable a=1/.test(w.message)));
});

test('refs cannot shadow existing names or built-ins', async () => {
    const result = await engine.run('point(A,1,1)\ny=x | ref=A\ny=2x | ref=sin\ny=3x | ref=k\ny=4x | ref=k');
    assert.deepEqual(result.errors.map(e => e.line), [2, 3, 5]);
});

test('decompiled save files rebuild to the same objects', async () => {
    const first = await engine.run(example('feature-tour.arch'));
    assert.ok(first.ok);
    const {script} = decompile(first.json);
    const second = await engine.run(script);
    assert.deepEqual(second.errors, []);
    const key = o => JSON.stringify([o.expression, o.details, o.value, o.color, o.thickness, o.visible, o.min, o.max, o.step, o.playMode]);
    assert.deepEqual(second.objects.map(key), first.objects.map(key));
    const a = JSON.parse(first.json), b = JSON.parse(second.json);
    for (const field of ['name', 'scale', 'viewportCenter2D', 'gridStyle', 'tmin', 'tmax', 'showPointLabels'])
        assert.deepEqual(b[field], a[field], field);
    a.entries.forEach((entry, i) => {
        for (const field of ['lineDash', 'labelMode', 'labelText', 'dragEnabled', 'playState', 'autoNumber'])
            assert.deepEqual(b.entries[i][field], entry[field], `${entry.expr} ${field}`);
    });
});

test('operators, text boxes, frames and the global script reach the save file', async () => {
    const result = await engine.run(example('js-frames-text.arch'));
    assert.deepEqual(result.errors, []);
    assert.equal(byName(result, 'P').details, '(1.000, 1.000)');           // clamp(2 sin 1, -1, 1) = 1
    assert.ok(result.scriptPng && result.scriptPng.length > 10000, 'second screenshot after running @script');
    assert.deepEqual(result.scriptPreview, {seconds: 2, problems: []});
    assert.equal(result.texts[1].shown, 'P = (1, 1)\\nsq(a) = 1');
    const state = JSON.parse(result.json);
    assert.deepEqual([state.showPlaybackControls, state.totalFrames, state.playbackFPS, state.currentFrame], [true, 3, 1, 0]);
    assert.deepEqual(state.entries.filter(e => e.displayFrame).map(e => [e.name, e.displayFrame]), [['L', 1], ['R', 1], ['s', 2], ['c', 3]]);
    assert.deepEqual(state.entries.filter(e => e.bodyJs).map(e => e.name), ['clamp', 'sq']);
    assert.match(state.globalScript, /arch\.valuesetting\('a'/);
    assert.equal(state.annotations.length, 2);
    assert.ok(state.annotations[1].content.startsWith('<smart>'));
});

test('JavaScript problems are reported, and loops time out', async () => {
    const run = src => engine.run(src, {screenshot: false, timeoutMs: 4000});
    const cases = [
        // Arch 12201+ runs scripts in QuickJS, whose messages differ from Chrome's.
        ['y=x\n@script\nundefinedThing.go();\n@end', 2, /error in @script.*undefinedThing'? is not defined/],
        ['y=x\n@script\nsetTimeout(() => { arch.nosuchfunction(1); }, 100);\n@end', 2, /not a function/],
        ['y=x\n@script\nfetch("https://example.com/");\n@end', 2, /blocked by Arch's script sandbox/],
        ['y=x\n@script\nlet = = 3;\n@end', 2, /syntax error/],
        ['y=x\n@script\nwhile (true) {}\n@end', 2, /did not finish within 4 s/],
        ['@operator bad(u)\n  return u +* 2;\n@end', 1, /syntax error in operator bad/],
        ['@operator spin(u)\n  while (true) {}\n@end\ny=spin(x)', 1, /did not finish within 4 s.*spin \(line 1\)/],
        ['@operator sin(u)\n  return u;\n@end', 1, /built-in name/],
    ];
    for (const [src, line, pattern] of cases) {
        const result = await run(src);
        assert.equal(result.ok, false, src);
        assert.equal(result.errors[0].line, line, src);
        assert.match(result.errors[0].message, pattern, src);
    }
    const thrower = await run('@operator boom(u)\n  throw new Error("kaboom");\n@end\ny=boom(x)');
    assert.ok(thrower.ok);
    assert.ok(thrower.warnings.some(w => w.line === 1 && /boom threw "kaboom" \d+ time/.test(w.message)));
});

test('a page that crashes (e.g. out of memory) fails the run at once instead of hanging it', async () => {
    const crashing = new ArchEngine();
    try {
        const load = crashing._loadPage.bind(crashing);
        crashing._loadPage = async () => {
            const slot = await load();
            const cdp = await slot.context.newCDPSession(slot.page);
            cdp.send('Page.crash').catch(() => {});
            await slot.crashed;
            return slot;
        };
        const started = Date.now();
        const result = await crashing.run('y=x^2', {screenshot: true, timeoutMs: 60000});
        assert.equal(result.ok, false);
        assert.match(result.errors[0].message, /Building the scene failed: the browser page crashed/);
        assert.ok(Date.now() - started < 30000, 'did not wait for the timeout');
    } finally {
        await crashing.close();
    }
});

test('the page can reach neither local files nor the network', async () => {
    const slot = await engine.acquire();
    try {
        // Arch 2.0.09+ loads its code from /arch-assets/ (2.0.09 also /gamma/assets/); those folders are all the page gets.
        const asset = '/' + readdirSync(new URL('../arch-assets/', import.meta.url), {recursive: true}).find(f => String(f).endsWith('.js')).replace(/\\/g, '/');
        const probe = await slot.page.evaluate(async asset => {
            const tryFetch = url => fetch(url).then(r => r.ok ? 'reached' : 'blocked', () => 'blocked');
            const repo = ['/package.json', '/src/engine.js', '/README.md', '/arch-assets/%2e%2e/package.json',
                '/arch-assets/..%2fpackage.json', '/gamma/%2e%2e/src/engine.js', '/arch-assets/%2e%2e/%2e%2e/etc/hosts'];
            return {secure: isSecureContext, file: await tryFetch('file:///etc/hosts'), net: await tryFetch('https://example.com/'),
                arch: await tryFetch('/arch-assets' + asset), repo: await Promise.all(repo.map(tryFetch))};
        }, asset);
        assert.deepEqual(probe, {secure: true, file: 'blocked', net: 'blocked', arch: 'reached', repo: Array(7).fill('blocked')});
    } finally {
        await slot.context.close();
    }
});

test('pages open without Arch 2.1\'s tour banner, with the plot area beside the sidebar', async () => {
    const slot = await engine.acquire();
    try {
        const state = await slot.page.evaluate(() => {
            const invite = document.getElementById('arch-tour-invite');
            const r = window.archInstance.canvasContainer.getBoundingClientRect();
            return {banner: Boolean(invite && !invite.hidden), right: r.right, width: r.width, height: r.height};
        });
        assert.equal(state.banner, false);
        // svg2arch fits pictures to this area (CANVAS in src/svg/index.js).
        assert.deepEqual({right: state.right, width: state.width, height: state.height}, {right: 1280, width: 870, height: 800});
    } finally {
        await slot.context.close();
    }
});

test('a split Arch build copied without its asset folders fails at once with the reason', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arch-split-'));
    const lone = new ArchEngine({htmlPath: join(dir, 'index.html')});
    try {
        copyFileSync(new URL('../index.html', import.meta.url), join(dir, 'index.html'));
        await assert.rejects(lone.run('y=x', {screenshot: false}), /arch-assets\/, which must sit next to index\.html/);
    } finally {
        await lone.close();
        rmSync(dir, {recursive: true, force: true});
    }
});

test('decompiling a file with operators, frames, text and a script rebuilds identically', async () => {
    const first = await engine.run(example('js-frames-text.arch'), {screenshot: false});
    const second = await engine.run(decompile(first.json).script, {screenshot: false});
    assert.deepEqual(second.errors, []);
    const pick = s => JSON.stringify([s.globalScript, s.showPlaybackControls, s.totalFrames, s.playbackFPS, s.currentFrame,
        s.annotations, s.entries.map(e => [e.expr, e.displayFrame, e.bodyJs, e.color, e.min, e.max, e.step])]);
    assert.equal(pick(JSON.parse(second.json)), pick(JSON.parse(first.json)));
});

test('length labels after curves draw without internal errors (an Arch bug fixed in 12202)', async () => {
    for (const source of ['y=x\npoint(A,0,0)\npoint(B,1,0)\nlength(d,A,B)', 'point(A,0,0)\npoint(B,1,0)\ny=x\nlength(d,A,B)']) {
        const result = await engine.run(source, {screenshot: false});
        assert.ok(result.ok, source);
        assert.deepEqual(result.warnings, [], source);
    }
});

const pngSize = png => [png.readUInt32BE(16), png.readUInt32BE(20)];

test('screenshots can be rendered at a smaller scale, including after @script', async () => {
    const result = await engine.run('a=0\ny=a*x\n@script\nsetInterval(() => arch.valuesetting(\'a\', 1), 50);\n@end', {screenshotScale: 0.5});
    assert.ok(result.ok);
    assert.deepEqual(pngSize(result.png), [640, 400]);
    assert.deepEqual(pngSize(result.scriptPng), [640, 400]);
    assert.deepEqual(pngSize((await engine.run('y=x', {screenshot: true})).png), [1280, 800]);
});

test('parametric curves and surfaces with their own parameters (Arch 12201+)', async () => {
    const result = await engine.run([
        'a=0.5',
        '(cos(u),sin(u),u,0,2*pi*a) | ref=arc',                                  // tuple curve
        'x=cos(q),y=sin(q){q,0,pi} | ref=half',                                   // brace curve
        'y=x^2 | ref=v',                                                          // a ref named like a parameter
        'surface(sin(u)*cos(v),sin(u)*sin(v),cos(u),u,0,pi,v,0,2*pi) | ref=ball', // v stays the parameter
        'x=u,y=v,z=u*v{u,-1,1,v,-1,a} | ref=saddle',                              // brace surface, range uses a
        '@view 3d center=0,0,1.5'
    ].join('\n'), {screenshot: false});
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
    const state = JSON.parse(result.json);
    const saved = expr => state.entries.find(e => e.expr === expr);
    assert.deepEqual(saved('(cos(u),sin(u),u,0,2*pi*a)').parametricParameters, [{name: 'u', minExpr: '0', maxExpr: '2*pi*a', global: false}]);
    assert.equal(saved('x=cos(q),y=sin(q){q,0,pi}').plotType, 'parametric');
    assert.equal(saved('surface(sin(u)*cos(v),sin(u)*sin(v),cos(u),u,0,pi,v,0,2*pi)').plotType, 'parametricSurface');
    assert.deepEqual(saved('x=u,y=v,z=u*v{u,-1,1,v,-1,a}').parametricParameters.map(p => [p.name, p.minExpr, p.maxExpr]),
        [['u', '-1', '1'], ['v', '-1', 'a']]);
    assert.ok(Math.abs(state.offset3DZ * state.scale3D - 1.5) < 1e-9, 'z shift of the 3D view is saved');
    const again = decompile(result.json).script;
    assert.match(again, /@view 3d .*center=0,0,1\.5/);
});

test('lean builds leave out the expanded formulas of objects that call functions, and Arch rebuilds them', async () => {
    const source = [
        'g(u)=1+0.3*cos(3*u)',
        'h(u,v)=g(u)*g(v)',
        'surface(h(u,v)*sin(u)*cos(v),h(u,v)*sin(u)*sin(v),h(u,v)*cos(u),u,0,pi,v,0,2*pi) | ref=lumpy',
        '(cos(t),sin(t),t,0,2*pi) | ref=plain',
        '@view 3d'
    ].join('\n');
    const full = await engine.run(source, {screenshot: false});
    const lean = await engine.run(source, {screenshot: false, lean: true});
    assert.deepEqual(lean.errors, []);
    assert.ok(lean.ok);
    assert.equal(lean.lean.stripped, 1);
    const entry = (state, expr) => JSON.parse(state).entries.find(e => e.expr && e.expr.startsWith(expr));
    assert.ok(entry(full.json, 'surface(').processedExprX.length > entry(lean.json, 'surface(').expr.length);
    assert.equal(entry(lean.json, 'surface(').processedExprX, undefined);
    assert.ok(entry(lean.json, '(cos(t)').processedExprX, 'an object that calls no custom function keeps its expanded formula');
    assert.ok(lean.json.length < full.json.length);
});

test('implicitPrecision reaches the save file and decompiles back', async () => {
    const result = await engine.run('surface(sin(u)*cos(v),sin(u)*sin(v),cos(u),u,0,pi,v,0,2*pi) | ref=ball\n@view 3d\n@set implicitPrecision=10', {screenshot: false});
    assert.deepEqual(result.errors, []);
    assert.equal(JSON.parse(result.json).implicitPrecisionStep, 2);
    assert.match(decompile(result.json).script, /^@set .*implicitPrecision=10(?: |$)/m);
});

test('unreadable lines and empty parameter ranges are reported', async () => {
    const bad = await engine.run('y=2x+\n(cos(u),sin(u),u,0,u)\ncurve(cos(u),sin(u),u,0,1,v,0,1)', {screenshot: false});
    assert.deepEqual(bad.errors.map(e => e.line), [1, 2, 3]);
    assert.ok(bad.errors.every(e => /could not read .*text note/.test(e.message)));
    assert.match(bad.errors[1].message, /range bound cannot use its own parameter/);
    assert.match(bad.errors[2].message, /tuple has 2, 3, 5, 6 or 9 items/);
    assert.ok(!bad.objects.some(o => o.type === 'text'), 'no text notes were left behind');
    const empty = await engine.run('a=2\n(cos(u),sin(u),u,u,a,1,v,0,1)\n@view 3d', {screenshot: false});
    assert.ok(empty.ok);
    assert.ok(empty.warnings.some(w => w.line === 2 && /not drawn.*min < max.*u 2\.\.1/.test(w.message)));
});

test('t can name a variable or an operator (Arch 12201+)', async () => {
    const result = await engine.run('t=2\ny=t*x\n@operator twice(t)\n  return 2 * t;\n@end\ny=twice(x)', {screenshot: false});
    assert.deepEqual(result.errors, []);
    assert.equal(byName(result, 't').value, 2);
});

test('an SVG drawing converts to inequality layers that build, reload identically and keep their drawing order', async () => {
    const svg = readFileSync(new URL('../examples/svg/lighthouse.svg', import.meta.url), 'utf8');
    const conversion = convertSvg(svg, {polygons: false});
    const result = await engine.run(conversion.script, {screenshot: false, timeoutMs: 120000});
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
    assert.ok(result.ok);
    const state = JSON.parse(result.json);
    assert.equal(state.entries.length, conversion.stats.entries);
    // Fills are inequalities; thin strokes and outlines are point lists, drawn exactly.
    const regions = state.entries.filter(e => e.plotType === 'implicit' && e.sign === '<');
    const pointLists = state.entries.filter(e => e.type === 'point_list');
    assert.equal(regions.length + pointLists.length, state.entries.length);
    assert.equal(pointLists.length, conversion.stats.outlineEntries + conversion.stats.lineEntries);
    assert.ok(conversion.stats.outlineEntries > 0 && conversion.stats.lineEntries > 0);
    assert.equal(state.name, 'Lighthouse at dusk');
    assert.deepEqual([state.showAxes, state.gridStyle, state.implicitPrecisionStep, state.autoBreakpointDetectionEnabled, state.orderedDrawingEnabled],
        [false, 'hidden', 5, false, true]);
    // Entries are drawn in script order; the text box comes last, as in the SVG.
    const orders = state.entries.map(e => e.creationOrder);
    assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
    const text = state.annotations.filter(a => a.type === 'text');
    assert.equal(text.length, 1);
    assert.ok(text[0].creationOrder > Math.max(...orders));
    assert.match(decompile(result.json).script, /^@set .*orderedDrawing=true/m);
    // The flattening mode for older Arch builds still builds.
    const flat = await engine.run(convertSvg(svg, {flatten: true}).script, {screenshot: false, timeoutMs: 120000});
    assert.deepEqual(flat.errors, []);
    assert.equal(JSON.parse(flat.json).orderedDrawingEnabled, false);
});

// RGB of pixel (x, y) in an 8-bit RGB or RGBA PNG (no interlacing), as Chrome writes them.
function pixel(png, x, y) {
    const width = png.readUInt32BE(16), type = png[25], bpp = type === 6 ? 4 : 3;
    const chunks = [];
    for (let at = 8; at < png.length;) {
        const length = png.readUInt32BE(at), kind = png.toString('ascii', at + 4, at + 8);
        if (kind === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + length));
        at += 12 + length;
    }
    const raw = inflateSync(Buffer.concat(chunks)), stride = width * bpp;
    let previous = Buffer.alloc(stride);
    for (let row = 0; row <= y; row++) {
        const filter = raw[row * (stride + 1)], line = Buffer.from(raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)));
        for (let i = 0; i < stride; i++) {
            const left = i >= bpp ? line[i - bpp] : 0, up = previous[i], corner = i >= bpp ? previous[i - bpp] : 0;
            const p = left + up - corner, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - corner);
            const predictor = [0, left, up, (left + up) >> 1, pa <= pb && pa <= pc ? left : pb <= pc ? up : corner][filter];
            line[i] = (line[i] + predictor) & 255;
        }
        previous = line;
    }
    return [0, 1, 2].map(k => previous[x * bpp + k]);
}

// Screen pixel of graph point (x, y) for "@view x=-4..4 y=-3..3": the view is fitted into the
// 870x800 canvas right of the sidebar.
const at = (png, x, y) => pixel(png, Math.round(410 + 435 + x * 108.75), Math.round(400 - y * 108.75));
// Screen pixel of SVG point (x, y) in a picture converted with its viewBox centred on the origin.
const svgAt = (png, stats, x, y) => pixel(png, Math.round(410 + 435 + x * stats.pxPerUnit), Math.round(400 + y * stats.pxPerUnit));
const close = (actual, expected, tolerance, what) =>
    assert.ok(actual.every((v, k) => Math.abs(v - expected[k]) <= tolerance), `${what}: ${actual} vs ${expected}`);

test("Arch's ordered drawing stacks fills in creation order and blends them as svg2arch models it", async () => {
    const result = await engine.run([
        'x<0 | color=#ff0000 opacity=1',
        'abs(y)<1 | color=#0000ff opacity=0.5',
        'abs(y+2)<0.5 | color=#00ff00 opacity=1',
        'abs(x+2)<0.5 | color=#ffff00 opacity=1',
        '@view x=-4..4 y=-3..3',
        '@set orderedDrawing=true showAxes=false showAxisNumbers=false gridStyle=hidden'
    ].join('\n'), {timeoutMs: 60000});
    assert.ok(result.ok, JSON.stringify(result.errors));
    const blue = {r: 0, g: 0, b: 1, a: 0.5}, red = {r: 1, g: 0, b: 0, a: 1};
    const expect = stack => { const s = archShown(stack.reduce((gl, c) => archOver(c, gl), CLEAR)); return [s.r, s.g, s.b].map(v => Math.round(Math.min(1, v) * 255)); };
    close(at(result.png, -3, 0), expect([red, blue]), 3, 'translucent blue over red');
    close(at(result.png, 2, 0), expect([blue]), 3, 'translucent blue over the canvas');
    // Later entries cover earlier ones, whatever their grid-scan order.
    close(at(result.png, -2, -2), [255, 255, 0], 3, 'yellow over green over red');
    close(at(result.png, 2, -2), [0, 255, 0], 3, 'green');
});

test('svg2arch shows translucent and near-white paint as the SVG does', async () => {
    const svg = `<svg viewBox="-400 -300 800 600"><rect x="-400" y="-300" width="400" height="600" fill="#1e88e5"/>
        <rect x="-300" y="-250" width="500" height="150" fill="#ffffff" fill-opacity="0.5"/>
        <rect x="-300" y="0" width="500" height="150" fill="#000000" fill-opacity="0.3"/>
        <rect x="-150" y="180" width="300" height="80" fill="#f0f0f0"/></svg>`;
    for (const polygons of [true, false]) {
        const conversion = convertSvg(svg, {polygons});
        const result = await engine.run(conversion.script, {timeoutMs: 60000});
        assert.ok(result.ok, JSON.stringify(result.errors));
        const shot = (x, y) => svgAt(result.png, conversion.stats, x, y);
        const blue = [0x1e, 0x88, 0xe5];
        close(shot(-300, -50), blue, 3, 'blue');
        close(shot(-100, -175), blue.map(v => (v + 255) / 2), 6, 'white 50% over blue');
        close(shot(100, -175), [255, 255, 255], 3, 'white 50% over the canvas');
        close(shot(-100, 75), blue.map(v => v * 0.7), 6, 'black 30% over blue');
        close(shot(100, 75), [178, 178, 178], 6, 'black 30% over the canvas');
        close(shot(-100, 220), [240, 240, 240], 4, 'near-white #f0f0f0 over blue and canvas');
        close(shot(100, 220), [240, 240, 240], 4, 'near-white #f0f0f0 over the canvas');
    }
});

test('svg2arch polygons: holes, islands and separate parts fill exactly, bridges never show', async () => {
    const circle = (cx, cy, r) => `M${cx - r},${cy} a${r},${r} 0 1,0 ${2 * r},0 a${r},${r} 0 1,0 ${-2 * r},0 Z`;
    const svg = `<svg viewBox="-400 -300 800 600">
        <path fill-rule="evenodd" fill="#d00000" d="${circle(-150, 0, 200)} ${circle(-150, 0, 100)} ${circle(-150, 0, 40)}"/>
        <path fill="#0000ff" d="M100,-200 h100 v100 h-100 Z M250,-200 h100 v100 h-100 Z"/>
        <rect x="150" y="-180" width="150" height="60" fill="#00ff00" fill-opacity="0.5"/></svg>`;
    const conversion = convertSvg(svg);
    const result = await engine.run(conversion.script, {timeoutMs: 60000});
    assert.ok(result.ok, JSON.stringify(result.errors));
    assert.deepEqual(result.warnings, []);
    const state = JSON.parse(result.json);
    const polygons = state.entries.filter(e => e.geometryType === 'polygon');
    assert.equal(polygons.length, conversion.stats.polygonEntries);
    assert.ok(polygons.every(p => p.color.a === 100 && p.gammaPolygonFill && p.labelMode === 'none'));
    assert.ok(state.entries.filter(e => e.geometryType === 'point').every(p => p.visible === false && p.labelMode === 'none'));
    const shot = (x, y) => svgAt(result.png, conversion.stats, x, y);
    close(shot(-150, 0), [208, 0, 0], 4, 'island inside the hole');
    close(shot(-150, -150), [208, 0, 0], 4, 'ring');
    close(shot(125, -190), [0, 0, 255], 4, 'first square');
    close(shot(325, -110), [0, 0, 255], 4, 'second square, same shape');
    close(shot(225, -110), [255, 255, 255], 3, 'between the two squares');
    close(shot(175, -150), [0, 128, 128], 6, 'green 50% over blue');
    close(shot(225, -150), [128, 255, 128], 6, 'green 50% over the canvas');
    // Any bridge to the hole or the island crosses this circle inside the hole: every pixel on it stays white.
    for (let i = 0; i < 1440; i++) {
        const t = 2 * Math.PI * i / 1440;
        close(shot(-150 + 70 * Math.cos(t), 70 * Math.sin(t)), [255, 255, 255], 3, `hole at angle ${i / 4} degrees`);
    }
});

test('svg2arch polygons: the lighthouse builds, reloads identically and decompiles back', async () => {
    const svg = readFileSync(new URL('../examples/svg/lighthouse.svg', import.meta.url), 'utf8');
    const conversion = convertSvg(svg);
    const result = await engine.run(conversion.script, {screenshot: false, timeoutMs: 120000});
    assert.ok(result.ok, JSON.stringify(result.errors));
    assert.deepEqual(result.warnings, []);
    const state = JSON.parse(result.json);
    assert.equal(state.entries.length, conversion.stats.entries);
    assert.equal(state.entries.filter(e => e.geometryType === 'polygon').length, conversion.stats.polygonEntries);
    const again = await engine.run(decompile(result.json).script, {screenshot: false, timeoutMs: 120000});
    assert.ok(again.ok, JSON.stringify(again.errors));
    const fills = s => JSON.parse(s).entries.filter(e => e.geometryType === 'polygon').map(e => [e.expr, e.gammaPolygonFill, e.color]);
    assert.deepEqual(fills(again.json), fills(result.json));
});

test('runs of literal points are added together, and unusual lines still get their own checks', async () => {
    const plain = Array.from({length: 40}, (_, i) => `point(Q${i},${i},${i / 2}) | hidden label=none`);
    const source = [...plain.slice(0, 20), 'point(q3,9,9) | hidden', ...plain.slice(20, 30), 'point(R1,1,1) | ref=r1', ...plain.slice(30),
        'polygon(poly,3,Q0,Q10,Q39)'].join('\n');
    const result = await engine.run(source, {screenshot: false});
    assert.deepEqual(result.errors.map(e => [e.line, /already taken/.test(e.message)]), [[21, true]]);
    const state = JSON.parse(result.json);
    const points = state.entries.filter(e => e.geometryType === 'point');
    assert.equal(points.length, 41);
    assert.deepEqual(points.filter(p => /^Q/.test(p.name)).map(p => [p.name, p.visible, p.labelMode]),
        plain.map((_, i) => [`Q${i}`, false, 'none']));
    assert.ok(result.objects.find(o => o.name === 'Q39').meaningful);
    assert.ok(result.objects.find(o => o.name === 'poly').meaningful);
    // Creation order follows the script, as when each point goes through Arch's Agent.
    const order = state.entries.map(e => e.creationOrder);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('svg2arch polygons, and inequalities with outlines, give filled shapes sharp corners, convex and concave', async () => {
    const svg = `<svg viewBox="-400 -300 800 600"><rect x="-300" y="-200" width="200" height="200" fill="#1e88e5"/>
        <rect x="0" y="-200" width="300" height="300" fill="#e53935"/><rect x="100" y="-100" width="100" height="100" fill="#ffffff"/></svg>`;
    // Polygons are exact; inequalities need their outlines.
    for (const [options, exact] of [[{}, true], [{polygons: false, outlines: true}, true], [{polygons: false, outlines: false}, false]]) {
        const conversion = convertSvg(svg, options);
        const result = await engine.run(conversion.script, {timeoutMs: 60000});
        assert.ok(result.ok, JSON.stringify(result.errors));
        // Sample 2 px from each corner, along its diagonal.
        const d = 2 / conversion.stats.pxPerUnit;
        const shot = (x, y) => svgAt(result.png, conversion.stats, x, y);
        const near = (actual, expected) => actual.every((v, k) => Math.abs(v - expected[k]) <= 12);
        const corners = [near(shot(-300 + d, -200 + d), [0x1e, 0x88, 0xe5]), near(shot(-100 - d, -d), [0x1e, 0x88, 0xe5]),
            near(shot(100 + d, -100 + d), [255, 255, 255]), near(shot(200 - d, -d), [255, 255, 255])];
        // Arch's sampled fill alone cuts convex corners and rounds concave ones by a few pixels.
        if (exact) assert.deepEqual(corners, [true, true, true, true], JSON.stringify(options));
        else assert.ok(corners.includes(false), 'the test can tell');
    }
});
