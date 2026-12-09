// Arch 2.0.09's WebGL mesh ("webglMesh" in a save file, format arch-indexed-triangles-v1): indexed
// triangles in graph coordinates (z up), one RGB colour per vertex, in layers of their own opacity.
// Arch draws them in 3D view with its own shader (no lighting), after decoding each layer in a worker.
//
// A layer's data is base64 of gzip of, byte-planar (all first bytes, then all second bytes, ...):
//   positions: 3V little-endian float32 (x, y, z per vertex)          4 planes of 3V bytes
//   indices:   3F int32 deltas from the previous index (the first from 0) 4 planes of 3F bytes
//   colours:   R of every vertex, then G, then B                       3 planes of V bytes
// Grouping like bytes together lets gzip find their patterns.
import {gzipSync, gunzipSync} from 'node:zlib';

export const MESH_FORMAT = 'arch-indexed-triangles-v1';
const LIMIT = 0x7fffffff;    // Arch refuses a layer with 15 V + 12 F above this

// positions: numbers (3 per vertex); indices: integers (3 per triangle); colors: 0..255 (3 per vertex).
export function encodeLayer({positions, indices, colors, opacity = 1, visible = true}) {
    const V = positions.length / 3, F = indices.length / 3;
    if (!Number.isInteger(V) || V < 1) throw new Error('a mesh layer needs at least one vertex (3 numbers each)');
    if (!Number.isInteger(F) || F < 1) throw new Error('a mesh layer needs at least one triangle (3 indices each)');
    if (colors.length !== 3 * V) throw new Error('a mesh layer needs one RGB colour per vertex');
    if (15 * V + 12 * F > LIMIT) throw new Error(`mesh layer too large for Arch (${V} vertices, ${F} triangles)`);
    if (!(opacity >= 0 && opacity <= 1)) throw new Error('mesh opacity must be between 0 and 1');
    const points = 3 * V, count = 3 * F;
    const raw = Buffer.alloc(5 * points + 4 * count);
    const floats = new Float32Array(points);
    for (let i = 0; i < points; i++) {
        floats[i] = positions[i];
        if (!Number.isFinite(floats[i])) throw new Error('mesh coordinates must be finite numbers');
    }
    const bytes = new Uint8Array(floats.buffer);
    for (let i = 0; i < points; i++)
        for (let k = 0; k < 4; k++) raw[k * points + i] = bytes[4 * i + k];
    const start = 4 * points;
    let previous = 0;
    for (let i = 0; i < count; i++) {
        const index = indices[i];
        if (!Number.isInteger(index) || index < 0 || index >= V) throw new Error(`mesh index ${index} is outside 0..${V - 1}`);
        const delta = (index - previous) | 0;
        previous = index;
        for (let k = 0; k < 4; k++) raw[start + k * count + i] = (delta >>> (8 * k)) & 255;
    }
    const colorStart = 4 * (points + count);
    for (let i = 0; i < V; i++)
        for (let c = 0; c < 3; c++) raw[colorStart + c * V + i] = Math.max(0, Math.min(255, Math.round(colors[3 * i + c])));
    const layer = {vertices: V, faces: F, data: gzipSync(raw, {level: 9}).toString('base64'), opacity};
    if (visible === false) layer.visible = false;
    return layer;
}

// The save-file object for some layers (see encodeLayer).
export function meshArchive(layers, {cameraFovDegrees} = {}) {
    const out = {format: MESH_FORMAT, faces: layers.reduce((sum, layer) => sum + layer.faces, 0), layers};
    if (cameraFovDegrees !== undefined) out.cameraFovDegrees = cameraFovDegrees;
    return out;
}

// The inverse of encodeLayer, as Arch's worker decodes a layer: {positions, indices, colors}.
export function decodeLayer(layer) {
    const points = 3 * layer.vertices, count = 3 * layer.faces;
    const raw = gunzipSync(Buffer.from(layer.data, 'base64'));
    if (raw.length !== 5 * points + 4 * count) throw new Error('mesh layer data has the wrong length');
    const word = (offset, stride) => raw[offset] | (raw[offset + stride] << 8) | (raw[offset + 2 * stride] << 16) | (raw[offset + 3 * stride] << 24);
    const bits = new Uint32Array(points);
    for (let i = 0; i < points; i++) bits[i] = word(i, points);
    const positions = new Float32Array(bits.buffer);
    const indices = new Uint32Array(count);
    let vertex = 0;
    for (let i = 0; i < count; i++) {
        vertex += word(4 * points + i, count);
        if (vertex < 0 || vertex >= layer.vertices) throw new Error('mesh index out of range');
        indices[i] = vertex;
    }
    const colors = new Uint8Array(points), colorStart = 4 * (points + count);
    for (let i = 0; i < layer.vertices; i++)
        for (let c = 0; c < 3; c++) colors[3 * i + c] = raw[colorStart + c * layer.vertices + i];
    return {positions, indices, colors};
}
