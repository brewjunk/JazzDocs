import { SPINE_SHADE, type BookSize } from "./pdfBook";
import type { PageFold, TurnDirection } from "./pdfPageTurn";
import type { PdfSpread } from "./pdfSpreads";

/** One frame of a turning page. */
export interface CurlScene {
  screen: BookSize;
  /** Where the middle of the book is on the screen. */
  center: { x: number; y: number };
  paper: BookSize;
  /** Moves the eye back along with the zoom, so that the page bends the same at every size. */
  zoom: number;
  direction: TurnDirection;
  fold: PageFold;
  /** The pages that lie flat below the turning one. */
  below: PdfSpread;
  /** The page being turned, and the one on its back. */
  front: number | null;
  back: number | null;
}

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

const GRID_COLUMNS = 110;
const GRID_ROWS = 36;

function glslNumber(value: number): string {
  return Number.isInteger(value) ? `${value}.` : String(value);
}

/** The same shade at the spine as the resting pages have. */
const SHADE = (() => {
  const { color, stops } = SPINE_SHADE;
  const parts = stops.slice(1).map(([at, opacity], index) => {
    const [from, before] = stops[index] ?? [0, 0];
    return `if (x < ${glslNumber(at)}) return mix(${glslNumber(before)}, ${glslNumber(opacity)}, (x - ${glslNumber(from)}) / ${glslNumber(at - from)});`;
  });
  return `
float shadeAt(float x) { ${parts.join("\n")} return 0.; }
vec3 atSpine(vec3 c, float x) { return mix(c, vec3(${color.map((c) => glslNumber(c / 255)).join(",")}), shadeAt(x)); }`;
})();

/**
 * Text stays sharp while it moves between the pixels of the screen, which the blending of WebGL
 * would blur (Catmull-Rom, without the corners). At rest it gives the exact pixels of the picture.
 */
const SHARP = `
vec3 sharp(sampler2D picture, vec2 size, vec2 uv) {
  vec2 at = uv*size; vec2 middle = floor(at - .5) + .5; vec2 f = at - middle;
  vec2 w0 = f*(-.5 + f*(1. - .5*f)); vec2 w1 = 1. + f*f*(-2.5 + 1.5*f);
  vec2 w2 = f*(.5 + f*(2. - 1.5*f)); vec2 w3 = f*f*(-.5 + .5*f);
  vec2 w12 = w1 + w2; vec2 p0 = (middle - 1.)/size; vec2 p3 = (middle + 2.)/size;
  vec2 p12 = (middle + w2/w12)/size;
  float top = w12.x*w0.y, left = w0.x*w12.y, center = w12.x*w12.y, right = w3.x*w12.y, bottom = w12.x*w3.y;
  vec3 sum = texture2D(picture, vec2(p12.x, p0.y)).rgb*top + texture2D(picture, vec2(p0.x, p12.y)).rgb*left
    + texture2D(picture, p12).rgb*center + texture2D(picture, vec2(p3.x, p12.y)).rgb*right
    + texture2D(picture, vec2(p12.x, p3.y)).rgb*bottom;
  return clamp(sum/(top + left + center + right + bottom), 0., 1.);
}`;

const FOLD = `
uniform vec2 uPage, uNormal; uniform float uFold, uRadius, uLift;
float outside(vec2 p) {
  vec2 d = max(vec2(max(p.x - uPage.x, -p.x - uPage.x*.02), abs(p.y) - uPage.y*.5), 0.);
  return length(d);
}
// How dark the turning page makes this point of the pages below it.
float shadowAt(vec2 q) {
  float o = dot(q - vec2(uFold, 0.), uNormal); float d;
  if (o < uRadius) {
    float s = o <= 0. ? 3.14159*uRadius - o : uRadius*(3.14159 - asin(clamp(o/uRadius, 0., 1.)));
    d = outside(q + uNormal*(s - o));
  } else {
    d = length(vec2(o - uRadius, outside(q + uNormal*(1.5708*uRadius - o))));
  }
  return uLift * (.34*exp(-d/(uPage.x*.028)) + .20*exp(-d/(uPage.x*.13)));
}`;

const PLACE = `
uniform vec2 uScreen, uCenter; uniform float uDirection, uZoom;
vec4 place(vec3 p) {
  vec2 c = ((uCenter + vec2(p.x*uDirection, p.y)) / uScreen)*2. - 1.;
  float z = p.z/uZoom; float w = 1. - z/2600.;
  return vec4(c.x, -c.y, -z/4000.*w, w);
}`;

const BELOW_VERTEX = `
attribute vec2 a; varying vec2 q; uniform vec2 uArea; ${PLACE}
void main() { q = (a - .5)*uArea; gl_Position = place(vec3(q, 0.)); }`;

