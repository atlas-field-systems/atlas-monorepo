// Shapes that stand in the air, at their true heights above sea level. MapLibre's own blocks rest on each map tile's ground,
// so they change shape with every zoom step. Here the terrain hides whatever is below it, so a wall always meets the ground.
import type { Polygon } from "@atlas-field-systems/api";
import earcut, { flatten } from "earcut";
import { MercatorCoordinate, type CustomLayerInterface, type Map } from "maplibre-gl";
import { point, segments, type Point } from "../geo";

export type Corner = Point & { altitude: number };
/** Two corners make an edge, three make a face. */
export type Piece = { color: string; opacity: number; corners: [Corner, Corner] | [Corner, Corner, Corner] };

/** A block of air. With `down`, fainter walls carry on from its bottom to that height. */
export function blockOf(outline: Polygon["coordinates"], bottom: number, top: number, color: string, strong: boolean, down?: number): Piece[] {
  const pieces: Piece[] = [];
  const bold = strong ? 1.6 : 1;
  const wall = (a: Point, b: Point, low: number, high: number, opacity: number) => {
    const [al, ah, bl, bh] = [{ ...a, altitude: low }, { ...a, altitude: high }, { ...b, altitude: low }, { ...b, altitude: high }];
    pieces.push({ color, opacity, corners: [al, bl, bh] }, { color, opacity, corners: [al, bh, ah] });
  };
  const edge = (a: Point, b: Point, altitude: number, opacity: number) => pieces.push({ color, opacity, corners: [{ ...a, altitude }, { ...b, altitude }] });
  for (const ring of outline) {
    segments(ring.map(point)).forEach(([a, b]) => {
      // Walls facing east or west are a little brighter, which makes the corners readable.
      const turn = Math.atan2(b.latitude - a.latitude, (b.longitude - a.longitude) * 0.8);
      const light = 0.09 + 0.07 * Math.sin(turn) ** 2;
      wall(a, b, bottom, top, light * bold);
      edge(a, b, top, 0.55 * bold);
      edge(a, b, bottom, 0.35 * bold);
      if (down !== undefined) wall(a, b, down, bottom, light * 0.45 * bold);
    });
  }
  const { vertices, holes, dimensions } = flatten(outline);
  const flat = earcut(vertices, holes, dimensions);
  function corner(i: number): Corner {
    const start = flat[i]! * dimensions;
    return { longitude: vertices[start]!, latitude: vertices[start + 1]!, altitude: top };
  }
  for (let i = 0; i < flat.length; i += 3)
    pieces.push({ color, opacity: 0.12 * bold, corners: [corner(i), corner(i + 1), corner(i + 2)] });
  return pieces;
}

const vertex = `#version 300 es
uniform mat4 u_matrix;
uniform vec2 u_size;
in vec3 a_here, a_there;
in float a_side;
in vec4 a_color;
out vec4 color;
void main() {
  gl_Position = u_matrix * vec4(a_here, 1.0);
  if (a_side != 0.0) {
    vec4 there = u_matrix * vec4(a_there, 1.0);
    vec2 along = normalize((there.xy / there.w - gl_Position.xy / gl_Position.w) * u_size);
    gl_Position.xy += vec2(-along.y, along.x) * a_side * 1.5 / u_size * gl_Position.w;
  }
  color = vec4(a_color.rgb * a_color.a, a_color.a);
}`;
const fragment = `#version 300 es
precision mediump float;
in vec4 color;
out vec4 result;
void main() { result = color; }`;
const width = 11;

export function solidLayer(map: Map) {
  let origin = MercatorCoordinate.fromLngLat([0, 0]);
  let data = new Float32Array();
  let fresh = false;
  let program: WebGLProgram, buffer: WebGLBuffer, array: WebGLVertexArrayObject;
  const layer: CustomLayerInterface = {
    id: "solids", type: "custom", renderingMode: "3d",
    onAdd(_, context) {
      const gl = context;
      program = gl.createProgram();
      for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
        const shader = gl.createShader(type)!;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      buffer = gl.createBuffer();
      array = gl.createVertexArray();
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const [name, size, start] of [["a_here", 3, 0], ["a_there", 3, 3], ["a_side", 1, 6], ["a_color", 4, 7]] as const) {
        const at = gl.getAttribLocation(program, name);
        gl.enableVertexAttribArray(at);
        gl.vertexAttribPointer(at, size, gl.FLOAT, false, width * 4, start * 4);
      }
      gl.bindVertexArray(null);
    },
    render(context, { defaultProjectionData: { mainMatrix } }) {
      if (!data.length) return;
      const gl = context;
      // Vertices are kept relative to one of them, because a 32-bit world coordinate is only good to a couple of meters.
      const matrix = Float64Array.from(mainMatrix);
      for (let row = 0; row < 4; row++) {
        const offset = matrix[row]! * origin.x + matrix[4 + row]! * origin.y + matrix[8 + row]! * origin.z;
        matrix[12 + row] = matrix[12 + row]! + offset;
      }
      gl.useProgram(program);
      gl.uniformMatrix4fv(gl.getUniformLocation(program, "u_matrix"), false, new Float32Array(matrix));
      gl.uniform2f(gl.getUniformLocation(program, "u_size"), gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      if (fresh) gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      fresh = false;
      gl.disable(gl.CULL_FACE);
      gl.depthMask(false);
      gl.drawArrays(gl.TRIANGLES, 0, data.length / width);
      gl.bindVertexArray(null);
    },
  };
  function set(pieces: Piece[]) {
    if (!pieces.length && !data.length) return;
    const values: number[] = [];
    const place = ({ latitude, longitude, altitude }: Corner) => MercatorCoordinate.fromLngLat([longitude, latitude], altitude);
    if (pieces[0]) origin = place(pieces[0].corners[0]);
    function relative(corner: Corner) {
      const { x, y, z } = place(corner);
      return [x - origin.x, y - origin.y, z - origin.z];
    }
    for (const { color, opacity, corners } of pieces) {
      const paint = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).concat(Math.min(1, opacity));
      if (corners.length === 3) {
        for (const corner of corners) {
          const spot = relative(corner);
          values.push(...spot, ...spot, 0, ...paint);
        }
      } else {
        const a = relative(corners[0]), b = relative(corners[1]);
        for (const [here, there, side] of [[a, b, 1], [a, b, -1], [b, a, -1], [a, b, -1], [b, a, 1], [b, a, -1]] as const)
          values.push(...here, ...there, side, ...paint);
      }
    }
    data = new Float32Array(values);
    fresh = true;
    map.triggerRepaint();
  }
  return { layer, set };
}
