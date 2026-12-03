import { PX } from '../engine/constants';
import { PixelArt, type Color } from '../art/PixelArt';
import { getItem } from '../catalog/items';
import { debrisConfig, debrisMat, type Debris } from '../entities/Debris';
import type { Entity } from '../world/Entity';
import type { EntityState } from '../world/types';
import { GLASS } from '../world/Materials';
import type { V2 } from '../engine/math';
import type { Game } from '../world/Game';
import type { Part } from '../world/Part';

/** The fewest pixels a broken piece is: fewer fly off as bits. */
const PIECE_MIN = 5;
/** The most pieces one break makes. */
const MOST = 24;
/** The fastest (m/s) a piece keeps of how the part was going (a nuke flings tanks at 45). */
const KEEP_MAX = 50;
/** The biggest piece's side (px): bigger ones are split again. */
const SIDE_MAX = 180;
/**
 * Something that bends before it breaks tears into pieces bigger the bigger it is: by
 * (1 - brittle)² of its pixels over this, times more (see fracture()). A car's body
 * torn apart is half a dozen great torn sheets, a dozen under five C4s: at a steel
 * box's size for all of it, it was fifty scraps, strewn like confetti. Glass and stone
 * break as finely however big.
 */
const TEAR = 600;
/** Of a part's picture, the most blasts bite away (see bite()): past that they only scorch it (till it's torn apart whole). */
const BITE_MOST = 0.3;
/** Pixels a bite's piece is, about: a bigger bite is torn into more of them (at most 4). */
const BITE_PIECE = 70;

/** The longest side (px) of something bent in one piece (see crumple()): a piece is saved by its pixels, 192 a side at most (see entities/Debris). */
const BEND_SIDE = 150;
/** Of a part's picture, the most knocks dent away (see dent()): past that they only mark it. */
const DENT_MOST = 0.14;

/**
 * How a material's pieces are shaped (see fracture()). Every material used to break the
 * same way, into the straight-sided cells nearest each of a few points: a steel box into
 * three triangles, a plank cut square across, a brick into neat wedges.
 */
interface Grain {
  /** Times longer than wide its pieces are, along the grain (wood splits along it). */
  long: number;
  /** How far (px) fibres side by side break apart from each other: a splintered end. */
  jag: number;
  /** How far (px) a break wanders from straight: a torn or crumbled edge. */
  rough: number;
  /** How far (px) it goes before it turns. */
  wave: number;
  /** How much the pieces differ in size (0: all alike). */
  mix: number;
  /** Of the pixels along a break, the share that crumble away (stone's rubble and dust). */
  crumble: number;
}

function grainOf(mat: string): Grain {
  switch (mat) {
    case 'wood':
      return { long: 5, jag: 5, rough: 0.5, wave: 3, mix: 0.4, crumble: 0 };
    case 'stone':
    case 'concrete':
      return { long: 1, jag: 0, rough: 2.4, wave: 5, mix: 0.45, crumble: 0.3 };
    case 'glass':
      // (straight-edged shards)
      return { long: 1, jag: 0, rough: 0, wave: 4, mix: 0.5, crumble: 0 };
    case 'metal':
    case 'sheetMetal':
    case 'robot':
      return { long: 1, jag: 0, rough: 3.2, wave: 7, mix: 0.4, crumble: 0 };
    case 'rubber':
      return { long: 1, jag: 0, rough: 2, wave: 6, mix: 0.3, crumble: 0 };
    default:
      return { long: 1, jag: 0, rough: 1.4, wave: 4, mix: 0.6, crumble: 0.1 };
  }
}

/** Does this bend before it breaks (steel, sheet metal: see crumple())? */
export function bends(mat: string): boolean {
  return mat === 'metal' || mat === 'sheetMetal';
}

/** Something that wanders smoothly between -1 and 1 over a w × h picture, `wave` px from one turn to the next. */
function wander(w: number, h: number, wave: number): (x: number, y: number) => number {
  const cw = Math.ceil(w / wave) + 2;
  const ch = Math.ceil(h / wave) + 2;
  const v = new Float32Array(cw * ch);
  for (let i = 0; i < v.length; i++) v[i] = Math.random() * 2 - 1;
  return (x, y) => {
    const fx = Math.max(0, x) / wave;
    const fy = Math.max(0, y) / wave;
    const ix = Math.min(cw - 2, Math.floor(fx));
    const iy = Math.min(ch - 2, Math.floor(fy));
    const tx = Math.min(1, fx - ix);
    const ty = Math.min(1, fy - iy);
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const i = iy * cw + ix;
    const a = v[i] + (v[i + 1] - v[i]) * sx;
    const c = v[i + cw] + (v[i + cw + 1] - v[i + cw]) * sx;
    return a + (c - a) * sy;
  };
}

/**
 * Where each of a part's pixels (`px`: x, y pairs) lies as its material breaks (into `wx`,
 * `wy`, by pixel): pieces are the pixels nearest each of a few points there (see
 * fracture()), so with the grain's length shortened they come out long splinters, with
 * each fibre shifted along it their ends are jagged, and with the whole of it wandering
 * their edges are torn or crumbled, not ruled.
 */
