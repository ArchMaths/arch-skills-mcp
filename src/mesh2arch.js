#!/usr/bin/env node
// mesh2arch: imports a 3D model (glTF/GLB, OBJ, STL, PLY or JSON) into an Arch save file as a WebGL mesh
// (Arch 2.0.09+), through a scene script with an @mesh line; see src/mesh/ for how.
import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {ArchEngine} from './engine.js';
import {formatReport} from './report.js';
import {meshScript, MESH_IMPORT_FIT} from './mesh/index.js';

const USAGE = `Import a 3D model into an Arch save file as a WebGL mesh (Arch 2.0.09+, shown in 3D view).
Formats: glTF 2.0 (.gltf, .glb), OBJ (+ MTL colours and textures), STL, PLY, JSON (positions/indices/colors, or an Arch mesh).
Colour textures are sampled at each vertex.

Usage:
  mesh2arch <model> [-o model.txt] [options]   write model.arch (scene script) and model.txt
  mesh2arch <model> --check [--png shot.png]   import and run in Arch, write no save file
  mesh2arch <model> --script-only [-s out.arch]  only write the scene script (no browser)

Options:
  -o, --out <path>        save file to write (default: the model's name with .txt)
  -s, --script <path>     where to write the scene script (default: the save file's name with .arch)
  --png <path>            also save a screenshot of the result as Arch shows it
  --png-scale <s>         screenshot scale, 0.1 to 1 (0.5 gives 640x400)
  --fit <size>            centre the model and scale its largest side to <size> (default ${MESH_IMPORT_FIT});
                          0 keeps the file's own coordinates and size
  --scale <k>             scale the file's coordinates by k instead (no centring)
  --move <x,y,z>          then move the model by this much
  --up <y|z>              the axis that points up in the file (default: y for glTF and OBJ, z otherwise)
  --color <c>             paint the whole model one colour (name or #rrggbb)
  --shade <on|off>        bake lighting into the colours (default: on, except for the file's own vertex colours)
  --opacity <o>           0 to 1 (default 1)
  --title <text>          file name shown in Arch (default: the model's file name)
  --timeout <s>           seconds each Arch step may take (default 30); raise for very large models
  --html <path>           Arch index.html to use (default: ARCH_HTML or ./index.html)
  --json                  print the full result as JSON

Exit code 0: OK, 1: Arch reported errors, 2: usage or input problem.`;

function parseArgs(argv) {
    const args = {options: {}};
    const number = (name, text) => {
        const v = Number(text);
        if (!Number.isFinite(v)) throw new Error(`${name} needs a number`);
        return v;
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const value = () => {
            if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
            return argv[++i];
        };
        switch (a) {
        case '-h': case '--help': args.help = true; break;
        case '-o': case '--out': args.out = value(); break;
        case '-s': case '--script': args.script = value(); break;
        case '--check': args.check = true; break;
        case '--script-only': args.scriptOnly = true; break;
        case '--png': args.png = value(); break;
        case '--png-scale': {
            const s = number(a, value());
            if (!(s >= 0.1 && s <= 1)) throw new Error('--png-scale must be from 0.1 to 1');
            args.pngScale = s;
            break;
        }
        case '--fit': {
            const s = number(a, value());
            if (s < 0) throw new Error('--fit must be 0 or more');
            args.options.fit = s;
            break;
        }
        case '--scale': args.options.scale = number(a, value()); break;
        case '--move': {
            const v = value().split(',').map(t => number(a, t));
            if (v.length !== 3) throw new Error('--move needs x,y,z');
            args.options.move = v;
            break;
        }
        case '--up': args.options.up = value(); break;
        case '--color': args.options.color = value(); break;
        case '--shade': {
            const v = value();
            if (!['on', 'off'].includes(v)) throw new Error('--shade must be on or off');
            args.options.shade = v === 'on';
            break;
        }
        case '--opacity': args.options.opacity = number(a, value()); break;
        case '--title': args.options.title = value(); break;
        case '--timeout': {
            const s = number(a, value());
            if (!(s > 0)) throw new Error('--timeout must be a positive number of seconds');
            args.timeoutMs = s * 1000;
            break;
        }
        case '--html': args.html = value(); break;
        case '--json': args.json = true; break;
        default:
            if (a.startsWith('-')) throw new Error(`Unknown option ${a}`);
            if (args.input !== undefined) throw new Error(`Unexpected argument ${a}`);
            args.input = a;
        }
    }
    if (args.pngScale && !args.png) throw new Error('--png-scale needs --png');
    if (args.scriptOnly && (args.check || args.png)) throw new Error('--script-only runs no browser, so it cannot be combined with --check or --png');
    return args;
}

const write = (path, data) => {
    mkdirSync(dirname(resolve(path)), {recursive: true});
    writeFileSync(resolve(path), data);
};

async function main() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (error) {
        console.error(`${error.message}\n\n${USAGE}`);
        return 2;
    }
    if (args.help) { console.log(USAGE); return 0; }
    if (!args.input) { console.error(USAGE); return 2; }
    const stem = args.input.replace(/\.(gltf|glb|obj|stl|ply|json)$/i, '');
    const out = args.out || `${stem}.txt`;
    const scriptPath = args.script || (args.check && !args.scriptOnly ? null : out.replace(/\.txt$/i, '') + '.arch');
    // The script names the model relative to where the script is (or, with --check, the working directory).
    const scriptDir = scriptPath ? dirname(resolve(scriptPath)) : process.cwd();
    let script;
    try {
        script = meshScript(args.input, {...args.options, scriptDir});
    } catch (error) {
        console.error(`Could not import ${args.input}: ${error.message}`);
        return 2;
    }
    if (scriptPath) write(scriptPath, script);
    if (args.scriptOnly) {
        console.log(args.json ? JSON.stringify({script: scriptPath}, null, 2) : `Scene script: ${scriptPath}`);
        return 0;
    }
    const engine = new ArchEngine(args.html ? {htmlPath: args.html} : {});
    try {
        const result = await engine.run(script, {screenshot: Boolean(args.png), screenshotScale: args.pngScale ?? 1, timeoutMs: args.timeoutMs, baseDir: scriptDir});
        if (args.png && result.png) write(args.png, result.png);
        if (result.ok && !args.check) write(out, result.json);
        if (args.json) {
            const {png, scriptPng, json, objects, ...rest} = result;
            console.log(JSON.stringify({script: scriptPath, build: rest}, null, 2));
        } else {
            if (scriptPath) console.log(`Scene script: ${scriptPath}`);
            console.log(formatReport(result, {written: args.check ? undefined : (result.ok ? out : null), screenshot: args.png && result.png ? args.png : undefined, brief: true}));
        }
        return result.ok ? 0 : 1;
    } finally {
        await engine.close();
    }
}

main().then(code => { process.exitCode = code; }, error => {
    console.error(error.stack || error.message);
    process.exitCode = 2;
}).finally(() => {
    setTimeout(() => process.exit(), 5000).unref();
});
