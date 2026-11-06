/**
 * Apply a color matrix to a preview frame with a WebGL shader.
 *
 * Why it exists: `ctx.filter = url(#…)` on a canvas fed by a hardware decoder is
 * sometimes skipped by Chrome's compositor (see `ScreenViewer`) — the simulation
 * flickered on and off. The shader computes the matrix itself, on the GPU, so the
 * result is reliable and cheap even with many streams.
 *
 * **One context for the whole app.** Each preview couldn't get its own — Chrome
 * keeps ~16, and the farm can show more phones at once. JS is single-threaded, so
 * sharing one offscreen canvas is safe: `apply2` renders and immediately redraws the
 * result onto the visible canvas; nothing carries between different phones' frames.
 *
 * The matrix is 4×5 (RGBA + offset) from `combinedMatrix`. These transforms
 * (inversion, grayscale, color blindness) don't touch alpha and have a zero alpha
 * coefficient, so a `mat3` for colors and a `vec3` for the offset suffice — computed
 * in sRGB, just as the SVG filter did (`colorInterpolationFilters`).
 */

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `
precision mediump float;
uniform sampler2D u_tex;
uniform mat3 u_mat;
uniform vec3 u_off;
varying vec2 v_uv;
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  vec3 rgb = clamp(u_mat * c.rgb + u_off, 0.0, 1.0);
  gl_FragColor = vec4(rgb, c.a);
}`;

class ColorFilterWebGL {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private uMat: WebGLUniformLocation | null = null;
  private uOff: WebGLUniformLocation | null = null;
  private uTex: WebGLUniformLocation | null = null;
  private tex: WebGLTexture | null = null;
  private lost = false;

  constructor() {
    this.canvas = document.createElement('canvas');
    try {
      const gl = this.canvas.getContext('webgl', {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
      }) as WebGLRenderingContext | null;
      if (!gl) return;
      this.canvas.addEventListener('webglcontextlost', (e) => {
        // Without preventDefault the context never returns; we fall back to the SVG
        // filter anyway, so we mark it unavailable and don't try further.
        e.preventDefault();
        this.lost = true;
      });

      const vs = this.compile(gl, gl.VERTEX_SHADER, VERT);
      const fs = this.compile(gl, gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return;
      const program = gl.createProgram();
      if (!program) return;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );
      const aPos = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      this.uMat = gl.getUniformLocation(program, 'u_mat');
      this.uOff = gl.getUniformLocation(program, 'u_off');
      this.uTex = gl.getUniformLocation(program, 'u_tex');

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      this.gl = gl;
      this.program = program;
      this.tex = tex;
    } catch {
      this.gl = null;
    }
  }

  private compile(
    gl: WebGLRenderingContext,
    kind: number,
    source: string
  ): WebGLShader | null {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
    return shader;
  }

  get available(): boolean {
    return this.gl != null && !this.lost;
  }

  /**
   * Renders `source` through the matrix and returns a canvas with the result (to be
   * redrawn onto the visible canvas). `null` when WebGL is unavailable or the
   * texture upload failed — then the caller falls back to the SVG filter.
   */
  apply2(
    source: TexImageSource,
    matrix: number[][],
    width: number,
    height: number
  ): HTMLCanvasElement | null {
    const gl = this.gl;
    if (!gl || this.lost || width === 0 || height === 0) return null;

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    // A 2D canvas has its origin top-left, a WebGL texture bottom-left — flipping
    // vertically on upload reconciles both so `drawImage` of the result isn't
    // upside down.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    } catch {
      return null;
    }

    // mat3 in column-major order: column j is [row0[j], row1[j], row2[j]].
    const m = matrix;
    gl.uniformMatrix3fv(this.uMat, false, new Float32Array([
      m[0][0], m[1][0], m[2][0],
      m[0][1], m[1][1], m[2][1],
      m[0][2], m[1][2], m[2][2],
    ]));
    gl.uniform3fv(this.uOff, new Float32Array([m[0][4], m[1][4], m[2][4]]));
    gl.uniform1i(this.uTex, 0);

    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return this.canvas;
  }
}

let shared: ColorFilterWebGL | null = null;

/** Shared WebGL filter — one for the whole app (see the header). */
export function colorFilterWebGL(): ColorFilterWebGL {
  if (!shared) shared = new ColorFilterWebGL();
  return shared;
}
