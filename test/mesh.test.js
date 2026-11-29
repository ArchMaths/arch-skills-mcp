// @mesh: 3D model readers, the WebGL mesh encoder, and imports through the real Arch engine.
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {deflateSync, crc32} from 'node:zlib';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {encodeLayer, decodeLayer, meshArchive} from '../src/mesh/encode.js';
import {readMesh} from '../src/mesh/read.js';
import {loadMesh, meshScript, DEFAULT_MESH_COLOR} from '../src/mesh/index.js';
import {parseScript} from '../src/script.js';
import {decompile} from '../src/decompile.js';
import {ArchEngine} from '../src/engine.js';

const dir = mkdtempSync(join(tmpdir(), 'arch-mesh-test-'));
const engine = new ArchEngine({keepWarm: true});
after(async () => { await engine.close(); rmSync(dir, {recursive: true, force: true}); });
const file = (name, data) => { writeFileSync(join(dir, name), data); return join(dir, name); };

// Square pyramid, y up: base at y=0 (faces down), apex at y=1.5, sides facing out.
const PYRAMID = {P: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1, 0, 1.5, 0], I: [0, 1, 2, 0, 2, 3, 0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]};
function glbOf(gltf, bin) {
    let json = Buffer.from(JSON.stringify(gltf));
    json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
    const out = Buffer.alloc(28 + json.length + bin.length);
    out.write('glTF', 0); out.writeUInt32LE(2, 4); out.writeUInt32LE(out.length, 8);
    out.writeUInt32LE(json.length, 12); out.writeUInt32LE(0x4E4F534A, 16); json.copy(out, 20);
    out.writeUInt32LE(bin.length, 20 + json.length); out.writeUInt32LE(0x004E4942, 24 + json.length); bin.copy(out, 28 + json.length);
    return out;
}
function pyramidGltf({colors = true} = {}) {
    const pos = Buffer.from(new Float32Array(PYRAMID.P).buffer);
    const col = Buffer.from(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1]).buffer);
    const idx = Buffer.alloc(36);
    PYRAMID.I.forEach((v, i) => idx.writeUInt16LE(v, 2 * i));
    const bin = Buffer.concat([pos, col, idx]);
    const gltf = {asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0, 1]}],
        nodes: [{mesh: 0, translation: [2, 0, 0]}, {mesh: 1, translation: [-2, 0, 0], scale: [-1, 1, 1]}],
        meshes: [{primitives: [{attributes: {POSITION: 0, ...(colors ? {COLOR_0: 1} : {})}, indices: 2}]},
            {primitives: [{attributes: {POSITION: 0}, indices: 2, material: 0}]}],
        materials: [{pbrMetallicRoughness: {baseColorFactor: [0.5, 0.2, 0.05, 1]}}],
        accessors: [{bufferView: 0, componentType: 5126, count: 5, type: 'VEC3'}, {bufferView: 1, componentType: 5126, count: 5, type: 'VEC3'},
            {bufferView: 2, componentType: 5123, count: 18, type: 'SCALAR'}],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 60}, {buffer: 0, byteOffset: 60, byteLength: 60}, {buffer: 0, byteOffset: 120, byteLength: 36}],
        buffers: [{byteLength: bin.length}]};
    return {gltf, bin};
}
const CUBE_OBJ = ['mtllib cube.mtl', ...Array.from({length: 8}, (_, i) => `v ${i & 1 ? 1 : -1} ${i & 2 ? 1 : -1} ${i & 4 ? 1 : -1}`),
    'usemtl red', 'f 1 3 4 2', 'f 5 6 8 7', 'f 1 2 6 5', 'usemtl teal', 'f -6 -2 -1 -5', 'f 1 5 7 3', 'f 2 4 8 6'].join('\n');
