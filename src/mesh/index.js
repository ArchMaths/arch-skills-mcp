// A 3D model file -> one layer of Arch's WebGL mesh (see encode.js), for the @mesh script line.
// Colour textures become vertex colours: Arch's mesh has one colour per vertex.
//
// Arch draws the mesh with flat vertex colours and no lighting, so a single-colour model would show as
// a silhouette. Unless its colours are the model's own vertex colours (scans usually have their light
// baked in already), each vertex is shaded once here, by a fixed light: as a model of an object lit from
// above and in front. Faces meeting at an edge sharper than CREASE_DEGREES do not share a shaded vertex.
import {resolve, relative, basename, extname, sep} from 'node:path';
import {readMesh, colorOf, toSrgb} from './read.js';
import {encodeLayer, decodeLayer} from './encode.js';

export const DEFAULT_MESH_COLOR = [190, 196, 206];
const CREASE_DEGREES = 50;
const LIGHT = normalize([0.55, 0.3, 0.78]);     // above, on Arch's default camera side (+x, +y)
const AMBIENT = 0.38, DIFFUSE = 0.5, SKY = 0.16;
const LARGE_FACES = 400000;

function normalize([x, y, z]) {
    const l = Math.hypot(x, y, z) || 1;
    return [x / l, y / l, z / l];
}

// options: {fit, scale, move: [x, y, z], up: 'y'|'z', color: '#rrggbb' or [r, g, b], shade: bool, opacity, hidden}
// decodeImage(bytes, mime) -> {width, height, data (RGBA bytes)}: decodes textures (the engine does it in Chrome);
// without it, textured parts take their material colour.
// Returns {layers, stats: {format, vertices, faces}, warnings}.
export async function loadMesh(path, options = {}, baseDir = process.cwd(), {decodeImage} = {}) {
    if (options.fit !== undefined && options.scale !== undefined) throw new Error('use fit= or scale=, not both');
    const file = resolve(baseDir, path);
    const model = readMesh(file);
    const warnings = [...model.warnings];
    const geometry = ['fit', 'scale', 'move', 'up', 'color', 'shade'].some(k => options[k] !== undefined);
    if (model.archive) {
        // An Arch mesh: kept exactly, unless the geometry or colours are to change.
        if (!geometry) {
            const layers = model.archive.layers.map(layer => {
                const out = {...layer};
                if (options.opacity !== undefined) out.opacity = options.opacity;
                if (options.hidden) out.visible = false;
                return out;
            });
            return {layers, cameraFovDegrees: model.archive.cameraFovDegrees, stats: stats(model.format, layers), warnings};
        }
        model.parts = model.archive.layers.map((layer, i) => {
            const {positions, indices, colors} = decodeLayer(layer);
            return {name: `layer ${i + 1}`, positions: Array.from(positions), indices: Array.from(indices), colors: Array.from(colors), color: null};
        });
    }
    const parts = model.parts.filter(p => p.indices.length >= 3);
    if (!parts.length) throw new Error(`${path} has no triangles`);
    // Texture colours, sampled at each vertex, become the part's colours (shaded like material colours).
    const decoded = new Map();
    for (const part of parts.filter(p => p.texture && options.color === undefined)) {
        if (!decodeImage) { warnings.push('textures are only read when the scene is built in Arch; textured parts take their material colour'); break; }
        let image = decoded.get(part.texture.image);
        if (image === undefined) {
            try {
                image = await decodeImage(part.texture.image, part.texture.mime);
            } catch (error) {
                warnings.push(`a texture could not be decoded (${error.message}); its part takes the material colour`);
                image = null;
            }
            decoded.set(part.texture.image, image);
        }
        if (image) part.textureColors = sampleTexture(image, part.texture);
    }
    const up = options.up ?? model.up;

    // Merge the parts: one vertex list, colours per vertex, and whether each vertex is to be shaded.
    const positions = [], colors = [], shaded = [], indices = [];
    const override = options.color !== undefined ? colorOf(options.color) : null;
    for (const part of parts) {
        const base = positions.length / 3, n = part.positions.length / 3;
        const textured = !override && part.textureColors;
        const own = !override && !textured && part.colors;
        const shade = options.shade ?? !own;
        for (let i = 0; i < n; i++) {
            const [x, y, z] = part.positions.slice(3 * i, 3 * i + 3);
            positions.push(...(up === 'y' ? [x, -z, y] : [x, y, z]));
            colors.push(...(override || (textured ? part.textureColors.slice(3 * i, 3 * i + 3)
                : own ? part.colors.slice(3 * i, 3 * i + 3) : part.color || DEFAULT_MESH_COLOR)));
            shaded.push(shade);
        }
        for (const index of part.indices) indices.push(base + index);
    }
    transform(positions, options);

    const mesh = shadeMesh(positions, indices, colors, shaded);
    if (mesh.indices.length / 3 > LARGE_FACES)
        warnings.push(`${mesh.indices.length / 3} triangles: the save file grows by about ${Math.round(mesh.indices.length * 4.5 / 1e6)} MB; a simplified model opens faster`);
    const layer = encodeLayer({...mesh, opacity: options.opacity ?? 1, visible: !options.hidden});
    return {layers: [layer], stats: stats(model.format, [layer]), warnings};
}

