#!/usr/bin/env node
// MCP server (stdio) that lets coding agents build Arch save files.
// stdout carries the MCP protocol; anything diagnostic goes to stderr.
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {ArchEngine} from './engine.js';
import {formatReport} from './report.js';
import {decompile} from './decompile.js';
import {readGuide, readGuideTopics, readFullSyntax, GUIDE_TOPICS} from './guide.js';
import {convertSvg, formatConversion, DEFAULTS as SVG_DEFAULTS} from './svg/index.js';
import {convertSvgAnimation, formatAnimationConversion, animationOptions} from './svg/animation.js';
import {parseXml} from './svg/xml.js';
import {meshScript, MESH_IMPORT_FIT} from './mesh/index.js';

const engine = new ArchEngine({keepWarm: true});
const abs = path => resolve(process.cwd(), path);

const INSTRUCTIONS = `Arch is a GeoGebra-like graphing calculator. These tools turn a short scene script into a real Arch save file (.txt) by running the actual Arch engine headlessly.
Workflow: call arch_guide once to learn the script format and Arch syntax (or pass section to read only one part); write a script; call arch_check and read the errors, warnings, object values and screenshot; fix and re-check; then arch_build to write the file. To modify an existing save file, call arch_decompile first, edit the script, then build.
Never hand-write Arch save-file JSON: it contains parser-computed fields and will not load correctly.
Scripts can also define JavaScript operators (@operator), canvas text (@text), frame-by-frame steps (@frames, frame=), dynamic color/line-width math expressions and a global program (@script, test-run for 2 s in an isolated page); see arch_guide.
For large scenes, raise timeout_seconds (per engine step, default 30) and use lean to omit expanded custom-function formulas while still verifying the saved file reloads correctly.
To turn an SVG drawing into an Arch file, call arch_svg: it fills every shape with an exact polygon (Arch 2.0.09+; polygons: false gives inequalities for older Arch), drawn in the SVG's order (filters are ignored), and builds the save file. To import a 3D model (glTF/GLB, OBJ, STL, PLY), call arch_mesh, or put @mesh lines in a script (see arch_guide section mesh). For animated SVGs, call arch_svg_animation with duration: it samples SMIL/CSS animation into frame-by-frame playback. The user must press Play in Arch; SVG scripts and external resources are disabled.`;

const server = new McpServer({name: 'arch', version: '0.1.0'}, {instructions: INSTRUCTIONS});

