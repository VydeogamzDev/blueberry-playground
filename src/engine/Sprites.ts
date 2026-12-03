import * as THREE from 'three';
import { sendFirst } from './Uploads';

/** Side of an atlas page in texels. */
const PAGE = 2048;

/** A rectangle of an atlas page holding one sprite image. */
export interface Region {
  page: Page;
  x: number;
  y: number;
  w: number;
  h: number;
}

const VERT = /* glsl */ `
attribute vec4 iXform;   // x, y, z, angle
attribute vec2 iSize;    // world width (negative when mirrored), height
attribute vec4 iRect;    // atlas rectangle in texels: x, y, w, h
attribute vec4 iTint;    // r, g, b, flash
attribute vec4 iFx;      // charred, outline, outline color packed as 0xRRGGBB, glow (heat)
varying vec2 vUv;
varying vec4 vRect;
varying vec4 vTint;
varying vec3 vFx;
varying vec3 vOutline;
void main() {
  vec2 p = position.xy * iSize;
  float c = cos(iXform.w);
  float s = sin(iXform.w);
  vec2 w = vec2(c * p.x - s * p.y, s * p.x + c * p.y) + iXform.xy;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, iXform.z, 1.0);
  vUv = uv;
  vRect = iRect;
  vTint = iTint;
  vFx = vec3(iFx.xy, iFx.w);
  float o = iFx.z;
  vOutline = vec3(floor(o / 65536.0), mod(floor(o / 256.0), 256.0), mod(o, 256.0)) / 255.0;
}`;

const FRAG = /* glsl */ `
precision highp float;
uniform sampler2D map;
uniform float page;
varying vec2 vUv;
varying vec4 vRect;
varying vec4 vTint;
varying vec3 vFx;
varying vec3 vOutline;
// one texel of the sprite, clamped to its own rectangle (row 0 is the image's top)
vec4 at(vec2 t) {
  t = clamp(t, vec2(0.5), vRect.zw - 0.5);
  return texture2D(map, (vRect.xy + t) / page);
}
void main() {
  vec2 t = floor(vec2(vUv.x, 1.0 - vUv.y) * vRect.zw) + 0.5;
  vec4 c = at(t);
  if (c.a < 0.5) {
    if (vFx.y > 0.5) {
      float a = at(t + vec2(1.0, 0.0)).a + at(t - vec2(1.0, 0.0)).a + at(t + vec2(0.0, 1.0)).a + at(t - vec2(0.0, 1.0)).a;
      if (a > 0.5) { gl_FragColor = vec4(vOutline, 1.0); return; }
    }
    discard;
  }
  vec3 col = c.rgb * vTint.rgb;
  col = mix(col, col * vec3(0.16, 0.13, 0.11), vFx.x);
  // red hot to white hot (see Part.temp): the glow adds over the colour, brightest pixels most
  if (vFx.z > 0.0) {
    float g = vFx.z;
    vec3 hot = mix(vec3(0.75, 0.08, 0.0), vec3(1.0, 0.55, 0.12), smoothstep(0.25, 0.65, g));
    hot = mix(hot, vec3(1.0, 0.95, 0.8), smoothstep(0.7, 1.0, g));
    col = mix(col, hot, min(1.0, g * 1.4) * (0.55 + 0.45 * dot(c.rgb, vec3(0.33))));
  }
  col = mix(col, vec3(1.0, 0.97, 0.9), vTint.a);
  gl_FragColor = vec4(col, 1.0);
}`;

const ATTRS = [['iXform', 4], ['iSize', 2], ['iRect', 4], ['iTint', 4], ['iFx', 4]] as const;
type AttrName = (typeof ATTRS)[number][0];

/** All the sprites on one atlas page, drawn with one instanced draw call. */
class Batch {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private cap = 0;
  count = 0;
  readonly owners: Sprite[] = [];
  data = {} as Record<AttrName, Float32Array>;
  private attrs = {} as Record<AttrName, THREE.InstancedBufferAttribute>;