function warp(px: number[], w: number, h: number, g: Grain, wx: Float32Array, wy: Float32Array): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < px.length; i += 2) {
    x0 = Math.min(x0, px[i]);
    x1 = Math.max(x1, px[i]);
    y0 = Math.min(y0, px[i + 1]);
    y1 = Math.max(y1, px[i + 1]);
  }
  // (the grain runs the long way of it)
  const alongX = x1 - x0 >= y1 - y0;
  const n1 = g.rough > 0 ? wander(w, h, g.wave) : null;
  const n2 = g.rough > 0 ? wander(w, h, g.wave) : null;
  // (and a finer wander on top, for what tears or crumbles)
  const fine = g.rough > 1 ? Math.max(1.5, g.wave / 3) : 0;
  const f1 = fine ? wander(w, h, fine) : null;
  const f2 = fine ? wander(w, h, fine) : null;
  // fibres, each a pixel or two across, broken off further along than the next
  const jag = new Float32Array(alongX ? h : w);
  if (g.jag > 0) {
    let v = 0;
    for (let i = 0; i < jag.length; i++) {
      if (i === 0 || Math.random() < 0.65) v = (Math.random() * 2 - 1) * g.jag;
      jag[i] = v;
    }
  }
  for (let i = 0; i < px.length; i += 2) {
    const x = px[i];
    const y = px[i + 1];
    let u = x + 0.5;
    let v = y + 0.5;
    if (n1 && n2) {
      u += n1(x, y) * g.rough;
      v += n2(x, y) * g.rough;
    }
    if (f1 && f2) {
      u += f1(x, y) * g.rough * 0.35;
      v += f2(x, y) * g.rough * 0.35;
    }
    if (alongX) u = (u + jag[y]) / g.long;
    else v = (v + jag[x]) / g.long;
    wx[y * w + x] = u;
    wy[y * w + x] = v;
  }
}

/** How a part breaks (see fracture()). */
export interface Break {
  /** Where it was struck (world): a brittle thing breaks finest there. */
  at?: V2;
  /** The way the blow went (a unit vector): pieces are flung along it. */
  dir?: V2;
  /** How hard, 0..1 and more: more pieces, and flung faster. */
  force?: number;
  /**
   * Its components: for each art pixel, which one it's in (0: none). It comes apart at
   * their seams first (a tank's turret, a car's doors), then each as it would anyway.
   */
  parts?: Uint8Array;
  /** Components that come off in one piece (a tank's turret). */
  whole?: ReadonlySet<number>;
  /** Pixels that are glass (a car's windows, tempered): they burst into glittering bits, not pieces. */
  glass?: (c: Color) => boolean;
  /** The break these pieces share with others (a vehicle's wheels and body: see Debris.from), if not a new one. */
  from?: number;
}

/** A piece's pixels (x, y pairs), and what it's made of. */
interface Bit {
  px: number[];
  mat: string;
}

/** A shade of `c`, k times as bright (k < 1 darker), each channel kept in range. */
function shade(c: Color, k: number): Color {
  const r = Math.min(255, Math.round(((c >> 16) & 255) * k));
  const g = Math.min(255, Math.round(((c >> 8) & 255) * k));
  const b = Math.min(255, Math.round((c & 255) * k));
  return (r << 16) | (g << 8) | b;
}

/** How a torn edge looks in a material: bright bare steel, pale splintered wood, crumbled stone. */
function edgeOf(c: Color, mat: string): Color {
  switch (mat) {
    case 'metal':
    case 'sheetMetal':
    case 'robot':
      return shade(c, 1.35) | 0x202020;
    case 'wood':
      return 0xc9a171;
    case 'glass':
      return shade(c, 1.2);
    case 'stone':
    case 'concrete':
      return shade(c, 0.8);
    default:
      return shade(c, 1.15);
  }
}

let breaks = 0;

/**
 * A thing as it stood, to be made again (see Structure.keep()): its parts where they
 * were, with what's to be mended (burns, paint, heat) and its motion left out (Repair
 * mends it whole anyway).
 */
function pristine(e: Entity): EntityState {
  const { uid: _uid, ...s } = e.serialize();
  return {
    ...s,
    parts: s.parts.map(({ x, y, a, frozen, hp, weightless }) => ({ x, y, a, vx: 0, vy: 0, av: 0, frozen, hp, ...(weightless ? { weightless } : {}) })),
  };
}

/**
 * How things not alive break (see fracture(), bulletMark()): the game's, so
 * entities reach it without importing the pieces it makes (which are entities).
 */
export class Structure {
  private game: Game;

  constructor(game: Game) {
    this.game = game;
  }

  /** Breaks a part into pieces (see fracture()); the part is the caller's to take away. */
  fracture(p: Part, b: Break = {}): Debris[] {
    return fracture(this.game, p, b);
  }

  /**
   * What broke into these pieces, kept by the biggest of them (see Debris.orig): Repair
   * on any piece of it gathers them up and makes it again (see Debris.repair()). A
   * piece broken again hands on what it kept.
   */
  keep(e: Entity, pieces: (Debris | null)[]): void {
    const snap = 'orig' in e ? (e as Debris).orig : pristine(e);
    if (!snap) return;
    let best: Debris | null = null;
    for (const d of pieces) if (d && !d.destroyed && (!best || d.main.mass > best.main.mass)) best = d;
    if (best) best.orig = snap;
  }

  /** A new break's number, for pieces of one thing broken a part at a time (see Break.from). */
  newBreak(): number {
    return ++breaks;
  }