const BELOW_FRAGMENT = `
varying vec2 q; uniform sampler2D uLeft, uRight; uniform vec2 uLeftSize, uRightSize; uniform float uHasLeft, uHasRight, uDirection;
${FOLD} ${SHADE} ${SHARP}
void main() {
  float x = q.x*uDirection; float shadow = shadowAt(q);
  bool isBeside = abs(q.y) < uPage.y*.5 && abs(x) < uPage.x;
  float t = x/uPage.x; float y = q.y/uPage.y + .5;
  if (isBeside && x < 0. && uHasLeft > .5)
    gl_FragColor = vec4(atSpine(sharp(uLeft, uLeftSize, vec2(t + 1., y)), -t)*(1. - shadow), 1.);
  else if (isBeside && x >= 0. && uHasRight > .5)
    gl_FragColor = vec4(atSpine(sharp(uRight, uRightSize, vec2(t, y)), t)*(1. - shadow), 1.);
  else gl_FragColor = vec4(0., 0., 0., shadow*.8);
}`;

const PAGE_VERTEX = `
attribute vec2 a; varying vec2 uv, flatPoint; varying float beyond; ${PLACE} ${FOLD}
void main() {
  vec2 p = vec2(a.x*uPage.x, (a.y - .5)*uPage.y); float z = 0.;
  flatPoint = p; uv = a; beyond = dot(p - vec2(uFold, 0.), uNormal);
  if (beyond > 0.) {
    float angle = beyond/uRadius; float along;
    if (angle < 3.14159) { along = uRadius*sin(angle); z = uRadius*(1. - cos(angle)); }
    else { along = 3.14159*uRadius - beyond; z = 2.*uRadius; }
    p += uNormal*(along - beyond);
  }
  gl_Position = place(vec3(p, z));
}`;

const PAGE_FRAGMENT = `
varying vec2 uv, flatPoint; varying float beyond; uniform sampler2D uFront, uBack; uniform vec2 uFrontSize, uBackSize; uniform float uDirection;
${FOLD} ${SHADE} ${SHARP}
void main() {
  float angle = max(beyond, 0.)/uRadius; float u = uDirection > 0. ? uv.x : 1. - uv.x;
  vec3 c; float light;
  if (angle < 1.5708) {
    float s = sin(angle); c = atSpine(sharp(uFront, uFrontSize, vec2(u, uv.y)), uv.x); light = 1. - .36*s*s;
    light *= 1. - shadowAt(flatPoint)*.9*(1. - smoothstep(0., 1.35, angle));
  } else {
    float t = clamp((angle - 1.5708)/1.5708, 0., 1.);
    // A little of the front shines through the paper, until it lies flat.
    vec3 front = texture2D(uFront, vec2(u, uv.y)).rgb;
    c = atSpine(mix(sharp(uBack, uBackSize, vec2(1. - u, uv.y)), front, .035*uLift), uv.x);
    light = mix(.64, 1., smoothstep(0., 1., t)) + .05*exp(-pow((t - .62)/.17, 2.));
    light *= 1. - .05*uLift*exp(-max(angle - 3.14159, 0.)*.9);
  }
  gl_FragColor = vec4(min(c*light, 1.), 1.);
}`;

/** Draws a page that bends while it turns. It only works while `draw` is called. */
export class PdfPageCurl {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private readonly onLost: () => void;
  private readonly below: Program;
  private readonly page: Program;
  private readonly grid: WebGLBuffer | null;
  private readonly corners: WebGLBuffer | null;
  private readonly gridSize: number;
  private readonly blank: WebGLTexture;
  private readonly pictures = new Map<number, BookSize & { texture: WebGLTexture }>();