  constructor(tex: THREE.Texture, scene: THREE.Scene) {
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.geo.setAttribute('uv', quad.getAttribute('uv'));
    this.grow(256);
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { map: { value: tex }, page: { value: PAGE } },
      // mirrored sprites have their triangles wound the other way
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  private grow(cap: number): void {
    this.geo.dispose();
    for (const [name, size] of ATTRS) {
      const a = new Float32Array(cap * size);
      if (this.data[name]) a.set(this.data[name]);
      this.data[name] = a;
      const attr = new THREE.InstancedBufferAttribute(a, size);
      attr.setUsage(THREE.DynamicDrawUsage);
      this.attrs[name] = attr;
      this.geo.setAttribute(name, attr);
    }
    this.cap = cap;
  }

  add(s: Sprite): number {
    if (this.count === this.cap) this.grow(this.cap * 2);
    this.owners[this.count] = s;
    return this.count++;
  }

  /** Removes slot i, moving the last sprite into it. */
  remove(i: number): void {
    const last = --this.count;
    if (i !== last) {
      const moved = this.owners[last];
      for (const [name, size] of ATTRS) this.data[name].copyWithin(i * size, last * size, last * size + size);
      this.owners[i] = moved;
      moved.index = i;
    }
    this.owners.length = this.count;
  }

  flush(): void {
    this.geo.instanceCount = this.count;
    for (const [name] of ATTRS) sendFirst(this.attrs[name], this.count);
  }
}

/**
 * What every page's texture is made from: clear. Images go straight to the GPU after
 * (see Sprites.flush()), so nothing is ever written here and the pages share it: each
 * had its own, 16 MB of zeros kept for as long as the page.
 */
let blank: Uint8Array | null = null;

/** A row of a page (see Page): rectangles side by side, as tall as it at most. */
interface Shelf {
  y: number;
  h: number;
  /** The stretches of it not in use: where each starts and ends, in order. */
  free: number[];
  /** How many rectangles are in it. */
  live: number;
}

/** How much shorter than a shelf in use a rectangle may be to go in it (the rest of its height is wasted). */
const SHELF_FIT = 0.7;

/**
 * One page of the sprite atlas: a texture packed in shelves, plus its batch. What a
 * sprite gives back is used again by whatever fits: a shelf's free stretches join up,
 * an empty shelf takes anything as short, empty shelves one over the other join, and
 * the top ones are given back. Before, a rectangle given back was only used again by
 * one of exactly its size (or once its whole page was empty), so on a page with
 * anything else on it, dragging something from small to big left one of every size on
 * the way behind it, and pieces of things broken, all of odd sizes, filled page after
 * page for good: 32 MB each, half of it on the GPU.
 */
class Page {
  readonly tex: THREE.DataTexture;
  readonly batch: Batch;
  /** Bottom to top, one on the other, up to `top`. */
  private shelves: Shelf[] = [];
  private top = 0;
  live = 0;

  constructor(scene: THREE.Scene) {
    this.tex = new THREE.DataTexture((blank ??= new Uint8Array(PAGE * PAGE * 4)), PAGE, PAGE);
    this.tex.magFilter = THREE.NearestFilter;
    this.tex.minFilter = THREE.NearestFilter;
    this.tex.generateMipmaps = false;
    this.tex.colorSpace = THREE.NoColorSpace;
    this.tex.needsUpdate = true;
    this.batch = new Batch(this.tex, scene);
  }

  /** A free w x h rectangle of it, if there's one: `tight`, not in a shelf much taller than it (see SHELF_FIT). */
  alloc(w: number, h: number, tight = true): Region | null {
    if (w > PAGE || h > PAGE) return null;
    // the shortest shelf it fits in
    let best: Shelf | null = null;
    for (const s of this.shelves) {
      if (s.h < h || (best && s.h >= best.h)) continue;
      if (s.live > 0 && tight && h < s.h * SHELF_FIT) continue;
      let room = false;
      for (let i = 0; i < s.free.length && !room; i += 2) room = s.free[i + 1] - s.free[i] >= w;
      if (room) best = s;
    }
    if (best && best.live === 0 && best.h > h) {
      // (an empty one, taller: only as much of it as is needed, the rest left an empty shelf over it)
      this.shelves.splice(this.shelves.indexOf(best) + 1, 0, { y: best.y + h, h: best.h - h, free: [0, PAGE], live: 0 });
      best.h = h;
    }
    if (!best) {
      if (this.top + h > PAGE) return null;
      best = { y: this.top, h, free: [0, PAGE], live: 0 };
      this.shelves.push(best);
      this.top += h;
    }
    const f = best.free;
    let i = 0;
    while (f[i + 1] - f[i] < w) i += 2;
    const x = f[i];
    if (x + w === f[i + 1]) f.splice(i, 2);
    else f[i] = x + w;
    best.live++;
    this.live++;
    return { page: this, x, y: best.y, w, h };
  }

  release(r: Region): void {
    const at = this.shelves.findIndex((s) => s.y === r.y);
    const s = this.shelves[at];
    if (!s) return;
    this.live--;
    s.live--;
    if (s.live > 0) {
      // its stretch free again, joined to free ones either side of it
      const f = s.free;
      let i = 0;
      while (i < f.length && f[i] < r.x) i += 2;
      f.splice(i, 0, r.x, r.x + r.w);
      if (i + 2 < f.length && f[i + 1] === f[i + 2]) f.splice(i + 1, 2);
      if (i > 0 && f[i - 1] === f[i]) f.splice(i - 1, 2);
      return;
    }
    // the shelf's empty: one with the empty ones under and over it, and given back if it's the top one
    s.free = [0, PAGE];
    let lo = at;
    while (lo > 0 && this.shelves[lo - 1].live === 0) lo--;
    let hi = at;
    while (hi + 1 < this.shelves.length && this.shelves[hi + 1].live === 0) hi++;
    const first = this.shelves[lo];
    for (let k = lo + 1; k <= hi; k++) first.h += this.shelves[k].h;
    this.shelves.splice(lo + 1, hi - lo);
    if (lo === this.shelves.length - 1) {
      this.shelves.pop();
      this.top = first.y;
    }
  }
}

/**
 * Draws every physics part's sprite from a few shared atlas textures with one
 * instanced draw call per page, instead of a mesh, material and texture each:
 * a hundred people are 1,600 parts.
 */
export class Sprites {
  private pages: Page[] = [];

