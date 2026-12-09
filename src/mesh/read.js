// Reads 3D models into triangle parts for Arch's WebGL mesh:
//   {name, positions (x, y, z per vertex), indices (3 per triangle), colors (0..255 RGB per vertex) or null,
//    color ([r, g, b] 0..255, the part's material colour) or null,
//    texture (a colour texture to sample per vertex, see index.js) or null:
//      {image (file bytes), mime, uvs (2 per vertex), wrap: [s, t] (WebGL wrap modes), flipV, tint (linear RGB per vertex)}}
// Formats: glTF 2.0 (.gltf, .glb), OBJ (+ MTL colours), STL (ASCII, binary), PLY (ASCII, binary) and JSON
// (plain arrays, or an Arch mesh to keep as it is). `up` is the axis the format usually points up.
import {readFileSync} from 'node:fs';
import {dirname, extname, resolve} from 'node:path';
import {MESH_FORMAT} from './encode.js';

// glTF stores linear colours; Arch's mesh shader writes its colours to the screen as they are (sRGB).
export const toSrgb = c => {
    const v = Math.min(1, Math.max(0, c));
    return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
};
const MIME = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp'};

export function readMesh(path) {
    const buffer = readFileSync(path);
    const ext = extname(path).toLowerCase();
    const head = buffer.subarray(0, 4).toString('latin1');
    if (head === 'glTF') return readGltf(parseGlb(buffer), dirname(path), buffer);
    if (ext === '.gltf') return readGltf({json: parseJson(buffer, path)}, dirname(path));
    if (ext === '.obj') return readObj(buffer.toString('utf8'), dirname(path));
    if (ext === '.stl') return readStl(buffer);
    if (ext === '.ply' || head === 'ply\n' || head === 'ply\r') return readPly(buffer);
    if (ext === '.json' || ext === '.txt' || /^\s*[[{]/.test(buffer.subarray(0, 64).toString('utf8'))) return readJson(parseJson(buffer, path));
    throw new Error(`cannot tell the 3D format of ${path}: use .gltf, .glb, .obj, .stl, .ply or .json`);
}

function parseJson(buffer, path) {
    try {
        return JSON.parse(buffer.toString('utf8'));
    } catch (error) {
        throw new Error(`${path} is not valid JSON: ${error.message}`);
    }
}

// ---- glTF 2.0 ----

function parseGlb(buffer) {
    const version = buffer.readUInt32LE(4);
    if (version !== 2) throw new Error(`only glTF 2.0 is supported (this .glb is version ${version})`);
    let offset = 12, json = null, bin = null;
    while (offset + 8 <= buffer.length) {
        const length = buffer.readUInt32LE(offset), type = buffer.readUInt32LE(offset + 4);
        const chunk = buffer.subarray(offset + 8, offset + 8 + length);
        if (type === 0x4E4F534A) json = JSON.parse(chunk.toString('utf8'));
        else if (type === 0x004E4942) bin = chunk;
        offset += 8 + length;
    }
    if (!json) throw new Error('this .glb has no JSON chunk');
    return {json, bin};
}

const COMPONENTS = {5120: [1, 'getInt8', 127], 5121: [1, 'getUint8', 255], 5122: [2, 'getInt16', 32767],
    5123: [2, 'getUint16', 65535], 5125: [4, 'getUint32', 4294967295], 5126: [4, 'getFloat32', 1]};
const WIDTH = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16};
const UNSUPPORTED = {KHR_draco_mesh_compression: 'Draco-compressed', EXT_meshopt_compression: 'meshopt-compressed'};

function readGltf({json: gltf, bin}, dir) {
    const warnings = new Set();
    if (!String(gltf.asset?.version || '').startsWith('2')) throw new Error(`only glTF 2.0 is supported (this file says ${gltf.asset?.version ?? 'nothing'})`);
    for (const ext of gltf.extensionsRequired || [])
        if (UNSUPPORTED[ext]) throw new Error(`this glTF is ${UNSUPPORTED[ext]} (${ext}), which is not supported; export it uncompressed`);
    const buffers = (gltf.buffers || []).map((b, i) => {
        if (b.uri === undefined) {
            if (i === 0 && bin) return bin;
            throw new Error(`glTF buffer ${i} has no data`);
        }
        const data = /^data:[^,]*;base64,(.*)$/s.exec(b.uri);
        if (data) return Buffer.from(data[1], 'base64');
        if (/^[a-z]+:/i.test(b.uri)) throw new Error(`glTF buffer ${i} is not a local file (${b.uri.slice(0, 40)})`);
        return readFileSync(resolve(dir, decodeURIComponent(b.uri)));
    });
    const accessor = index => {
        const a = gltf.accessors?.[index];
        if (!a) throw new Error(`glTF accessor ${index} is missing`);
        if (a.sparse) throw new Error('sparse glTF accessors are not supported');
        const width = WIDTH[a.type], [size, getter, max] = COMPONENTS[a.componentType] || [];
        if (!width || !size) throw new Error(`glTF accessor ${index} has an unknown type`);
        const out = new Float64Array(a.count * width);
        if (a.bufferView === undefined) return {values: out, width};
        const view = gltf.bufferViews[a.bufferView];
        const data = buffers[view.buffer];
        const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const stride = view.byteStride || size * width, base = (view.byteOffset || 0) + (a.byteOffset || 0);
        for (let i = 0; i < a.count; i++)
            for (let k = 0; k < width; k++) {
                const v = dv[getter](base + i * stride + k * size, true);
                out[i * width + k] = a.normalized ? Math.max(v / max, -1) : v;
            }
        return {values: out, width};
    };
    // The bytes of a glTF image: in a buffer view, a data URI, or a file beside the model.
    const imageOf = index => {
        const image = gltf.images?.[index];
        if (!image) return null;
        if (image.bufferView !== undefined) {
            const view = gltf.bufferViews[image.bufferView];
            return {image: buffers[view.buffer].subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength), mime: image.mimeType};
        }
        const data = /^data:([^;,]*)[^,]*;base64,(.*)$/s.exec(image.uri || '');
        if (data) return {image: Buffer.from(data[2], 'base64'), mime: data[1]};
        if (!image.uri || /^[a-z]+:/i.test(image.uri)) return null;
        const path = resolve(dir, decodeURIComponent(image.uri));
        return {image: readFileSync(path), mime: image.mimeType || MIME[extname(path).toLowerCase()]};
    };
    const parts = [];
    const meshPart = (mesh, matrix) => {
        const flip = det3(matrix) < 0;  // a mirroring transform turns the triangles inside out
        for (const [p, primitive] of (mesh.primitives || []).entries()) {
            const mode = primitive.mode ?? 4;
            if (mode < 4) { warnings.add('points and lines in the glTF are skipped (only triangles become a mesh)'); continue; }
            if (primitive.attributes?.POSITION === undefined) continue;
            const {values: raw} = accessor(primitive.attributes.POSITION);
            const n = raw.length / 3, positions = new Array(raw.length);
            for (let i = 0; i < n; i++) {
                const [x, y, z] = [raw[3 * i], raw[3 * i + 1], raw[3 * i + 2]];
                for (let r = 0; r < 3; r++) positions[3 * i + r] = matrix[r] * x + matrix[4 + r] * y + matrix[8 + r] * z + matrix[12 + r];
            }
            let order = primitive.indices === undefined ? Array.from({length: n}, (_, i) => i) : Array.from(accessor(primitive.indices).values);
            const indices = [];
            const add = (a, b, c) => { if (a !== b && b !== c && a !== c) indices.push(...(flip ? [a, c, b] : [a, b, c])); };
            if (mode === 4) for (let i = 0; i + 2 < order.length; i += 3) add(order[i], order[i + 1], order[i + 2]);
            else if (mode === 5) for (let i = 0; i + 2 < order.length; i++) i % 2 ? add(order[i + 1], order[i], order[i + 2]) : add(order[i], order[i + 1], order[i + 2]);
            else if (mode === 6) for (let i = 1; i + 1 < order.length; i++) add(order[0], order[i], order[i + 1]);
            const material = gltf.materials?.[primitive.material]?.pbrMetallicRoughness || {};
            const factor = material.baseColorFactor || [1, 1, 1, 1];
            if (factor[3] < 1) warnings.add('glTF material transparency is ignored; use opacity= on the @mesh line');
            // Linear colour multipliers per vertex: the base colour factor times the vertex colours.
            const tint = new Array(3 * n);
            const vertexColors = primitive.attributes.COLOR_0 !== undefined ? accessor(primitive.attributes.COLOR_0) : null;
            for (let i = 0; i < n; i++)
                for (let c = 0; c < 3; c++) tint[3 * i + c] = factor[c] * (vertexColors ? vertexColors.values[vertexColors.width * i + c] : 1);
            const colors = vertexColors ? tint.map(toSrgb) : null;
            const color = primitive.material === undefined ? null : factor.slice(0, 3).map(toSrgb);
            // The base colour texture (sampled per vertex later), when the part has its coordinates.
            let texture = null;
            const info = material.baseColorTexture;
            if (info) {
                const tex = gltf.textures?.[info.index];
                const uv = primitive.attributes[`TEXCOORD_${info.texCoord ?? 0}`];
                const source = tex?.source ?? tex?.extensions?.EXT_texture_webp?.source;
                const image = source !== undefined && uv !== undefined ? imageOf(source) : null;
                if (info.extensions?.KHR_texture_transform) warnings.add('glTF texture transforms (KHR_texture_transform) are ignored');
                if (image) {
                    const sampler = gltf.samplers?.[tex.sampler] || {};
                    texture = {...image, uvs: Array.from(accessor(uv).values), wrap: [sampler.wrapS ?? 10497, sampler.wrapT ?? 10497], flipV: false, tint};
                } else warnings.add('a glTF texture could not be read (no image or no texture coordinates); its part takes the base colour');
            }
            parts.push({name: `${mesh.name || 'mesh'} ${p + 1}`, positions, indices, colors, color, texture});
        }
    };
    const visit = (index, parent, seen) => {
        if (seen.has(index)) return;
        seen.add(index);
        const node = gltf.nodes[index];
        const matrix = multiply(parent, node.matrix || trs(node));
        if (node.mesh !== undefined) meshPart(gltf.meshes[node.mesh], matrix);
        for (const child of node.children || []) visit(child, matrix, seen);
    };
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const scene = gltf.scenes?.[gltf.scene ?? 0];
    if (scene) for (const node of scene.nodes || []) visit(node, identity, new Set());
    else for (const mesh of gltf.meshes || []) meshPart(mesh, identity);
    return {format: 'glTF', up: 'y', parts, warnings: [...warnings]};
}