  /**
   * A part come off whole, as a piece of its own (a wheel, a gun barrel): going on
   * as it went, `push` more along the blow. The part is the caller's to take away.
   */
  whole(p: Part, b: Break = {}): Debris | null {
    if (p.destroyed) return null;
    const px: number[] = [];
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) if (p.solidAt(x, y)) px.push(x, y);
    if (px.length < PIECE_MIN * 2) {
      bits(this.game, p, px, b);
      return null;
    }
    return piecesOf(this.game, p, [{ px, mat: debrisMat(p.mat) }], b, Math.min(0.5, b.force ?? 0.3), b.from ?? 0)[0] ?? null;
  }

  /**
   * A part bent out of shape by a blow, in one piece (see crumple()): null if it can't be
   * (too big, too little of it). The part is the caller's to take away.
   */
  crumple(p: Part, b: Break = {}): Debris | null {
    return crumple(this.game, p, b);
  }

  /** Is this part of something that bends before it breaks (steel, sheet metal)? */
  bends(p: Part): boolean {
    return bends(debrisMat(p.mat));
  }

  /** A knock's dent in a part, `depth` px in where it struck (see dent()). */
  dent(p: Part, at: V2, dir: V2 | undefined, depth: number): void {
    dent(p, at, dir, depth);
  }

  /** A part run away molten: glowing drips, falling (the part is the caller's to take away). */
  melt(p: Part): void {
    const g = this.game;
    const n = Math.min(50, Math.max(4, Math.round(p.lost() < 1 ? (p.w * p.h) / 12 : 4)));
    const hot = p.temp > 1300 ? 0xfff0b0 : p.temp > 900 ? 0xffa030 : 0xd04010;
    for (let i = 0; i < n; i++) {
      const ix = Math.floor(Math.random() * p.w);
      const iy = Math.floor(Math.random() * p.h);
      if (!p.solidAt(ix, iy)) continue;
      const at = p.pixelToWorld(ix, iy);
      g.particles.debris(at.x, at.y, (Math.random() - 0.5) * 0.6, -0.3 - Math.random() * 0.5, 1, p.mat.flammability > 0 ? p.colorAt(ix, iy) : hot, 1 + Math.random() * 1.5);
    }
    if (p.temp > 400) g.particles.smoke(p.x, p.y, 2, 0.4, false);
  }

  /**
   * A part burnt away (see Prop.damage()): it crumbles where it lies into ash and
   * glowing embers, with a last puff of smoke (the part is the caller's to take away).
   * Before, fire broke a burning scrap into smaller burning scraps, and those into
   * smaller ones, till a car's tyres were a swarm of crumbs.
   */
  ash(p: Part): void {
    const g = this.game;
    const n = Math.min(40, Math.max(3, Math.round(p.solidPx() / 10)));
    for (let i = 0; i < n * 3 && i < 120; i++) {
      const ix = Math.floor(Math.random() * p.w);
      const iy = Math.floor(Math.random() * p.h);
      if (!p.solidAt(ix, iy)) continue;
      const at = p.pixelToWorld(ix, iy);
      const r = Math.random();
      // (grey ash and black char, slow: it falls in, not apart; a few still glowing)
      g.particles.debris(at.x, at.y, (Math.random() - 0.5) * 0.4, 0.2, 1, r < 0.15 ? 0xff8030 : r < 0.6 ? 0x5a5550 : 0x1c1a19, 0.4 + Math.random() * 0.4);
    }
    g.particles.smoke(p.x, p.y, Math.min(4, 1 + Math.round(p.solidPx() / 150)), 0.3, true);
  }

  /** A round's hole or dent (see bulletMark()). */
  mark(p: Part, at: V2, normal: V2, dir: V2, exit: V2 | null, heavy: boolean): void {
    bulletMark(p, at, normal, dir, exit, heavy);
  }

  /** A blast's bite out of the side of `p` facing it, `r` px round where it struck (see bite()): the pieces torn off. */
  bite(p: Part, at: V2, dir: V2, r: number, b: Break = {}): Debris[] {
    return bite(this.game, p, at, dir, r, b);
  }

  /** The glass of `p` within `r` px of where a blast struck bursts into glittering bits (see shatter()): how many pixels. */
  shatter(p: Part, at: V2, r: number, glass: (c: Color) => boolean, dir?: V2): number {
    return shatter(this.game, p, at, r, glass, dir);
  }
}

/**
 * A blast's bite out of a part (a vehicle's body), on the side facing it: what's
 * within `r` px of where it struck torn off in a few pieces (see entities/Debris),
 * flung on along the blast, the torn edge left bright, and round it the paint
 * scorched. Past BITE_MOST of it bitten away, a blast only scorches it. The pieces
 * don't knock against what they were torn from (they'd start inside its shapes).
 */
export function bite(game: Game, p: Part, at: V2, dir: V2, r: number, b: Break = {}): Debris[] {
  if (p.destroyed || !(r > 0)) return [];
  const c = p.worldToPixelF(at.x, at.y);
  const w = p.w;
  const h = p.h;
  const edge = r + 2.5;
  const x0 = Math.max(0, Math.floor(c.x - edge));
  const x1 = Math.min(w - 1, Math.ceil(c.x + edge));
  const y0 = Math.max(0, Math.floor(c.y - edge));
  const y1 = Math.min(h - 1, Math.ceil(c.y + edge));
  const room = p.lost() < BITE_MOST;
  const px: number[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!p.solidAt(x, y)) continue;
      const d = Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y);
      if (room && d <= r) px.push(x, y);
      // (scorched round it, darkest nearest)
      else if (d <= edge) p.paintPixel(x, y, shade(p.colorAt(x, y), 0.5 + 0.35 * Math.max(0, d - r) / 2.5));
    }
  }
  if (px.length < 4) return [];
  // torn into a few pieces, by the way each pixel lies from where it struck
  const n = px.length / 2;
  const k = Math.max(1, Math.min(4, Math.round(n / BITE_PIECE)));
  const turn = Math.random() * Math.PI * 2;
  const owner = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < px.length; i += 2) {
    const a = Math.atan2(px[i + 1] + 0.5 - c.y, px[i] + 0.5 - c.x) + turn;
    owner[px[i + 1] * w + px[i]] = Math.floor(((((a / (Math.PI * 2)) % 1) + 1) % 1) * k);
  }
  const mat = debrisMat(p.mat);
  const lists: Bit[] = connected(owner, w, h).map((l) => ({ px: l, mat }));
  const made = piecesOf(game, p, lists, { ...b, at, dir }, b.force ?? 0.6, b.from ?? 0);
  for (const d of made) {
    d.main.noCollideWith(p);
    p.noCollideWith(d.main);
  }
  // the torn edge round the bite: bare metal bright, as a break's pieces have it
  const taken = new Uint8Array(w * h);
  for (let i = 0; i < px.length; i += 2) taken[px[i + 1] * w + px[i]] = 1;
  const rim: number[] = [];
  for (let i = 0; i < px.length; i += 2) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = px[i] + dx;
      const y = px[i + 1] + dy;
      if (x < 0 || y < 0 || x >= w || y >= h || taken[y * w + x] || !p.solidAt(x, y)) continue;
      taken[y * w + x] = 1;
      rim.push(x, y, edgeOf(p.colorAt(x, y), mat));
    }
  }
  p.carve(px, rim);
  return made;
}