  /** How many atlas pages there are (each a mesh in the scene, kept once made: see alloc()). */
  get pageCount(): number {
    return this.pages.length;
  }
  private uploads = new Map<Region, Uint8Array>();

  constructor(private readonly gl: THREE.WebGLRenderer, private readonly scene: THREE.Scene) {}

  /** A free rectangle of w x h texels. */
  alloc(w: number, h: number): Region {
    // (anywhere it fits well; failing that anywhere it fits, before another page is made)
    for (const tight of [true, false]) {
      for (const p of this.pages) {
        const r = p.alloc(w, h, tight);
        if (r) return r;
      }
    }
    const page = new Page(this.scene);
    this.pages.push(page);
    const r = page.alloc(w, h);
    if (!r) throw new Error(`sprite too big for the atlas: ${w}x${h}`);
    return r;
  }

  release(r: Region): void {
    this.uploads.delete(r);
    r.page.release(r);
  }

  /** Copies an image (RGBA bytes, r.w x r.h, top row first) into its rectangle before the next draw. */
  upload(r: Region, rgba: Uint8Array): void {
    this.uploads.set(r, rgba);
  }

  /** Sends pending images and this frame's sprite data to the GPU. */
  flush(): void {
    // straight into each page's texture, bound once for all of its (three's copyTextureToTexture()
    // binds it, and sets how the bytes are read and back, a dozen calls for each: a crush paints hundreds)
    const gl = this.gl.getContext() as WebGL2RenderingContext;
    const state = this.gl.state;
    let bound: Page | null = null;
    let tex: WebGLTexture | undefined;
    for (const [r, rgba] of this.uploads) {
      if (r.page !== bound) {
        bound = r.page;
        // (made on the GPU if it isn't yet: that leaves it unbound, so it's bound here)
        this.gl.initTexture(bound.tex);
        tex = (this.gl.properties.get(bound.tex) as { __webglTexture?: WebGLTexture }).__webglTexture;
        if (!tex) continue;
        state.bindTexture(gl.TEXTURE_2D, tex);
        state.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, bound.tex.flipY);
        state.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, bound.tex.premultiplyAlpha);
        state.pixelStorei(gl.UNPACK_ALIGNMENT, bound.tex.unpackAlignment);
        state.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        state.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        state.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      }
      if (tex) gl.texSubImage2D(gl.TEXTURE_2D, 0, r.x, r.y, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    }
    if (bound) state.unbindTexture();
    this.uploads.clear();
    for (const p of this.pages) p.batch.flush();
  }
}

/** One part's sprite: where it is, how it's tinted, and which atlas rectangle it shows. */
export class Sprite {
  index = -1;
  private batch: Batch | null = null;
  private region: Region;
  x = 0;
  y = 0;
  z = 0;
  a = 0;
  /** World size; w is negative when mirrored. */
  w = 1;
  h = 1;
  r = 1;
  g = 1;
  b = 1;
  flash = 0;
  charred = 0;
  /** 0..1: red hot to white hot (see Part.temp). */
  glow = 0;
  outline = false;
  outlineColor = 0xf2d16b;

  constructor(region: Region) {
    this.region = region;
    this.attach();
  }

  private attach(): void {
    this.batch = this.region.page.batch;
    this.index = this.batch.add(this);
  }

  /** Shows another atlas rectangle (the sprite got its own copy to paint on). */
  setRegion(region: Region): void {
    if (region.page !== this.region.page) {
      this.batch?.remove(this.index);
      this.region = region;
      this.attach();
    } else this.region = region;
  }

  /** Writes the sprite's current state into its batch. */
  write(): void {
    const b = this.batch;
    if (!b) return;
    const i = this.index;
    const d = b.data;
    const r = this.region;
    let o = i * 4;
    d.iXform[o] = this.x;
    d.iXform[o + 1] = this.y;
    d.iXform[o + 2] = this.z;
    d.iXform[o + 3] = this.a;
    d.iRect[o] = r.x;
    d.iRect[o + 1] = r.y;
    d.iRect[o + 2] = r.w;
    d.iRect[o + 3] = r.h;
    d.iTint[o] = this.r;
    d.iTint[o + 1] = this.g;
    d.iTint[o + 2] = this.b;
    d.iTint[o + 3] = this.flash;
    d.iFx[o] = this.charred;
    d.iFx[o + 1] = this.outline ? 1 : 0;
    d.iFx[o + 2] = this.outlineColor;
    d.iFx[o + 3] = this.glow;
    o = i * 2;
    d.iSize[o] = this.w;
    d.iSize[o + 1] = this.h;
  }

  dispose(): void {
    this.batch?.remove(this.index);
    this.batch = null;
    this.index = -1;
  }
}