const TETRA = {V: [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 0, 2]], F: [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]]};
function binaryStl() {
    const out = Buffer.alloc(84 + 50 * TETRA.F.length);
    out.writeUInt32LE(TETRA.F.length, 80);
    TETRA.F.forEach((f, t) => f.forEach((v, k) => TETRA.V[v].forEach((c, j) => out.writeFloatLE(c, 84 + 50 * t + 12 + 12 * k + 4 * j))));
    return out;
}
const asciiStl = () => 'solid t\n' + TETRA.F.map(f => `facet normal 0 0 0\nouter loop\n${f.map(v => `vertex ${TETRA.V[v].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n') + '\nendsolid t\n';
const PLY_HEADER = ['element vertex 4', 'property float x', 'property float y', 'property float z', 'property uchar red', 'property uchar green', 'property uchar blue',
    'element face 1', 'property list uchar int vertex_indices', 'end_header'];
function binaryPly() {
    const head = Buffer.from(['ply', 'format binary_little_endian 1.0', ...PLY_HEADER, ''].join('\n'));
    const body = Buffer.alloc(4 * 15 + 1 + 16);
    [[0, 0, 0, 255, 0, 0], [1, 0, 0, 0, 255, 0], [1, 1, 0, 0, 0, 255], [0, 1, 0, 255, 255, 0]].forEach(([x, y, z, r, g, b], i) => {
        body.writeFloatLE(x, 15 * i); body.writeFloatLE(y, 15 * i + 4); body.writeFloatLE(z, 15 * i + 8);
        body[15 * i + 12] = r; body[15 * i + 13] = g; body[15 * i + 14] = b;
    });
    body[60] = 4;
    [0, 1, 2, 3].forEach((v, i) => body.writeInt32LE(v, 61 + 4 * i));
    return Buffer.concat([head, body]);
}

test('the encoder writes the layout Arch decodes: byte planes, index deltas, colour planes', () => {
    const positions = [0, 0, 0, 1.5, -2.25, 1e-3, 3, 4, 5, -7, 8, 9], indices = [3, 0, 2, 2, 1, 0], colors = [255, 0, 0, 0, 128, 0, 0, 0, 255, 9, 9, 9];
    const layer = encodeLayer({positions, indices, colors, opacity: 0.4});
    assert.deepEqual([layer.vertices, layer.faces, layer.opacity, layer.visible], [4, 2, 0.4, undefined]);
    const back = decodeLayer(layer);
    assert.deepEqual([...back.positions], [...new Float32Array(positions)]);
    assert.deepEqual([...back.indices], indices);
    assert.deepEqual([...back.colors], colors);
    assert.equal(encodeLayer({positions, indices, colors, visible: false}).visible, false);
    assert.deepEqual(meshArchive([layer, layer]), {format: 'arch-indexed-triangles-v1', faces: 4, layers: [layer, layer]});
    assert.throws(() => encodeLayer({positions, indices: [0, 1, 4], colors}), /outside 0\.\.3/);
    assert.throws(() => encodeLayer({positions, indices, colors: [1, 2, 3]}), /one RGB colour per vertex/);
    assert.throws(() => encodeLayer({positions: [0, 0, NaN, 1, 1, 1, 2, 2, 2], indices: [0, 1, 2], colors: Array(9).fill(0)}), /finite/);
});

test('glTF and GLB: node transforms, mirrored nodes, vertex and material colours (linear to sRGB)', () => {
    const {gltf, bin} = pyramidGltf();
    const glb = readMesh(file('pyramids.glb', glbOf(gltf, bin)));
    assert.equal(glb.up, 'y');
    assert.equal(glb.parts.length, 2);
    const [coloured, plain] = glb.parts;
    assert.deepEqual(coloured.positions.slice(0, 3), [1, 0, -1]);       // translated by +2 in x
    assert.deepEqual(plain.positions.slice(0, 3), [-1, 0, -1]);         // mirrored, then moved by -2
    assert.deepEqual(coloured.indices.slice(0, 3), [0, 1, 2]);
    assert.deepEqual(plain.indices.slice(0, 3), [0, 2, 1]);              // mirroring turns triangles over: keep them facing out
    assert.deepEqual(coloured.colors.slice(0, 6).map(Math.round), [255, 0, 0, 0, 255, 0]);
    assert.deepEqual(plain.color.map(Math.round), [188, 124, 63]);      // 0.5, 0.2, 0.05 linear
    // The same model as .gltf with its buffer as a data URI, and with an external .bin.
    const embedded = {...gltf, buffers: [{byteLength: bin.length, uri: `data:application/octet-stream;base64,${bin.toString('base64')}`}]};
    assert.deepEqual(readMesh(file('embedded.gltf', JSON.stringify(embedded))).parts, glb.parts);
    file('pyramids.bin', bin);
    assert.deepEqual(readMesh(file('external.gltf', JSON.stringify({...gltf, buffers: [{byteLength: bin.length, uri: 'pyramids.bin'}]}))).parts, glb.parts);
    assert.throws(() => readMesh(file('draco.gltf', JSON.stringify({...gltf, extensionsRequired: ['KHR_draco_mesh_compression']}))), /Draco/);
});

test('OBJ with MTL colours and negative indices, STL binary and ASCII, PLY binary and ASCII, JSON', () => {
    file('cube.mtl', 'newmtl red\nKd 1 0 0\nnewmtl teal\nKd 0 0.5 0.5\n');
    const obj = readMesh(file('cube.obj', CUBE_OBJ));
    assert.deepEqual(obj.parts.map(p => [p.name, p.indices.length / 3, p.color.map(Math.round)]), [['red', 6, [255, 0, 0]], ['teal', 6, [0, 128, 128]]]);
    for (const stl of [readMesh(file('tetra.stl', binaryStl())), readMesh(file('tetra-ascii.stl', asciiStl()))]) {
        assert.equal(stl.up, 'z');
        assert.equal(stl.parts[0].positions.length, 12);                 // equal corners merged
        assert.equal(stl.parts[0].indices.length, 12);
    }
    const ascii = readMesh(file('quad.ply', ['ply', 'format ascii 1.0', ...PLY_HEADER, '0 0 0 255 0 0', '1 0 0 0 255 0', '1 1 0 0 0 255', '0 1 0 255 255 0', '4 0 1 2 3'].join('\n')));
    const binary = readMesh(file('quad-bin.ply', binaryPly()));
    for (const ply of [ascii, binary]) {
        assert.deepEqual(ply.parts[0].indices, [0, 1, 2, 0, 2, 3]);
        assert.deepEqual(ply.parts[0].colors.slice(0, 6), [255, 0, 0, 0, 255, 0]);
    }
    const json = readMesh(file('tri.json', JSON.stringify({positions: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], colors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]]})));
    assert.deepEqual(json.parts[0].indices, [0, 1, 2]);
    assert.deepEqual(json.parts[0].colors, [255, 0, 0, 0, 255, 0, 0, 0, 255]);
    assert.throws(() => readMesh(file('bad.json', '{"vertices": []}')), /positions/);
    assert.throws(() => readMesh(file('model.xyz', 'hello')), /cannot tell the 3D format/);
});