/**
 * The glass of a part (a vehicle's windows, by `glass` of each pixel's colour) within
 * `r` px of where a blast struck bursts into glittering bits, flung on along it, and is
 * gone from the window frames. How many pixels of it.
 */
export function shatter(game: Game, p: Part, at: V2, r: number, glass: (c: Color) => boolean, dir?: V2): number {
  if (p.destroyed || !(r > 0)) return 0;
  const c = p.worldToPixelF(at.x, at.y);
  const x0 = Math.max(0, Math.floor(c.x - r));
  const x1 = Math.min(p.w - 1, Math.ceil(c.x + r));
  const y0 = Math.max(0, Math.floor(c.y - r));
  const y1 = Math.min(p.h - 1, Math.ceil(c.y + r));
  const px: number[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (p.solidAt(x, y) && glass(p.colorAt(x, y)) && Math.hypot(x + 0.5 - c.x, y + 0.5 - c.y) <= r) px.push(x, y);
  if (!px.length) return 0;
  bits(game, p, px, { dir: dir ?? { x: 0, y: 0.5 } });
  p.carve(px);
  return px.length / 2;
}

/**
 * Breaks a part into pieces of itself (see entities/Debris), as what it's made of
 * breaks (see Grain): glass into many straight-edged shards, finest where it was struck;
 * stone and concrete into rough chunks of all sizes, crumbling to rubble and dust along
 * the breaks; wood along its grain, into boards and long splinters with jagged ends;
 * steel torn into a few big ragged sheets (short of that it bends: see crumple()). A part
 * with components comes apart at their seams first. Each piece goes on as the part
 * was going, flung out from where it was struck, and along the blow; scraps too
 * small for a piece fly off as bits. The part itself is the caller's to take away
 * (all its pixels are in the pieces). The pieces made.
 */
export function fracture(game: Game, p: Part, b: Break = {}): Debris[] {
  if (p.destroyed) return [];
  const w = p.w;
  const h = p.h;
  const solid: number[] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (p.solidAt(x, y)) solid.push(x, y);
  // (tempered glass bursts into pellets: bits of its own colour, flung as the pieces are)
  const glassy = b.glass;
  if (glassy) {
    const gl: number[] = [];
    let j = 0;
    for (let i = 0; i < solid.length; i += 2) {
      if (glassy(p.colorAt(solid[i], solid[i + 1]))) gl.push(solid[i], solid[i + 1]);
      else (solid[j++] = solid[i]), (solid[j++] = solid[i + 1]);
    }
    solid.length = j;
    if (gl.length) bits(game, p, gl, b);
  }
  const n = solid.length / 2;
  const mat = debrisMat(p.mat);
  const m = p.mat;
  const force = Math.max(0, b.force ?? 0.5);
  if (n < PIECE_MIN * 2) {
    bits(game, p, solid, b);
    return [];
  }
  // how big a piece is: glass's a few pixels, steel's a big torn sheet, smaller the harder it's hit;
  // and what bends before it breaks tears into pieces as big as the thing is big (see TEAR)
  const sizeOf = (brittle: number) => ((12 + (1 - brittle) * 140) / (0.6 + force * 0.8)) * (1 + ((1 - brittle) ** 2 * n) / TEAR);
  let k = Math.max(2, Math.min(MOST, Math.round(n / sizeOf(m.brittle))));
  // the impact point in pixels (if any): a brittle thing's pieces gather there
  let ax = -1;
  let ay = -1;
  if (b.at) {
    const q = p.worldToPixelF(b.at.x, b.at.y);
    ax = q.x;
    ay = q.y;
  }
  const comp = b.parts;
  const owner = new Int32Array(w * h).fill(-1);
  // where each pixel lies as the material breaks (see warp()): the glass in it as glass does
  const grain = grainOf(mat);
  const wx = new Float32Array(w * h);
  const wy = new Float32Array(w * h);
  warp(solid, w, h, grain, wx, wy);
  // each component (or the whole, without them), and the glass in it, gets seeds by its size
  // (key: the component, twice over, and 1 more for its glass)
  const groups = new Map<number, number[]>();
  for (let i = 0; i < solid.length; i += 2) {
    const x = solid[i];
    const y = solid[i + 1];
    const c = (comp ? comp[y * w + x] : 0) * 2;
    let g = groups.get(c);
    if (!g) groups.set(c, (g = []));
    g.push(x, y);
  }
  if (groups.size > 1) k = Math.max(k, groups.size);
  let next = 0;
  /** Each owner's material (by its group: glass or the part's own). */
  const ownerMat: string[] = [];
  for (const [key, px] of groups) {
    const gn = px.length / 2;
    const isGlass = (key & 1) === 1;
    if (isGlass) warp(px, w, h, grainOf('glass'), wx, wy);
    const mix = isGlass ? 0.5 : grain.mix;
    const gk = isGlass
      ? Math.max(1, Math.min(MOST, Math.round(gn / sizeOf(GLASS.brittle))))
      : b.whole?.has(key >> 1)
        ? 1
        : Math.max(1, Math.min(MOST, Math.round((k * gn) / n)));
    // (each seed: where it lies as the material breaks, and how big its piece is beside the others)
    const seeds: number[] = [];
    const sizes: number[] = [];
    for (let i = 0; i < gk; i++) {
      // near the blow, for what shatters; otherwise well spread (the best of a few at random)
      let pick = 0;
      let best = -1;
      // (what bends or splinters breaks where it was struck too, the rest of it left in big pieces)
      const near = ax >= 0 && Math.random() < Math.max(0.45, m.brittle * 0.6);
      for (let t = 0; t < (i ? 6 : 1); t++) {
        const j = Math.floor(Math.random() * gn) * 2;
        let score: number;
        if (near) score = -((px[j] - ax) ** 2 + (px[j + 1] - ay) ** 2);
        else {
          score = Infinity;
          const o = px[j + 1] * w + px[j];
          for (let s = 0; s < seeds.length; s += 2) score = Math.min(score, (wx[o] - seeds[s]) ** 2 + (wy[o] - seeds[s + 1]) ** 2);
        }
        if (score > best || t === 0) {
          best = score;
          pick = j;
        }
      }
      const o = px[pick + 1] * w + px[pick];
      seeds.push(wx[o], wy[o]);
      sizes.push(1 / (1 + mix * (Math.random() * 1.6 - 0.6)) ** 2);
    }
    for (let i = 0; i < px.length; i += 2) {
      let bi = 0;
      let bd = Infinity;
      const o = px[i + 1] * w + px[i];
      for (let s = 0; s < seeds.length; s += 2) {
        const d = ((wx[o] - seeds[s]) ** 2 + (wy[o] - seeds[s + 1]) ** 2) * sizes[s / 2];
        if (d < bd) {
          bd = d;
          bi = s / 2;
        }
      }
      owner[o] = next + bi;
    }
    for (let s = 0; s < seeds.length; s += 2) ownerMat.push(isGlass ? 'glass' : mat);
    next += seeds.length / 2;
  }
  // stone and concrete crumble along their breaks: rubble and dust, and the pieces left chipped
  if (grain.crumble > 0) {
    const gone: number[] = [];
    for (let i = 0; i < solid.length; i += 2) {
      const x = solid[i];
      const y = solid[i + 1];
      const o = y * w + x;
      const me = owner[o];
      if (me < 0 || ownerMat[me] === 'glass') continue;
      const other = (q: number) => owner[q] >= 0 && owner[q] !== me;
      if (((x > 0 && other(o - 1)) || (x < w - 1 && other(o + 1)) || (y > 0 && other(o - w)) || (y < h - 1 && other(o + w))) && Math.random() < grain.crumble) gone.push(x, y);
    }
    // (taken out after, or a break would crumble on and on from the gaps just made)
    for (let i = 0; i < gone.length; i += 2) owner[gone[i + 1] * w + gone[i]] = -1;
    if (gone.length) {
      bits(game, p, gone, b);
      const c = b.at ?? { x: p.x, y: p.y };
      if (m.brittle >= 0.8) game.particles.smoke(c.x, c.y, Math.max(1, Math.min(4, Math.round(n / 400))), 0.35, false);
    }
  }
  // each one's share split where it isn't joined up (4-neighbours)
  const lists = connected(owner, w, h);
  // pieces too long a side split down the middle (a beam broken in two halves, not one long one)
  const out: Bit[] = [];
  for (const l of lists) {
    const lm = ownerMat[owner[l[1] * w + l[0]]] ?? mat;
    const halves: number[][] = [];
    splitLong(l, halves);
    for (const px of halves) out.push({ px, mat: lm });
  }
  return piecesOf(game, p, out, b, force, b.from ?? ++breaks);
}

/** Pixels grouped into pieces: those of one owner that touch (4-neighbours), each an x, y list. */
function connected(owner: Int32Array, w: number, h: number): number[][] {
  const seen = new Uint8Array(w * h);
  const out: number[][] = [];
  const stack: number[] = [];
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] < 0 || seen[i]) continue;
    const o = owner[i];
    const list: number[] = [];
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % w;
      const y = (j - x) / w;
      list.push(x, y);
      if (x > 0 && !seen[j - 1] && owner[j - 1] === o) (seen[j - 1] = 1), stack.push(j - 1);
      if (x < w - 1 && !seen[j + 1] && owner[j + 1] === o) (seen[j + 1] = 1), stack.push(j + 1);
      if (y > 0 && !seen[j - w] && owner[j - w] === o) (seen[j - w] = 1), stack.push(j - w);
      if (y < h - 1 && !seen[j + w] && owner[j + w] === o) (seen[j + w] = 1), stack.push(j + w);
    }
    out.push(list);
  }
  return out;
}