// Column-major 4x4 matrices, as glTF writes them.
function multiply(a, b) {
    const out = new Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++)
        out[4 * c + r] = a[r] * b[4 * c] + a[4 + r] * b[4 * c + 1] + a[8 + r] * b[4 * c + 2] + a[12 + r] * b[4 * c + 3];
    return out;
}
function trs({translation: [tx, ty, tz] = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: [sx, sy, sz] = [1, 1, 1]}) {
    return [(1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
}
const det3 = m => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);

// ---- OBJ ----

function readObj(text, dir) {
    const warnings = new Set();
    const vertices = [], vertexColors = [], uvs = [];
    let anyColor = false;
    const materials = new Map();
    const groups = new Map();      // material name -> triangles of OBJ vertex numbers
    let current = '';
    const resolveIndex = (token, count, what = 'vertex') => {
        const i = parseInt(token, 10);
        if (!Number.isInteger(i) || i === 0) throw new Error(`OBJ face refers to ${what} "${token}"`);
        const index = i < 0 ? count + i : i - 1;
        if (index < 0 || index >= count) throw new Error(`OBJ face refers to ${what} ${i}, but only ${count} are defined before it`);
        return index;
    };
    // A face corner: its vertex, and its texture coordinate (-1 for none).
    const corner = token => {
        const [v, vt] = token.split('/');
        return [resolveIndex(v, vertices.length / 3), vt ? resolveIndex(vt, uvs.length / 2, 'texture coordinate') : -1];
    };
    for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*/, '').trim();
        if (!line) continue;
        const [key, ...rest] = line.split(/\s+/);
        if (key === 'v') {
            const v = rest.map(Number);
            vertices.push(v[0], v[1], v[2] ?? 0);
            if (v.length >= 6) { vertexColors.push(v[3], v[4], v[5]); anyColor = true; } else vertexColors.push(NaN, NaN, NaN);
        } else if (key === 'vt') uvs.push(Number(rest[0]), Number(rest[1] ?? 0));
        else if (key === 'f') {
            const face = rest.map(corner);
            if (!groups.has(current)) groups.set(current, []);
            for (let i = 1; i + 1 < face.length; i++) groups.get(current).push(face[0], face[i], face[i + 1]);
        } else if (key === 'usemtl') current = rest.join(' ');
        else if (key === 'mtllib') {
            const file = rest.join(' ');
            try {
                readMtl(readFileSync(resolve(dir, file), 'utf8'), materials, dirname(resolve(dir, file)));
            } catch {
                warnings.add(`material library ${file} could not be read; its colours are not used`);
            }
        }
    }
    const scale = anyColor && vertexColors.some(c => c > 1) ? 1 : 255;
    const parts = [];
    for (const [name, triangles] of groups) {
        if (!triangles.length) continue;
        const material = materials.get(name) || {};
        // A textured material keeps a vertex per (position, texture coordinate) pair.
        let image = null;
        if (material.texture) {
            try {
                image = {image: readFileSync(material.texture), mime: MIME[extname(material.texture).toLowerCase()]};
            } catch {
                warnings.add(`texture ${material.texture} could not be read; its part takes the material colour`);
            }
        }
        const textured = image && triangles.some(([, vt]) => vt >= 0);
        const map = new Map(), positions = [], colors = anyColor ? [] : null, indices = [], uv = [];
        for (const [v, vt] of triangles) {
            const key = textured ? `${v}/${vt}` : v;
            let local = map.get(key);
            if (local === undefined) {
                local = map.size;
                map.set(key, local);
                positions.push(vertices[3 * v], vertices[3 * v + 1], vertices[3 * v + 2]);
                if (colors) for (let c = 0; c < 3; c++) colors.push(Number.isNaN(vertexColors[3 * v + c]) ? 255 : vertexColors[3 * v + c] * scale);
                if (textured) uv.push(vt >= 0 ? uvs[2 * vt] : 0, vt >= 0 ? uvs[2 * vt + 1] : 0);
            }
            indices.push(local);
        }
        const tint = Array.from({length: positions.length}, (_, i) => (material.kd?.[i % 3] ?? 1));
        parts.push({name: name || 'obj', positions, indices, colors, color: material.color || null,
            texture: textured ? {...image, uvs: uv, wrap: [10497, 10497], flipV: true, tint} : null});
    }
    return {format: 'OBJ', up: 'y', parts, warnings: [...warnings]};
}