test('loadMesh: up axis, fit, scale, move, colour override, shading that splits only at creases', async () => {
    const {gltf, bin} = pyramidGltf({colors: false});
    const glb = file('plain.glb', glbOf(gltf, bin));
    const box = layer => {
        const {positions} = decodeLayer(layer);
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        positions.forEach((v, i) => { lo[i % 3] = Math.min(lo[i % 3], v); hi[i % 3] = Math.max(hi[i % 3], v); });
        return [lo, hi].map(p => p.map(v => Math.round(v * 1e5) / 1e5));
    };
    // y up in the file: its height (y, 0..1.5) becomes Arch's z; its z becomes -y.
    assert.deepEqual(box((await loadMesh(glb)).layers[0]), [[-3, -1, 0], [3, 1, 1.5]]);
    assert.deepEqual(box((await loadMesh(glb, {up: 'z'})).layers[0]), [[-3, 0, -1], [3, 1.5, 1]]);
    assert.deepEqual(box((await loadMesh(glb, {fit: 12})).layers[0]), [[-6, -2, -1.5], [6, 2, 1.5]]);
    assert.deepEqual(box((await loadMesh(glb, {scale: 2, move: [0, 0, 1]})).layers[0]), [[-6, -2, 1], [6, 2, 4]]);
    // Flat colours: the cube keeps one corner per material (2 x 8); shaded, each corner splits into its 3 faces.
    const cube = file('cube.obj', CUBE_OBJ);
    const flat = (await loadMesh(cube, {color: '#336699', shade: false})).layers[0];
    assert.equal(flat.vertices, 16);
    assert.ok([...decodeLayer(flat).colors].every((c, i) => c === [0x33, 0x66, 0x99][i % 3]));
    const shaded = (await loadMesh(cube, {color: '#336699'})).layers[0];
    assert.equal(shaded.vertices, 24);
    const tones = new Set([...decodeLayer(shaded).colors].filter((_, i) => i % 3 === 0));
    assert.ok(tones.size >= 3, 'faces facing different ways get different light');
    // The model's own vertex colours are kept as they are; without any colour it is light gray, shaded.
    const quad = (await loadMesh(file('quad2.ply', binaryPly()))).layers[0];
    assert.deepEqual([...decodeLayer(quad).colors].slice(0, 6), [255, 0, 0, 0, 255, 0]);
    const gray = decodeLayer((await loadMesh(file('tri2.json', JSON.stringify({positions: [0, 0, 0, 1, 0, 0, 0, 1, 0]})))).layers[0]).colors;
    assert.ok(gray[0] < DEFAULT_MESH_COLOR[0] + 30 && gray[0] > 60);
    // A smooth surface repeated along a material seam shades the same on both sides of the seam.
    const strip = [];
    for (let i = 0; i <= 8; i++) strip.push(Math.cos(i * Math.PI / 8), 0, Math.sin(i * Math.PI / 8), Math.cos(i * Math.PI / 8), 1, Math.sin(i * Math.PI / 8));
    const half = from => ({positions: strip.slice(6 * from, 6 * (from + 5)), indices: [0, 2, 1, 1, 2, 3, 2, 4, 3, 3, 4, 5, 4, 6, 5, 5, 6, 7, 6, 8, 7, 7, 8, 9]});
    const seam = decodeLayer((await loadMesh(file('arch.json', JSON.stringify([half(0), half(4)])))).layers[0]);
    const shadeAt = (x, z) => [...seam.colors].filter((_, i) => i % 3 === 0 && Math.abs(seam.positions[i] - x) < 1e-6 && Math.abs(seam.positions[i + 2] - z) < 1e-6);
    const atSeam = shadeAt(Math.cos(Math.PI / 2), Math.sin(Math.PI / 2));
    assert.ok(atSeam.length >= 2 && new Set(atSeam).size === 1, `seam shades ${atSeam}`);
    await assert.rejects(loadMesh(glb, {fit: 2, scale: 2}), /not both/);
});