/** Halves a piece across its long side until no side is past SIDE_MAX. */
function splitLong(l: number[], out: number[][]): void {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < l.length; i += 2) {
    x0 = Math.min(x0, l[i]);
    x1 = Math.max(x1, l[i]);
    y0 = Math.min(y0, l[i + 1]);
    y1 = Math.max(y1, l[i + 1]);
  }
  if (x1 - x0 < SIDE_MAX && y1 - y0 < SIDE_MAX) {
    out.push(l);
    return;
  }
  const alongX = x1 - x0 >= y1 - y0;
  const mid = alongX ? (x0 + x1) / 2 : (y0 + y1) / 2;
  const a: number[] = [];
  const c: number[] = [];
  for (let i = 0; i < l.length; i += 2) ((alongX ? l[i] : l[i + 1]) < mid ? a : c).push(l[i], l[i + 1]);
  splitLong(a, out);
  splitLong(c, out);
}

/** Scraps of `p` (x, y pixel pairs) flying off as bits, coloured as they were. */
function bits(game: Game, p: Part, px: number[], b: Break): void {
  const dx = b.dir?.x ?? 0;
  const dy = b.dir?.y ?? 0.5;
  const step = Math.max(1, Math.floor(px.length / 2 / 40));
  for (let i = 0; i < px.length; i += 2 * step) {
    const at = p.pixelToWorld(px[i], px[i + 1]);
    game.particles.debris(at.x, at.y, dx + (Math.random() - 0.5), dy + Math.random() * 0.5, 1, p.colorAt(px[i], px[i + 1]), 2 + Math.random() * 3);
  }
}