  /** Returns null when this PC cannot draw it. `onLost` is called if it stops working later. */
  static create(canvas: HTMLCanvasElement, onLost: () => void): PdfPageCurl | null {
    try {
      const gl = canvas.getContext("webgl", {
        // Above this, the edges are smooth enough and the memory is better spent elsewhere.
        antialias: window.devicePixelRatio < 1.5,
        alpha: true,
        premultipliedAlpha: true,
        powerPreference: "low-power",
      });
      return gl && !gl.isContextLost() ? new PdfPageCurl(canvas, gl, onLost) : null;
    } catch {
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext, onLost: () => void) {
    this.canvas = canvas;
    this.gl = gl;
    this.onLost = onLost;
    this.below = this.compile(BELOW_VERTEX, BELOW_FRAGMENT);
    this.page = this.compile(PAGE_VERTEX, PAGE_FRAGMENT);

    const points: number[] = [];
    const triangles: number[] = [];
    const row = GRID_COLUMNS + 1;
    for (let j = 0; j <= GRID_ROWS; j += 1) {
      for (let i = 0; i <= GRID_COLUMNS; i += 1) points.push(i / GRID_COLUMNS, j / GRID_ROWS);
    }
    for (let j = 0; j < GRID_ROWS; j += 1) {
      for (let i = 0; i < GRID_COLUMNS; i += 1) {
        const k = j * row + i;
        triangles.push(k, k + 1, k + row, k + 1, k + row + 1, k + row);
      }
    }
    const end = GRID_ROWS * row;
    const corners = [0, GRID_COLUMNS, end, GRID_COLUMNS, end + GRID_COLUMNS, end];
    this.gridSize = triangles.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.grid = this.indexBuffer(triangles);
    this.corners = this.indexBuffer(corners);

    this.blank = this.newTexture();
    const white = new Uint8Array([255, 255, 255]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, white);
    canvas.addEventListener("webglcontextlost", this.onLost);
  }

  setPicture(pageIndex: number, source: HTMLCanvasElement | ImageBitmap | ImageData): void {
    const { gl } = this;
    this.forget(pageIndex);
    const texture = this.newTexture();
    // Without RGBA, the browser would convert every pixel first.
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.pictures.set(pageIndex, { texture, width: source.width, height: source.height });
  }

  forget(pageIndex: number): void {
    const picture = this.pictures.get(pageIndex);
    if (!picture) return;
    this.gl.deleteTexture(picture.texture);
    this.pictures.delete(pageIndex);
  }

  draw(scene: CurlScene): void {
    const { gl, canvas } = this;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(scene.screen.width * ratio);
    const height = Math.round(scene.screen.height * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.disable(gl.DEPTH_TEST);
    this.use(this.below, scene);
    const below = this.below.uniforms;
    gl.uniform2f(below.uArea ?? null, scene.paper.width * 2.8, scene.paper.height * 1.3);
    gl.uniform1f(below.uHasLeft ?? null, scene.below.left === null ? 0 : 1);
    gl.uniform1f(below.uHasRight ?? null, scene.below.right === null ? 0 : 1);
    this.bind(0, below, "uLeft", scene.below.left);
    this.bind(1, below, "uRight", scene.below.right);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.corners);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);

    gl.enable(gl.DEPTH_TEST);
    this.use(this.page, scene);
    this.bind(0, this.page.uniforms, "uFront", scene.front);
    this.bind(1, this.page.uniforms, "uBack", scene.back);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.grid);
    gl.drawElements(gl.TRIANGLES, this.gridSize, gl.UNSIGNED_SHORT, 0);
  }

  /** Gives the memory back right away, instead of whenever the canvas is collected. */
  dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.pictures.clear();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }

  private use({ program, uniforms }: Program, scene: CurlScene): void {
    const { gl } = this;
    const { screen, center, paper, fold } = scene;
    gl.useProgram(program);
    gl.uniform2f(uniforms.uScreen ?? null, screen.width, screen.height);
    gl.uniform2f(uniforms.uCenter ?? null, center.x, center.y);
    gl.uniform1f(uniforms.uDirection ?? null, scene.direction);
    gl.uniform1f(uniforms.uZoom ?? null, scene.zoom);
    gl.uniform2f(uniforms.uPage ?? null, paper.width, paper.height);
    gl.uniform2f(uniforms.uNormal ?? null, fold.normal.x, fold.normal.y);
    gl.uniform1f(uniforms.uFold ?? null, fold.position);
    gl.uniform1f(uniforms.uRadius ?? null, fold.radius);
    gl.uniform1f(uniforms.uLift ?? null, fold.lift);
  }

  private bind(unit: number, uniforms: Program["uniforms"], name: string, page: number | null): void {
    const { gl } = this;
    const picture = page === null ? undefined : this.pictures.get(page);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, picture?.texture ?? this.blank);
    gl.uniform1i(uniforms[name] ?? null, unit);
    gl.uniform2f(uniforms[`${name}Size`] ?? null, picture?.width ?? 1, picture?.height ?? 1);
  }

  private newTexture(): WebGLTexture {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return texture;
  }

  private indexBuffer(indices: number[]): WebGLBuffer | null {
    const { gl } = this;
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
    return buffer;
  }

  private compile(vertex: string, fragment: string): Program {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("The page curl could not be prepared");
      gl.shaderSource(shader, `precision highp float;\n${source}`);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, "a");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error("The page curl could not be prepared");
    }
    const uniforms: Program["uniforms"] = {};
    const count = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS));
    for (let i = 0; i < count; i += 1) {
      const name = gl.getActiveUniform(program, i)?.name;
      if (name) uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }
}