// A 2x2 RGBA PNG: red, green / blue, white.
const TEXELS = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
function png() {
    const raw = Buffer.from([0, ...TEXELS[0], 255, ...TEXELS[1], 255, 0, ...TEXELS[2], 255, ...TEXELS[3], 255]);
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
        len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
        return Buffer.concat([len, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
// A quad whose 4 corners sit on the 4 texel centres (glTF: v=0 is the image's top row).
function texturedGlb() {
    const pos = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, -1, 1, 0, -1]).buffer);
    const uv = Buffer.from(new Float32Array([0.25, 0.25, 0.75, 0.25, 0.25, 0.75, 0.75, 0.75]).buffer);
    const idx = Buffer.alloc(12);
    [0, 2, 1, 1, 2, 3].forEach((v, i) => idx.writeUInt16LE(v, 2 * i));
    const image = png(), pad = Buffer.alloc((4 - image.length % 4) % 4);
    const bin = Buffer.concat([pos, uv, idx, image, pad]);
    return glbOf({asset: {version: '2.0'}, scenes: [{nodes: [0]}], nodes: [{mesh: 0}],
        meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 1}, indices: 2, material: 0}]}],
        materials: [{pbrMetallicRoughness: {baseColorTexture: {index: 0}}}], textures: [{source: 0}], images: [{bufferView: 3, mimeType: 'image/png'}],
        accessors: [{bufferView: 0, componentType: 5126, count: 4, type: 'VEC3'}, {bufferView: 1, componentType: 5126, count: 4, type: 'VEC2'},
            {bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR'}],
        bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 48}, {buffer: 0, byteOffset: 48, byteLength: 32}, {buffer: 0, byteOffset: 80, byteLength: 12},
            {buffer: 0, byteOffset: 92, byteLength: image.length}],
        buffers: [{byteLength: bin.length}]}, bin);
}
// What Chrome returns for the PNG above.
const fakeDecode = async () => ({width: 2, height: 2, data: Buffer.from(TEXELS.flatMap(c => [...c, 255]))});
const cornerColors = layer => {
    const {positions, colors} = decodeLayer(layer), out = {};
    for (let i = 0; i < positions.length / 3; i++) out[`${positions[3 * i]},${positions[3 * i + 1]}`] = [...colors.slice(3 * i, 3 * i + 3)];
    return out;
};