/**
 * A piece of `p` made a thing of its own: its picture, whose corner is pixel (x0, y0) of
 * the part's, where that is, as hot, burnt and oily as the part. The piece and its middle.
 */
function pieceOf(game: Game, p: Part, art: PixelArt, x0: number, y0: number, mat: string, from: number): { e: Debris; at: V2 } | null {
  const def = getItem('debris');
  if (!def) return null;
  const f = p.flip;
  // where it was: its middle, from the part's (as Part.pixelToLocal() has it)
  const at = p.localToWorld((x0 + art.w / 2 - p.w / 2 + p.spriteOffset.x) * f * PX, (p.h / 2 - y0 - art.h / 2 + p.spriteOffset.y) * PX);
  const e = game.spawn(def, at.x, at.y, { angle: p.bodyAngle, flip: f === -1, config: debrisConfig(art, mat, from || undefined) }) as Debris | null;
  if (!e) return null;
  const q = e.main;
  q.charred = p.charred;
  q.oil = p.oil;
  if (p.temp !== q.temp) game.heat.set(q, p.temp);
  if (p.burning > 0.1) game.fire.ignite(q, p.burning * 0.8);
  return { e, at };
}

/** A blow's push on what bends (see crumple(), dent()): where it struck (px), which way (a unit vector), how far in and how far round. */
interface Push {
  x: number;
  y: number;
  dx: number;
  dy: number;
  depth: number;
  r: number;
}

/** How much of a push reaches a point (0..1): all of it where it struck, none `r` away. */
function reach(q: Push, x: number, y: number): number {
  const t = ((x - q.x) ** 2 + (y - q.y) ** 2) / (q.r * q.r);
  return t >= 1 ? 0 : (1 - t) ** 2;
}

/**
 * Where the metal now at (x, y) came from, pushed in by these blows, and how far in it
 * was pushed there (0..1, into `out`). Each blow moves what's near it along itself,
 * less the further off: a hollow where it struck, and something thin bent through.
 */
function pushedFrom(pushes: Push[], x: number, y: number, out: V2): number {
  let sx = x;
  let sy = y;
  let k = 0;
  // (twice: where it came from is found from where it is, by guessing and guessing again)
  for (let pass = 0; pass < 2; pass++) {
    let mx = 0;
    let my = 0;
    k = 0;
    for (const q of pushes) {
      const f = reach(q, sx, sy);
      mx += q.dx * q.depth * f;
      my += q.dy * q.depth * f;
      k += f;
    }
    sx = x - mx;
    sy = y - my;
  }
  out.x = sx;
  out.y = sy;
  return Math.min(1, k);
}

/** A blow as a push on `p`'s picture: struck at `at` (world), going `dir`, turned to go into the part (towards (cx, cy), its middle in px). */
function pushOf(p: Part, at: V2 | undefined, dir: V2 | undefined, cx: number, cy: number, size: number, depth: number, r: number): Push {
  let x: number;
  let y: number;
  let dx = 0;
  let dy = 0;
  if (at) {
    const a = p.worldToPixelF(at.x, at.y);
    x = a.x;
    y = a.y;
    if (dir) {
      const q = p.worldToPixelF(at.x + dir.x, at.y + dir.y);
      dx = q.x - a.x;
      dy = q.y - a.y;
    }
    // (inwards, whichever way the blow's direction was told)
    const inX = cx - x;
    const inY = cy - y;
    if (!dx && !dy) (dx = inX), (dy = inY);
    else if (dx * inX + dy * inY < 0) (dx = -dx), (dy = -dy);
  } else {
    // (not struck anywhere: from some side of it)
    const a = Math.random() * Math.PI * 2;
    dx = Math.cos(a);
    dy = Math.sin(a);
    x = cx - dx * size * 0.55;
    y = cy - dy * size * 0.55;
  }
  const l = Math.hypot(dx, dy);
  if (l < 1e-6) (dx = 0), (dy = 1);
  else (dx /= l), (dy /= l);
  return { x, y, dx, dy, depth, r };
}

/**
 * A part of steel or sheet metal bent out of shape by the blow that broke it, in one
 * piece (see entities/Debris): pushed in where it was struck, a box's side staved in, a
 * beam bent, and crumpled a little elsewhere the harder the blow. Steel doesn't fall
 * into pieces when it's hit: it used to break into three triangles. Hit on till that
 * gives way too, or caught in a blast, it's torn (see fracture()). The piece, or null if
 * it can't be bent in one (too big for a piece, too little of it): the part's the
 * caller's to take away.
 */