const text = value => ({type: 'text', text: value});
const image = png => ({type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png'});
// Screenshot 1 shows the file as opened; screenshot 2 (only with @script) shows it after the program ran.
function images(result) {
    const out = [];
    if (result.png) out.push(image(result.png));
    if (result.scriptPng) out.push(text(`Screenshot 2: the same file after running its @script program for ${result.scriptPreview?.seconds ?? 2} s (users start it with Run).`), image(result.scriptPng));
    return out;
}

function scriptFrom({script, script_path}) {
    if (script !== undefined && script_path !== undefined) throw new Error('Pass either script or script_path, not both.');
    if (script_path) return readFileSync(abs(script_path), 'utf8');
    if (typeof script === 'string' && script.trim()) return script;
    throw new Error('Pass the scene script as script (text) or script_path (file).');
}

const engineInput = {
    timeout_seconds: z.number().positive().optional().describe('Seconds each engine step (build, draw, reload, script preview) may take before stopping (default 30). Raise for very large scenes; this is not a total request timeout.'),
    lean: z.boolean().optional().describe('Omit expanded custom-function formulas from the save file to reduce its size (default false). Arch rebuilds them on opening; the reload check still verifies they match.')
};
const briefInput = z.boolean().optional().describe('Report only the status, errors, warnings and script preview, without the object list (default false).');
const scriptInput = {
    ...engineInput,
    script: z.string().optional().describe('Scene script text (one Arch expression per line; see arch_guide).'),
    script_path: z.string().min(1).optional().describe('Path to a .arch scene script file, instead of script.'),
    script_preview: z.boolean().optional().describe('Test-run the @script program for 2 s in an isolated page and report runtime errors plus a second screenshot (default true).'),
    screenshot_scale: z.number().min(0.1).max(1).optional().describe('Render screenshots at this scale (default 1 = 1280x800; 0.5 = 640x400, a quarter of the image tokens).')
};
const runOptions = (args, screenshot) => ({
    screenshot, screenshotScale: args.screenshot_scale ?? 1, verify: true,
    // @mesh paths start at the script file's folder, or the server's working directory for script text.
    baseDir: args.script_path ? dirname(abs(args.script_path)) : process.cwd(),
    scriptPreview: args.script_preview !== false,
    timeoutMs: args.timeout_seconds === undefined ? undefined : args.timeout_seconds * 1000,
    lean: args.lean ?? false
});

server.registerTool('arch_guide', {
    title: 'Arch scene-script guide',
    description: 'Returns the scene-script format and the Arch expression/geometry syntax with common pitfalls (about 5k tokens). Read this before writing a script. Pass section to get only some parts. Set full_reference to also get the complete original syntax manual (Chinese, ~40 KB).',
    inputSchema: {
        section: z.string().optional().describe(`Only these guide sections, comma-separated: ${Object.entries(GUIDE_TOPICS).map(([name, t]) => `${name} (${t.about})`).join('; ')}.`),
        full_reference: z.boolean().optional().describe('Also include the complete Chinese syntax manual.')
    },
    annotations: {readOnlyHint: true}
}, async ({section, full_reference}) => {
    let guide;
    try {
        guide = section ? readGuideTopics(section) : readGuide();
    } catch (error) {
        return {content: [text(error.message)], isError: true};
    }
    const parts = [text(guide)];
    if (full_reference) parts.push(text('# Full Arch syntax manual (Chinese)\n\n' + readFullSyntax()));
    return {content: parts};
});

server.registerTool('arch_check', {
    title: 'Check an Arch scene script',
    description: 'Runs a scene script in the real Arch engine without writing a file. Returns per-line errors and warnings, every object with its computed value (coordinates, equations, measurements), text boxes as currently shown, frame settings, and a screenshot of the result as it will look when the saved file is opened (plus a second screenshot after test-running any @script). Use it to iterate until there are no errors and the picture is right.',
    inputSchema: {...scriptInput, screenshot: z.boolean().optional().describe('Include a screenshot (default true).'), brief: briefInput},
    annotations: {readOnlyHint: true}
}, async args => {
    const result = await engine.run(scriptFrom(args), runOptions(args, args.screenshot !== false));
    return {content: [text(formatReport(result, {brief: args.brief})), ...images(result)], isError: !result.ok};
});

server.registerTool('arch_build', {
    title: 'Build an Arch save file',
    description: 'Runs a scene script in the real Arch engine and writes an Arch save file (open it in Arch with the Open file button). The file is only written when the script has no errors and the saved file reloads identically. Returns the same report as arch_check.',
    inputSchema: {
        ...scriptInput,
        output_path: z.string().describe('Where to write the save file, e.g. graphs/parabola.txt (Arch saves use .txt). Relative paths resolve against the server working directory; absolute paths are safest.'),
        screenshot_path: z.string().optional().describe('Also save a PNG screenshot here.'),
        screenshot: z.boolean().optional().describe('Include the screenshot in the response (default true).'),
        brief: briefInput
    }
}, async args => {
    const wantPng = args.screenshot !== false || Boolean(args.screenshot_path);
    const result = await engine.run(scriptFrom(args), runOptions(args, wantPng));
    const out = abs(args.output_path);
    let shot;
    if (result.ok) {
        mkdirSync(dirname(out), {recursive: true});
        writeFileSync(out, result.json);
        if (args.screenshot_path && result.png) {
            shot = abs(args.screenshot_path);
            mkdirSync(dirname(shot), {recursive: true});
            writeFileSync(shot, result.png);
        }
    }
    const content = [text(formatReport(result, {written: result.ok ? out : null, screenshot: shot, brief: args.brief}))];
    if (args.screenshot !== false) content.push(...images(result));
    return {content, isError: !result.ok};
});

server.registerTool('arch_svg', {
    title: 'Convert an SVG drawing to an Arch save file',
    description: 'Converts an SVG file into an Arch 2D save file: every filled shape becomes a polygon filled exactly over hidden vertex points (Arch 2.0.09+; with polygons: false, a signed-distance inequality traced with an exact point-list outline, for Arch 2.0.05+), stacked in the SVG\'s painting order with ordered drawing and smart color inversion disabled; thin strokes become point lists and text becomes text boxes; filters are ignored. Writes the scene script (.arch, editable and rebuildable with arch_build) and the save file, after running both in the real Arch engine. Returns a conversion summary (layers, edges, approximate redraw time, unsupported features), the build report and a screenshot.',
    inputSchema: {
        ...engineInput,
        svg_path: z.string().min(1).optional().describe('Path to the .svg file.'),
        svg: z.string().optional().describe('SVG markup, instead of svg_path.'),
        output_path: z.string().optional().describe('Where to write the save file (.txt). Required unless check is true.'),
        script_path: z.string().min(1).optional().describe('Where to write the scene script (default: output_path with .arch, unless check is true). An explicit path also writes the script in check mode.'),
        check: z.boolean().optional().describe('Convert and run in Arch, but write no save file or implicit scene script (default false). An explicit script_path still exports the scene script.'),
        tolerance: z.number().positive().optional().describe(`How far flattened curves may stray from the true curve, in screen pixels at the saved zoom (default ${SVG_DEFAULTS.tolerance}). Larger means fewer edges and faster redraws in Arch.`),
        precision: z.number().min(0.5).max(20).optional().describe(`Arch's inequality sampling precision (default ${SVG_DEFAULTS.precision}, a ${20 / SVG_DEFAULTS.precision} px grid). Higher shows finer detail; redraws take (precision/4)^2 times longer. With polygons it only sets how thin a stroke becomes a line.`),
        gradient_steps: z.number().int().min(1).max(64).optional().describe(`At most this many colour bands per gradient (default ${SVG_DEFAULTS.gradientSteps}; fewer when its colours are close; 1 uses the average colour).`),
        title: z.string().optional().describe('File name shown in Arch (default: the SVG <title>).'),
        axes: z.boolean().optional().describe('Keep Arch axes and grid visible (default false).'),
        outlines: z.boolean().optional().describe('With polygons: false, trace each opaque shape with an exact point list half a line width inside it, for sharp edges and corners (default true). false gives fewer entries; Arch\'s sampling then rounds corners by a few pixels.'),
        polygons: z.boolean().optional().describe('Fill each shape with a polygon (default true; needs Arch 2.0.09+): exact edges at any zoom, finer gradients, much faster redraws and opening in Arch, over hidden vertex points (one Arch object per vertex). false fills with inequalities, which Arch 2.0.05+ can show; flatten implies false.'),
        flatten: z.boolean().optional().describe('For Arch builds before 12202, which have no ordered drawing: cut the picture into non-overlapping colour regions with seam lines between them (default false). More edges, and small notches where regions meet.'),
        screenshot: z.boolean().optional().describe('Include a screenshot (default true).'),
        screenshot_scale: z.number().min(0.1).max(1).optional().describe('Screenshot scale (default 1 = 1280x800).')
    }
}, async args => {
    if ((args.svg === undefined) === (args.svg_path === undefined)) return {content: [text('Pass either svg_path or svg, not both.')], isError: true};
    if (!args.check && !args.output_path) return {content: [text('Pass output_path, or check: true to convert without writing a file.')], isError: true};
    let conversion;
    try {
        conversion = convertSvg(args.svg ?? readFileSync(abs(args.svg_path), 'utf8'), {
            tolerance: args.tolerance, precision: args.precision, gradientSteps: args.gradient_steps, title: args.title, axes: args.axes, flatten: args.flatten, outlines: args.outlines,
            polygons: args.polygons
        });
    } catch (error) {
        return {content: [text(`Could not convert the SVG: ${error.message}`)], isError: true};
    }
    const scriptPath = args.script_path ? abs(args.script_path) : (!args.check && args.output_path ? abs(args.output_path).replace(/\.txt$/i, '') + '.arch' : null);
    if (scriptPath) {
        mkdirSync(dirname(scriptPath), {recursive: true});
        writeFileSync(scriptPath, conversion.script);
    }
    const result = await engine.run(conversion.script, runOptions(args, args.screenshot !== false));
    let written;
    if (result.ok && !args.check) {
        written = abs(args.output_path);
        mkdirSync(dirname(written), {recursive: true});
        writeFileSync(written, result.json);
    }
    const report = formatReport(result, {written: args.check ? undefined : (result.ok ? written : null), brief: true});
    return {content: [text(`${formatConversion(conversion, {scriptPath})}\n${report}`), ...images(result)], isError: !result.ok};
});

server.registerTool('arch_mesh', {
    title: 'Import a 3D model into an Arch save file',
    description: 'Imports a 3D model (glTF 2.0 .gltf/.glb, OBJ with MTL colours and textures, STL, PLY, or JSON with positions/indices/colors) as a WebGL mesh, which Arch 2.0.09+ draws in 3D view. Writes a scene script (.arch) with an @mesh line, editable and rebuildable with arch_build, and the save file, after running it in the real Arch engine. Colours come from the model (colour textures sampled at each vertex, vertex colours, material colours) unless color is given; lighting is baked into colours that are not the model\'s own vertex colours. Returns the build report (vertices, triangles) and a screenshot.',
    inputSchema: {
        ...engineInput,
        mesh_path: z.string().min(1).describe('Path to the model file.'),
        output_path: z.string().optional().describe('Where to write the save file (.txt). Required unless check is true.'),
        script_path: z.string().min(1).optional().describe('Where to write the scene script (default: output_path with .arch, unless check is true).'),
        check: z.boolean().optional().describe('Import and run in Arch, but write no save file or implicit scene script (default false).'),
        fit: z.number().min(0).optional().describe(`Centre the model at the origin and scale its largest side to this (default ${MESH_IMPORT_FIT}, a good size in Arch\'s default 3D box); 0 keeps the file\'s own coordinates.`),
        scale: z.number().positive().optional().describe('Scale the file\'s coordinates by this instead of fitting (no centring).'),
        move: z.array(z.number()).length(3).optional().describe('Then move the model by [x, y, z].'),
        up: z.enum(['y', 'z']).optional().describe('The axis that points up in the file (default: y for glTF and OBJ, z for STL, PLY and JSON); Arch\'s z points up.'),
        color: z.string().optional().describe('Paint the whole model one colour: a name or #rrggbb.'),
        shade: z.boolean().optional().describe('Bake lighting into the colours (default: true, except for the model\'s own vertex colours).'),
        opacity: z.number().min(0).max(1).optional().describe('Mesh opacity (default 1).'),
        title: z.string().optional().describe('File name shown in Arch (default: the model\'s file name).'),
        screenshot: z.boolean().optional().describe('Include a screenshot (default true).'),
        screenshot_scale: z.number().min(0.1).max(1).optional().describe('Screenshot scale (default 1 = 1280x800).')
    }
}, async args => {
    if (!args.check && !args.output_path) return {content: [text('Pass output_path, or check: true to import without writing a file.')], isError: true};
    if (args.fit !== undefined && args.scale !== undefined) return {content: [text('Pass fit or scale, not both.')], isError: true};
    const scriptPath = args.script_path ? abs(args.script_path) : (!args.check && args.output_path ? abs(args.output_path).replace(/\.txt$/i, '') + '.arch' : null);
    const scriptDir = scriptPath ? dirname(scriptPath) : process.cwd();
    const script = meshScript(abs(args.mesh_path), {scriptDir, title: args.title, fit: args.fit, scale: args.scale, move: args.move,
        up: args.up, color: args.color, shade: args.shade, opacity: args.opacity});
    if (scriptPath) {
        mkdirSync(dirname(scriptPath), {recursive: true});
        writeFileSync(scriptPath, script);
    }
    const result = await engine.run(script, {...runOptions(args, args.screenshot !== false), baseDir: scriptDir});
    let written;
    if (result.ok && !args.check) {
        written = abs(args.output_path);
        mkdirSync(dirname(written), {recursive: true});
        writeFileSync(written, result.json);
    }
    const report = formatReport(result, {written: args.check ? undefined : (result.ok ? written : null), brief: true});
    return {content: [text(`${scriptPath ? `Scene script: ${scriptPath}\n` : ''}${report}`), ...images(result)], isError: !result.ok};
});

server.registerTool('arch_svg_animation', {
    title: 'Convert an animated SVG to frame-by-frame Arch playback',
    description: 'Samples SVG SMIL/CSS animation at start+i/fps for ceil(duration*fps) frames (excluding start+duration), converts each frame with the static SVG converter, and writes a frame-tagged scene script and an Arch save file. The user must press Play manually in Arch. Chrome is required; SVG scripts and external resources are disabled. Static SVG unsupported features still apply. File size and conversion/build cost grow with frame count. Returns the conversion summary, build report and initial-frame screenshot.',
    inputSchema: {
        ...engineInput,
        svg_path: z.string().min(1).optional().describe('Path to the animated .svg file.'),
        svg: z.string().optional().describe('SVG markup, instead of svg_path.'),
        duration: z.number().positive().describe('Required positive sampling duration in seconds; the end instant is not sampled.'),
        fps: z.number().int().min(1).max(60).optional().describe('Sampling and playback frames per second (default 12).'),
        start: z.number().nonnegative().optional().describe('Start time in seconds on the SVG timeline (default 0).'),
        max_frames: z.number().int().min(1).max(600).optional().describe('Frame budget (default 120, hard maximum 600); fails if ceil(duration*fps) exceeds it.'),
        output_path: z.string().min(1).optional().describe('Where to write the save file (.txt). Required unless check is true.'),
        script_path: z.string().min(1).optional().describe('Scene script path (default: output_path with .arch, unless check is true). An explicit path also writes in check mode.'),
        check: z.boolean().optional().describe('Convert and run in Arch without writing a save or implicit scene script (default false).'),
        tolerance: z.number().positive().optional().describe(`Curve flattening tolerance in saved-view pixels (default ${SVG_DEFAULTS.tolerance}); larger means fewer edges.`),
        precision: z.number().min(0.5).max(20).optional().describe(`Arch inequality sampling precision (default ${SVG_DEFAULTS.precision}); higher draws finer detail but costs more.`),
        gradient_steps: z.number().int().min(1).max(64).optional().describe(`Maximum colour bands per gradient (default ${SVG_DEFAULTS.gradientSteps}).`),
        max_edges: z.number().int().min(10).optional().describe(`Edges per inequality entry (default ${SVG_DEFAULTS.maxEdges}); larger regions are split.`),
        title: z.string().optional().describe('File name shown in Arch (default: SVG title).'),
        axes: z.boolean().optional().describe('Keep Arch axes and grid visible (default false).'),
        outlines: z.boolean().optional().describe('With polygons: false, trace opaque shapes with exact point-list outlines (default true).'),
        polygons: z.boolean().optional().describe('Fill shapes with exact polygons (default true; Arch 2.0.09+); false gives inequalities (Arch 2.0.05+).'),
        flatten: z.boolean().optional().describe('Use compatibility conversion for Arch builds before 12202 (default false).'),
        seams: z.boolean().optional().describe('Hide seams between neighbouring shapes (default true).'),
        screenshot: z.boolean().optional().describe('Include an initial-frame screenshot (default true).'),
        screenshot_scale: z.number().min(0.1).max(1).optional().describe('Screenshot scale (default 1 = 1280x800).')
    }
}, async args => {
    if ((args.svg === undefined) === (args.svg_path === undefined)) return {content: [text('Pass either svg_path or svg, not both.')], isError: true};
    if (!args.check && !args.output_path) return {content: [text('Pass output_path, or check: true to convert without writing a file.')], isError: true};
    let conversion;
    try {
        // Validate the request and read/parse the SVG before starting Chrome.
        const options = {
            duration: args.duration, fps: args.fps, start: args.start, maxFrames: args.max_frames,
            tolerance: args.tolerance, precision: args.precision, gradientSteps: args.gradient_steps,
            maxEdges: args.max_edges, title: args.title, axes: args.axes, flatten: args.flatten,
            outlines: args.outlines, seams: args.seams, polygons: args.polygons
        };
        animationOptions(options);
        const source = args.svg ?? readFileSync(abs(args.svg_path), 'utf8');
        parseXml(source);
        conversion = await convertSvgAnimation(source, {...options, browser: await engine.browser()});
    } catch (error) {
        return {content: [text(`Could not convert the SVG animation: ${error.message}`)], isError: true};
    }
    const scriptPath = args.script_path ? abs(args.script_path) : (!args.check && args.output_path ? abs(args.output_path).replace(/\.txt$/i, '') + '.arch' : null);
    if (scriptPath) {
        mkdirSync(dirname(scriptPath), {recursive: true});
        writeFileSync(scriptPath, conversion.script);
    }
    const result = await engine.run(conversion.script, runOptions(args, args.screenshot !== false));
    let written;
    if (result.ok && !args.check) {
        written = abs(args.output_path);
        mkdirSync(dirname(written), {recursive: true});
        writeFileSync(written, result.json);
    }
    const report = formatReport(result, {written: args.check ? undefined : (result.ok ? written : null), brief: true});
    return {content: [text(`${formatAnimationConversion(conversion, {scriptPath})}\n${report}`), ...images(result)], isError: !result.ok};
});

server.registerTool('arch_decompile', {
    title: 'Convert an Arch save file to a scene script',
    description: 'Reads an existing Arch save file and returns an equivalent scene script, so you can edit it and rebuild with arch_build. Preserves custom JavaScript operators and global programs; unsupported drawings, images, media and statistics tables are listed as warnings.',
    inputSchema: {save_path: z.string().describe('Path to the Arch save file (.txt).')},
    annotations: {readOnlyHint: true}
}, async ({save_path}) => {
    // A WebGL mesh cannot be written out in a script: @mesh imports it from this save file.
    const {script, warnings} = decompile(readFileSync(abs(save_path), 'utf8'), {meshSource: abs(save_path)});
    const note = warnings.length ? `Warnings:\n${warnings.map(w => `- ${w}`).join('\n')}\n\n` : '';
    return {content: [text(`${note}${script}`)]};
});

let closing = false;
async function shutdown() {
    if (closing) return;
    closing = true;
    await engine.close().catch(() => {});
    process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);

await server.connect(new StdioServerTransport());
console.error(`arch-mcp ready (Arch: ${engine.htmlPath})`);