function readMtl(text, materials, dir) {
    let name = null;
    for (const rawLine of text.split(/\r?\n/)) {
        const [key, ...rest] = rawLine.replace(/#.*/, '').trim().split(/\s+/);
        if (key === 'newmtl') { name = rest.join(' '); materials.set(name, {}); }
        else if (name === null) continue;
        else if (key === 'Kd') {
            const kd = rest.slice(0, 3).map(Number);
            Object.assign(materials.get(name), {kd, color: kd.map(v => Math.min(255, Math.max(0, 255 * v)))});
        } else if (key === 'map_Kd') materials.get(name).texture = resolve(dir, rest.filter(t => !t.startsWith('-')).pop());
    }
}

// ---- STL ----

function readStl(buffer) {
    const binary = buffer.length >= 84 && 84 + 50 * buffer.readUInt32LE(80) === buffer.length;
    const corners = [];
    if (binary) {
        const n = buffer.readUInt32LE(80);
        for (let t = 0; t < n; t++)
            for (let k = 0; k < 9; k++) corners.push(buffer.readFloatLE(84 + 50 * t + 12 + 4 * k));
    } else {
        const text = buffer.toString('latin1');
        if (!/^\s*solid/.test(text)) throw new Error('not an STL file (neither binary nor ASCII "solid ...")');
        for (const m of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) corners.push(Number(m[1]), Number(m[2]), Number(m[3]));
    }
    // Triangles share corners only by position: merge equal ones, so faces can share shading.
    const map = new Map(), positions = [], indices = [];
    for (let i = 0; i < corners.length; i += 3) {
        const key = `${corners[i]},${corners[i + 1]},${corners[i + 2]}`;
        let index = map.get(key);
        if (index === undefined) {
            index = map.size;
            map.set(key, index);
            positions.push(corners[i], corners[i + 1], corners[i + 2]);
        }
        indices.push(index);
    }
    const kept = [];
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = indices.slice(i, i + 3);
        if (a !== b && b !== c && a !== c) kept.push(a, b, c);
    }
    return {format: 'STL', up: 'z', parts: [{name: 'stl', positions, indices: kept, colors: null, color: null}], warnings: []};
}