export function crumple(game: Game, p: Part, b: Break = {}): Debris | null {
  if (p.destroyed) return null;
  const w = p.w;
  const h = p.h;
  if (w > BEND_SIDE || h > BEND_SIDE) return null;
  let n = 0;
  let cx = 0;
  let cy = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!p.solidAt(x, y)) continue;
      n++;
      cx += x + 0.5;
      cy += y + 0.5;
    }
  }
  if (n < PIECE_MIN * 4) return null;
  cx /= n;
  cy /= n;
  const force = Math.max(0, Math.min(2, b.force ?? 0.5));
  const size = Math.sqrt(n);
  const depth = Math.max(2, Math.min(14, size * (0.12 + 0.12 * force)));
  const pushes = [pushOf(p, b.at, b.dir, cx, cy, size, depth, Math.max(6, Math.min(70, size * 0.85)))];
  // (crumpled elsewhere too, the harder it was hit)
  for (let i = force >= 0.9 ? 2 : 1; i > 0; i--) pushes.push(pushOf(p, undefined, undefined, cx, cy, size, depth * (0.3 + Math.random() * 0.3), Math.max(4, size * (0.4 + Math.random() * 0.25))));
  let pad = 1;
  for (const q of pushes) pad += Math.ceil(q.depth);
  const aw = w + pad * 2;
  const ah = h + pad * 2;
  const px = new Int32Array(aw * ah).fill(-1);
  const from = { x: 0, y: 0 };
  let x0 = aw;
  let y0 = ah;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < ah; y++) {
    for (let x = 0; x < aw; x++) {
      const k = pushedFrom(pushes, x - pad + 0.5, y - pad + 0.5, from);
      const sx = Math.floor(from.x);
      const sy = Math.floor(from.y);
      if (sx < 0 || sy < 0 || sx >= w || sy >= h || !p.solidAt(sx, sy)) continue;
      // (darker in the hollow, a bright crease round it)
      const ring = Math.exp(-(((k - 0.35) / 0.12) ** 2));
      px[y * aw + x] = shade(p.colorAt(sx, sy), 1 - 0.32 * k + 0.14 * ring);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < x0) return null;
  const art = new PixelArt(x1 - x0 + 1, y1 - y0 + 1);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (px[y * aw + x] >= 0) art.set(x - x0, y - y0, px[y * aw + x]);
  const piece = pieceOf(game, p, art, x0 - pad, y0 - pad, debrisMat(p.mat), b.from ?? ++breaks);
  if (!piece) return null;
  // (on as it was going: a blast's push, or the blow's, is in the body already)
  const lv = p.body.linvel();
  const vl = Math.hypot(lv.x, lv.y);
  const keep = vl > KEEP_MAX ? KEEP_MAX / vl : 1;
  piece.e.setVelocity(lv.x * keep, lv.y * keep, Math.max(-25, Math.min(25, p.body.angvel())));
  if (b.at) game.particles.sparks(b.at.x, b.at.y, 0, 0.5, 3 + Math.round(force * 4), 3);
  return piece.e;
}

/**
 * A knock's dent in a part that bends (see Prop.knock()): its pixels pushed `depth` px in
 * where it was struck, the hollow darker. Its picture's own size is kept (nothing
 * bulges out the far side), and its shapes: a dent's a pixel or two. Past DENT_MOST of
 * it dented away, a knock only marks it.
 */
export function dent(p: Part, at: V2, dir: V2 | undefined, depth: number): void {
  if (p.destroyed || !(depth > 0)) return;
  const w = p.w;
  const h = p.h;
  const r = Math.max(4, Math.min(10, depth * 3.5));
  const q = pushOf(p, at, dir, w / 2, h / 2, Math.min(w, h), depth, r);
  const room = p.lost() < DENT_MOST;
  const x0 = Math.max(0, Math.floor(q.x - r - depth));
  const x1 = Math.min(w - 1, Math.ceil(q.x + r + depth));
  const y0 = Math.max(0, Math.floor(q.y - r - depth));
  const y1 = Math.min(h - 1, Math.ceil(q.y + r + depth));
  const from = { x: 0, y: 0 };
  const gone: number[] = [];
  const paint: number[] = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!p.solidAt(x, y)) continue;
      const k = pushedFrom([q], x + 0.5, y + 0.5, from);
      if (k <= 0) continue;
      const sx = Math.floor(from.x);
      const sy = Math.floor(from.y);
      const there = sx >= 0 && sy >= 0 && sx < w && sy < h && p.solidAt(sx, sy);
      if (room && !there) gone.push(x, y);
      else paint.push(x, y, shade(room && there ? p.colorAt(sx, sy) : p.colorAt(x, y), 1 - 0.3 * k));
    }
  }
  // (the colours read first, then painted: one pixel's new colour is another's old)
  for (let i = 0; i < paint.length; i += 3) p.paintPixel(paint[i], paint[i + 1], paint[i + 2]);
  if (gone.length) p.carve(gone);
}