test('textures (glTF, OBJ map_Kd) are sampled at each vertex; without a decoder the material colour stays', async () => {
    const glb = file('textured.glb', texturedGlb());
    // glTF y-up: the quad's corners (x, -z) are (0,0) red, (1,0) green, (0,1) blue, (1,1) white.
    const expected = {'0,0': TEXELS[0], '1,0': TEXELS[1], '0,1': TEXELS[2], '1,1': TEXELS[3]};
    assert.deepEqual(cornerColors((await loadMesh(glb, {shade: false}, dir, {decodeImage: fakeDecode})).layers[0]), expected);
    // OBJ: texture coordinates start at the bottom row, and faces pick them per corner.
    file('tex.png', png());
    file('tex.mtl', 'newmtl skin\nKd 1 1 1\nmap_Kd tex.png\n');
    file('quad.obj', ['mtllib tex.mtl', 'v 0 0 0', 'v 1 0 0', 'v 0 0 -1', 'v 1 0 -1', 'vt 0.25 0.75', 'vt 0.75 0.75', 'vt 0.25 0.25', 'vt 0.75 0.25',
        'usemtl skin', 'f 1/1 3/3 2/2', 'f 2/2 3/3 4/4'].join('\n'));
    assert.deepEqual(cornerColors((await loadMesh(join(dir, 'quad.obj'), {shade: false}, dir, {decodeImage: fakeDecode})).layers[0]), expected);
    const plain = await loadMesh(glb, {shade: false});
    assert.match(plain.warnings.join(), /textures are only read when the scene is built/);
    assert.deepEqual(cornerColors(plain.layers[0])['0,0'], [255, 255, 255]);
});

test('an Arch mesh (or a save file holding one) is imported unchanged unless the geometry changes', async () => {
    const layer = encodeLayer({positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], colors: Array(9).fill(200)});
    const archive = {...meshArchive([layer]), cameraFovDegrees: 40};
    const save = file('scene.txt', JSON.stringify({entries: [], webglMesh: archive}));
    const kept = await loadMesh(save);
    assert.deepEqual(kept.layers, [layer]);
    assert.equal(kept.cameraFovDegrees, 40);
    assert.deepEqual((await loadMesh(save, {opacity: 0.5, hidden: true})).layers, [{...layer, opacity: 0.5, visible: false}]);
    const moved = (await loadMesh(file('mesh.json', JSON.stringify(archive)), {move: [1, 0, 0], shade: false})).layers[0];
    assert.deepEqual([...decodeLayer(moved).positions].slice(0, 3), [1, 0, 0]);
});

test('@mesh lines parse their file and options', () => {
    const {steps} = parseScript('@mesh "my model.glb" fit=8 move=0,0,1 up=z color=blue shade=off opacity=0.5 hidden\n@mesh cube.obj # a comment');
    assert.deepEqual(steps[0], {kind: 'mesh', line: 1, path: 'my model.glb',
        mesh: {fit: 8, move: [0, 0, 1], up: 'z', color: '#1e88e5', shade: false, opacity: 0.5, hidden: true}});
    assert.deepEqual(steps[1], {kind: 'mesh', line: 2, path: 'cube.obj', mesh: {}});
    for (const [bad, message] of [['@mesh', /needs a model file/], ['@mesh a.obj fit=0', /positive/], ['@mesh a.obj fit=1 scale=2', /not both/],
        ['@mesh a.obj up=x', /y or z/], ['@mesh a.obj move=1,2', /x,y,z/], ['@mesh a.obj spin=1', /Unknown @mesh option/], ['@mesh a.obj color=hsb(t,1,1)', /fixed/]])
        assert.throws(() => parseScript(bad), message, bad);
});

test('@mesh builds into the save file, reloads, draws in 3D, and decompiles back', async () => {
    const {gltf, bin} = pyramidGltf();
    file('pyramids.glb', glbOf(gltf, bin));
    file('cube.mtl', 'newmtl red\nKd 1 0 0\nnewmtl teal\nKd 0 0.5 0.5\n');
    file('cube.obj', CUBE_OBJ);
    const source = '@view 3d azimuth=35 elevation=25\n@mesh cube.obj fit=6 color=red shade=off\n@mesh pyramids.glb fit=4 move=0,0,5 opacity=0.8\nz=-5 | opacity=0.2';
    const result = await engine.run(source, {baseDir: dir, timeoutMs: 60000});
    assert.ok(result.ok, JSON.stringify(result.errors));
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.meshes.map(m => [m.line, m.path, m.format, m.faces]), [[2, 'cube.obj', 'OBJ', 12], [3, 'pyramids.glb', 'glTF', 12]]);
    const state = JSON.parse(result.json);
    assert.equal(state.webglMesh.format, 'arch-indexed-triangles-v1');
    assert.deepEqual(state.webglMesh.layers.map(l => [l.faces, l.opacity]), [[12, 1], [12, 0.8]]);
    // The red cube (flat colour) covers the centre of the 3D view.
    const png = result.png, width = png.readUInt32BE(16);
    const raw = (await import('node:zlib')).inflateSync(Buffer.concat(chunks(png, 'IDAT')));
    const bpp = png[25] === 6 ? 4 : 3, stride = width * bpp + 1;
    const at = (x, y) => [0, 1, 2].map(c => unfilter(raw, stride, bpp)[y * stride + 1 + x * bpp + c]);
    const [r, g, b] = at(845, 420);
    assert.ok(r > 200 && g < 60 && b < 60, `centre pixel ${[r, g, b]}`);
    // Decompile names the save file, whose mesh comes back unchanged.
    const saved = file('built.txt', result.json);
    const {script, warnings} = decompile(result.json, {meshSource: saved});
    assert.deepEqual(warnings, []);
    assert.match(script, /^@mesh \S+built\.txt$/m);
    const again = await engine.run(script, {screenshot: false, timeoutMs: 60000});
    assert.ok(again.ok, JSON.stringify(again.errors));
    assert.deepEqual(JSON.parse(again.json).webglMesh, state.webglMesh);
    assert.match(decompile(result.json).warnings[0], /Dropped the WebGL mesh/);
});