// ---- PLY ----

const PLY_TYPES = {char: ['getInt8', 1], int8: ['getInt8', 1], uchar: ['getUint8', 1], uint8: ['getUint8', 1],
    short: ['getInt16', 2], int16: ['getInt16', 2], ushort: ['getUint16', 2], uint16: ['getUint16', 2],
    int: ['getInt32', 4], int32: ['getInt32', 4], uint: ['getUint32', 4], uint32: ['getUint32', 4],
    float: ['getFloat32', 4], float32: ['getFloat32', 4], double: ['getFloat64', 8], float64: ['getFloat64', 8]};

function readPly(buffer) {
    const end = buffer.indexOf('end_header');
    if (end < 0) throw new Error('PLY file has no end_header');
    const headerEnd = buffer.indexOf('\n', end) + 1;
    const header = buffer.subarray(0, headerEnd).toString('latin1').split(/\r?\n/).map(l => l.trim().split(/\s+/));
    let format = 'ascii';
    const elements = [];
    for (const [key, ...rest] of header) {
        if (key === 'format') format = rest[0];
        else if (key === 'element') elements.push({name: rest[0], count: Number(rest[1]), properties: []});
        else if (key === 'property') {
            const el = elements[elements.length - 1];
            if (rest[0] === 'list') el.properties.push({list: true, count: rest[1], type: rest[2], name: rest[3]});
            else el.properties.push({type: rest[0], name: rest[1]});
        }
    }
    for (const el of elements) for (const p of el.properties)
        if (!PLY_TYPES[p.type] || (p.list && !PLY_TYPES[p.count])) throw new Error(`PLY property type "${p.type}" is not supported`);
    let next;
    if (format === 'ascii') {
        const tokens = buffer.subarray(headerEnd).toString('latin1').split(/\s+/).filter(Boolean);
        let t = 0;
        next = () => Number(tokens[t++]);
    } else if (format === 'binary_little_endian' || format === 'binary_big_endian') {
        const little = format === 'binary_little_endian';
        const dv = new DataView(buffer.buffer, buffer.byteOffset + headerEnd, buffer.length - headerEnd);
        let o = 0;
        next = type => { const [getter, size] = PLY_TYPES[type]; const v = dv[getter](o, little); o += size; return v; };
    } else throw new Error(`PLY format ${format} is not supported`);
    const positions = [], colors = [], indices = [];
    let hasColor = false, colorScale = 1;
    for (const el of elements) {
        const names = el.properties.map(p => p.name);
        const at = name => names.indexOf(name);
        const [ix, iy, iz] = ['x', 'y', 'z'].map(at);
        const rgb = [['red', 'r', 'diffuse_red'], ['green', 'g', 'diffuse_green'], ['blue', 'b', 'diffuse_blue']].map(alts => alts.map(at).find(i => i >= 0) ?? -1);
        if (el.name === 'vertex' && rgb.every(i => i >= 0)) {
            hasColor = true;
            colorScale = /float|double/.test(el.properties[rgb[0]].type) ? 255 : 1;
        }
        for (let i = 0; i < el.count; i++) {
            const row = el.properties.map(p => {
                if (!p.list) return next(p.type);
                const n = next(p.count);
                return Array.from({length: n}, () => next(p.type));
            });
            if (el.name === 'vertex') {
                positions.push(row[ix], row[iy], iz >= 0 ? row[iz] : 0);
                if (hasColor) colors.push(...rgb.map(k => row[k] * colorScale));
            } else if (el.name === 'face') {
                const face = row[el.properties.findIndex(p => p.list && /vertex_ind(ex|ices)/.test(p.name))];
                if (face) for (let k = 1; k + 1 < face.length; k++) indices.push(face[0], face[k], face[k + 1]);
            }
        }
    }
    if (!positions.length) throw new Error('PLY file has no vertices');
    if (!indices.length) throw new Error('PLY file has no faces (point clouds cannot become a mesh)');
    return {format: 'PLY', up: 'z', parts: [{name: 'ply', positions, indices, colors: hasColor ? colors : null, color: null}], warnings: []};
}