// The texture's colour at each vertex (bilinear, with the sampler's wrap modes), times the part's linear tint
// (glTF: base colour factor and vertex colours), as sRGB 0..255.
function sampleTexture({width, height, data}, {uvs, wrap, flipV, tint}) {
    const toLinear = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    const table = Array.from({length: 256}, (_, c) => toLinear(c));
    const fold = (t, mode) => mode === 33071 ? Math.min(1, Math.max(0, t))                     // clamp to edge
        : mode === 33648 ? 1 - Math.abs((((t % 2) + 2) % 2) - 1) : t - Math.floor(t);        // mirrored repeat : repeat
    const texel = (x, y, c) => table[data[4 * (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) + c]];
    const out = new Array(uvs.length / 2 * 3);
    for (let i = 0; i < uvs.length / 2; i++) {
        const u = fold(uvs[2 * i], wrap[0]), v = fold(flipV ? 1 - uvs[2 * i + 1] : uvs[2 * i + 1], wrap[1]);
        const fx = u * width - 0.5, fy = v * height - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
        for (let c = 0; c < 3; c++) {
            const linear = (1 - ay) * ((1 - ax) * texel(x0, y0, c) + ax * texel(x0 + 1, y0, c)) + ay * ((1 - ax) * texel(x0, y0 + 1, c) + ax * texel(x0 + 1, y0 + 1, c));
            out[3 * i + c] = toSrgb(linear * (tint ? tint[3 * i + c] : 1));
        }
    }
    return out;
}

const stats = (format, layers) => ({format, layers: layers.length,
    vertices: layers.reduce((n, l) => n + l.vertices, 0), faces: layers.reduce((n, l) => n + l.faces, 0)});

// fit=s: centre the model at the origin and scale its largest side to s; scale=k; then move by (x, y, z).
function transform(positions, {fit, scale, move}) {
    let k = scale ?? 1, centre = [0, 0, 0];
    if (fit !== undefined) {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < positions.length; i++) {
            lo[i % 3] = Math.min(lo[i % 3], positions[i]);
            hi[i % 3] = Math.max(hi[i % 3], positions[i]);
        }
        const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        if (!(size > 0)) throw new Error('the model has no extent to fit');
        k = fit / size;
        centre = lo.map((l, i) => (l + hi[i]) / 2);
    }
    const shift = move || [0, 0, 0];
    for (let i = 0; i < positions.length; i++) positions[i] = (positions[i] - centre[i % 3]) * k + shift[i % 3];
}