test('Chrome decodes a texture while the scene builds', async () => {
    file('textured.glb', texturedGlb());
    const result = await engine.run('@view 3d\n@mesh textured.glb shade=off', {screenshot: false, baseDir: dir});
    assert.ok(result.ok, JSON.stringify(result.errors));
    assert.deepEqual(result.warnings, []);
    const colors = cornerColors(JSON.parse(result.json).webglMesh.layers[0]);
    assert.deepEqual(colors, {'0,0': TEXELS[0], '1,0': TEXELS[1], '0,1': TEXELS[2], '1,1': TEXELS[3]});
});

test('@mesh problems: a missing file fails its line, a 2D view gets a warning', async () => {
    const missing = await engine.run('@view 3d\n@mesh nowhere.glb\nz=0', {screenshot: false, baseDir: dir});
    assert.equal(missing.ok, false);
    assert.equal(missing.errors[0].line, 2);
    assert.match(missing.errors[0].message, /cannot import nowhere\.glb: file not found/);
    file('tri3.json', JSON.stringify({positions: [0, 0, 0, 1, 0, 0, 0, 1, 0]}));
    const flat = await engine.run('@mesh tri3.json\ny=x', {screenshot: false, baseDir: dir});
    assert.ok(flat.ok, JSON.stringify(flat.errors));
    assert.match(flat.warnings.find(w => w.line === 1).message, /only in 3D view/);
});

test('mesh2arch writes a scene script that imports the model, relative to the script', () => {
    const {gltf, bin} = pyramidGltf();
    file('pyramids.glb', glbOf(gltf, bin));
    assert.equal(meshScript(join(dir, 'pyramids.glb'), {scriptDir: join(dir, 'out')}).split('\n')[3], '@mesh ../pyramids.glb fit=10');
    assert.equal(meshScript(join(dir, 'a b.glb'), {scriptDir: dir, fit: 0, up: 'z', color: 'red'}).split('\n')[3], '@mesh "a b.glb" up=z color=red');
    const cli = fileURLToPath(new URL('../src/mesh2arch.js', import.meta.url));
    const run = spawnSync(process.execPath, [cli, join(dir, 'pyramids.glb'), '--script-only', '-s', join(dir, 'out', 'p.arch'), '--scale', '2'], {encoding: 'utf8'});
    assert.equal(run.status, 0, run.stderr);
    assert.match(readFileSync(join(dir, 'out', 'p.arch'), 'utf8'), /^@mesh \.\.\/pyramids\.glb scale=2$/m);
});

// PNG helpers: the IDAT chunks, and scanline unfiltering (Chrome writes filtered rows).
function chunks(png, type) {
    const out = [];
    for (let o = 8; o < png.length;) {
        const len = png.readUInt32BE(o);
        if (png.toString('latin1', o + 4, o + 8) === type) out.push(png.subarray(o + 8, o + 8 + len));
        o += 12 + len;
    }
    return out;
}
const unfiltered = new WeakMap();
function unfilter(raw, stride, bpp) {
    if (unfiltered.has(raw)) return unfiltered.get(raw);
    const out = Buffer.from(raw);
    for (let y = 0; y * stride < out.length; y++) {
        const row = y * stride, type = out[row];
        for (let x = 1; x < stride; x++) {
            const a = x > bpp ? out[row + x - bpp] : 0, b = y ? out[row - stride + x] : 0, c = x > bpp && y ? out[row - stride + x - bpp] : 0;
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            const pred = type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : type === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
            out[row + x] = (out[row + x] + pred) & 255;
        }
    }
    unfiltered.set(raw, out);
    return out;
}