// ---- JSON ----

// An Arch mesh (format arch-indexed-triangles-v1, alone or as an Arch save file's "webglMesh"), or
// plain arrays: {positions, indices?, colors?, color?}, a list of those, or {parts: [...]}.
function readJson(data) {
    const archive = data?.format === MESH_FORMAT ? data : data?.webglMesh;
    if (archive) {
        if (archive.format !== MESH_FORMAT) throw new Error(`unknown Arch mesh format ${archive.format}`);
        return {format: 'Arch mesh', up: 'z', parts: [], archive, warnings: []};
    }
    if (data?.pondArchParametricAtlas) throw new Error('this file holds an older Arch mesh format, which cannot be imported');
    const list = Array.isArray(data) ? data : Array.isArray(data?.parts) ? data.parts : [data];
    const parts = list.map((part, i) => {
        if (!part || typeof part !== 'object' || !part.positions) throw new Error('mesh JSON needs "positions" (x, y, z per vertex), or an Arch mesh');
        const positions = part.positions.flat(), n = positions.length / 3;
        const indices = part.indices ? part.indices.flat() : Array.from({length: n - n % 3}, (_, k) => k);
        let colors = part.colors ? part.colors.flat() : null;
        if (colors && colors.length !== 3 * n) {
            if (colors.length === 4 * n) colors = colors.filter((_, k) => k % 4 !== 3);
            else throw new Error('mesh JSON "colors" needs one RGB (or RGBA) colour per vertex');
        }
        if (colors && colors.every(c => c <= 1)) colors = colors.map(c => 255 * c);
        return {name: part.name || `part ${i + 1}`, positions, indices, colors, color: part.color ? colorOf(part.color) : null};
    });
    return {format: 'JSON', up: 'z', parts, warnings: []};
}

export function colorOf(value) {
    if (Array.isArray(value)) return value.slice(0, 3).map(c => (value.every(v => v <= 1) ? 255 * c : c));
    const hex = /^#?([0-9a-f]{6})$/i.exec(String(value));
    if (!hex) throw new Error(`mesh colour "${value}" should be #rrggbb or [r, g, b]`);
    return [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16));
}