/** The pieces of `p` (each its pixels and material) made things of their own, as fracture() says. */
function piecesOf(game: Game, p: Part, lists: Bit[], b: Break, force: number, from: number): Debris[] {
  const w = p.w;
  const mine = new Int32Array(w * p.h).fill(-1);
  lists.forEach(({ px }, k) => {
    for (let i = 0; i < px.length; i += 2) mine[px[i + 1] * w + px[i]] = k;
  });
  // (which pixels are solid, once: a torn edge is a pixel with a solid neighbour in another piece)
  const h = p.h;
  const solid = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (p.solidAt(x, y)) solid[y * w + x] = 1;
  const made: Debris[] = [];
  // (flung apart by the break itself, and on as the part was going: a blast's push, read
  // from the body as it is now, is in that)
  const speed = 1 + Math.min(2, force) * (1.5 + p.mat.brittle * 2.5);
  const lv = p.body.linvel();
  const av = p.body.angvel();
  const v0 = { x: lv.x, y: lv.y };
  const vl = Math.hypot(v0.x, v0.y);
  if (vl > KEEP_MAX) {
    v0.x *= KEEP_MAX / vl;
    v0.y *= KEEP_MAX / vl;
  }
  const origin = b.at ?? { x: p.x, y: p.y };
  for (let k = 0; k < lists.length; k++) {
    const { px, mat } = lists[k];
    const n = px.length / 2;
    if (n < PIECE_MIN) {
      bits(game, p, px, b);
      continue;
    }
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < px.length; i += 2) {
      x0 = Math.min(x0, px[i]);
      x1 = Math.max(x1, px[i]);
      y0 = Math.min(y0, px[i + 1]);
      y1 = Math.max(y1, px[i + 1]);
    }
    const aw = x1 - x0 + 1;
    const ah = y1 - y0 + 1;
    const art = new PixelArt(aw, ah);
    for (let i = 0; i < px.length; i += 2) {
      const x = px[i];
      const y = px[i + 1];
      // torn where it broke from the rest; the outline it had where it was the outline
      let torn = false;
      for (let j = -1; j <= 1 && !torn; j++) {
        const yy = y + j;
        if (yy < 0 || yy >= h) continue;
        for (let q = -1; q <= 1; q++) {
          const xx = x + q;
          if ((q || j) && xx >= 0 && xx < w && solid[yy * w + xx] && mine[yy * w + xx] !== k) {
            torn = true;
            break;
          }
        }
      }
      const c = p.colorAt(x, y);
      art.set(x - x0, y - y0, torn ? edgeOf(c, mat) : c);
    }
    const piece = pieceOf(game, p, art, x0, y0, mat, from);
    if (!piece) continue;
    const { e, at } = piece;
    made.push(e);
    // as the part went, spun as it spun, flung out from the blow and along it
    const rx = at.x - origin.x;
    const ry = at.y - origin.y;
    const rl = Math.hypot(rx, ry) || 1;
    const s = speed * (0.4 + Math.random() * 0.6);
    const along = b.dir ? speed * 0.6 * Math.random() : 0;
    const spin = Math.max(-25, Math.min(25, av + (Math.random() - 0.5) * (2 + Math.min(2, force) * 5)));
    // (and the part's own turning, at that point)
    const tx = -(at.y - p.y) * av;
    const ty = (at.x - p.x) * av;
    e.setVelocity(v0.x + tx + (rx / rl) * s + (b.dir?.x ?? 0) * along, v0.y + ty + (ry / rl) * s + (b.dir?.y ?? 0) * along + Math.random() * 0.5, spin);
  }
  // (fresh pieces don't push each other apart: their hulls overlap where the pixels didn't.
  // One group for them all, its pairs refused by Rapier itself: not a pair at a time, a
  // tank's thirty pieces were 870 calls and most of a nuke's slowest step)
  if (made.length > 1) {
    const group = 1_000_000 + Math.floor(Math.random() * 1e9);
    for (const d of made) d.main.group = group;
  }
  return made;
}

/**
 * A round's mark on something not alive: through a thin sheet (`through`), a
 * hole as wide as the round, where it went in and where it came out; stopped by
 * armour, a dent (dark in the middle, bright where the metal's pushed up).
 */
export function bulletMark(p: Part, at: V2, normal: V2, dir: V2, exit: V2 | null, heavy: boolean): void {
  if (p.destroyed) return;
  if (exit) {
    hole(p, at.x - normal.x * PX * 0.5, at.y - normal.y * PX * 0.5, heavy);
    hole(p, exit.x - dir.x * PX * 0.5, exit.y - dir.y * PX * 0.5, heavy);
    return;
  }
  const q = p.worldToPixel(at.x - normal.x * PX * 0.5, at.y - normal.y * PX * 0.5);
  const c = p.solidAt(q.ix, q.iy) ? p.colorAt(q.ix, q.iy) : p.mat.debrisColor;
  p.paintPixel(q.ix, q.iy, shade(c, 0.45));
  if (p.mat.sparks) for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (Math.random() < 0.5 && p.solidAt(q.ix + i, q.iy + j)) p.paintPixel(q.ix + i, q.iy + j, shade(p.colorAt(q.ix + i, q.iy + j), 1.3), 0.6);
}

/** A hole at a world point: the pixel there (and round it, `wide`), its rim darkened. */
function hole(p: Part, x: number, y: number, wide: boolean): void {
  const q = p.worldToPixel(x, y);
  const px: number[] = [];
  const near = wide ? [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] : [[0, 0]];
  for (const [i, j] of near) if (p.solidAt(q.ix + i, q.iy + j)) px.push(q.ix + i, q.iy + j);
  if (!px.length) return;
  // (a part mustn't be shot away to nothing pixel by pixel: past a third of it gone, only marks)
  if (p.lost() > 0.33) {
    p.paintPixel(px[0], px[1], 0x141414);
    return;
  }
  const rim: number[] = [];
  for (let k = 0; k < px.length; k += 2) {
    for (const [i, j] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const a = px[k] + i;
      const b = px[k + 1] + j;
      if (p.solidAt(a, b)) rim.push(a, b, shade(p.colorAt(a, b), 0.6));
    }
  }
  p.carve(px, rim);
}