// Bakes the light into the colours of shaded vertices, splitting a vertex where the faces around it
// would shade it differently (across a crease). Faces meet by position, not by vertex: models often
// repeat a vertex along texture or material seams, which must not show as seams in the light.
function shadeMesh(positions, indices, colors, shaded) {
    const faces = indices.length / 3;
    const normals = new Float64Array(indices.length);    // per face: area-weighted normal (cross product)
    const spot = new Map(), at = [];                     // vertex -> list of faces at its position
    for (let v = 0; v < positions.length / 3; v++) {
        const key = `${positions[3 * v]},${positions[3 * v + 1]},${positions[3 * v + 2]}`;
        if (!spot.has(key)) spot.set(key, []);
        at.push(spot.get(key));
    }
    const incident = at;
    for (let f = 0; f < faces; f++) {
        const [a, b, c] = [indices[3 * f], indices[3 * f + 1], indices[3 * f + 2]];
        const p = i => positions.slice(3 * i, 3 * i + 3);
        const [pa, pb, pc] = [p(a), p(b), p(c)];
        const u = pb.map((v, i) => v - pa[i]), w = pc.map((v, i) => v - pa[i]);
        normals.set([u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], 3 * f);
        for (const v of [a, b, c]) incident[v].push(f);
    }
    const units = [];
    for (let f = 0; f < faces; f++) units.push(normalize([normals[3 * f], normals[3 * f + 1], normals[3 * f + 2]]));
    const unit = f => units[f];
    const crease = Math.cos(CREASE_DEGREES * Math.PI / 180);
    const out = {positions: [], indices: [], colors: []};
    const made = new Map();
    for (let f = 0; f < faces; f++) {
        const nf = unit(f);
        for (let k = 0; k < 3; k++) {
            const v = indices[3 * f + k];
            let color = colors.slice(3 * v, 3 * v + 3);
            if (shaded[v]) {
                const sum = [0, 0, 0];
                for (const g of incident[v]) {
                    const ng = unit(g);
                    if (ng[0] * nf[0] + ng[1] * nf[1] + ng[2] * nf[2] < crease) continue;
                    for (let i = 0; i < 3; i++) sum[i] += normals[3 * g + i];
                }
                const n = normalize(sum);
                const light = AMBIENT + DIFFUSE * Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]) + SKY * (0.5 + 0.5 * n[2]);
                color = color.map(c => Math.min(255, Math.round(c * light)));
            } else color = color.map(Math.round);
            const key = `${v},${color.join(',')}`;
            let index = made.get(key);
            if (index === undefined) {
                index = made.size;
                made.set(key, index);
                out.positions.push(...positions.slice(3 * v, 3 * v + 3));
                out.colors.push(...color);
            }
            out.indices.push(index);
        }
    }
    return out;
}

// mesh2arch / arch_mesh: a scene script that imports one model into a 3D view. fit (default 10, a good size in
// Arch's default 16-unit box) centres the model at the origin; fit: 0 keeps the file's own coordinates.
export const MESH_IMPORT_FIT = 10;
export function meshScript(modelPath, {scriptDir = process.cwd(), title, fit = MESH_IMPORT_FIT, scale, move, up, color, shade, opacity} = {}) {
    const file = relative(resolve(scriptDir), resolve(modelPath)).split(sep).join('/') || basename(modelPath);
    const options = [];
    if (scale !== undefined) options.push(`scale=${scale}`);
    else if (fit) options.push(`fit=${fit}`);
    if (move) options.push(`move=${move.join(',')}`);
    if (up) options.push(`up=${up}`);
    if (color) options.push(`color=${color}`);
    if (shade !== undefined) options.push(`shade=${shade ? 'on' : 'off'}`);
    if (opacity !== undefined) options.push(`opacity=${opacity}`);
    const name = (title || basename(modelPath, extname(modelPath))).replace(/\s+/g, ' ');
    return [`@title ${name}`,
        `# Imported by mesh2arch: Arch 2.0.09+ draws the model as a WebGL mesh in 3D view. Change the @mesh options and rebuild.`,
        '@view 3d azimuth=35 elevation=25',
        `@mesh ${/[\s"]/.test(file) ? `"${file}"` : file}${options.length ? ' ' + options.join(' ') : ''}`, ''].join('\n');
}
