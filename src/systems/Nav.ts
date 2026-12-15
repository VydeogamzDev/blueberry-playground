import type { Game } from '../world/Game';
import type { Entity } from '../world/Entity';
import type { Part } from '../world/Part';
import { T_RATE, type Craft } from './Piloting';
import { WORLD } from '../engine/constants';
import { RHO0 } from '../world/Atmosphere';
import { AROUND } from '../world/Terrain';
import { CF, cn, facesOf } from './Aero';

/** Over this true height (m) there's too little air to slow an orbit: the bottom of a path above it, and it stays up (see Challenges' Orbit). */
export const AIR_TOP = 8000;
/** Under this true height (m) gravity's left alone and nothing falls round the planet (systems/Altitude's FULL_G). */
const FULL_G = 30;
/** The most points of a path looked ahead (see Nav.predict()), and the longest it's followed (s). */
const MAX_PTS = 6000;
const MAX_T = 1800;
/** A path's step (s): in air thick enough to matter, and above it. */
const DT_AIR = 0.05;
const DT_SPACE = 0.5;
/** A landing burn's step (s), and the longest one looked at. */
const DT_BURN = 1 / 60;
const BURN_MAX = 90;
/** How often (s of game time) the path's worked out again; and with a landing burn nearly due, when its moment matters. */
const EVERY = 0.15;
const EVERY_NEAR = 0.03;
/** A landing burn is timed to stop this far over the ground (m), and this much more for each m/s it's falling at (a late thumb). */
const STOP_OVER = 1.5;
const STOP_PER_SPEED = 0.04;
/** Under this many seconds to go, the burn is now. */
const NOW_S = 0.08;
/** A burn is timed for a pilot this slow (s) to open the throttle once it's called. */
const REACT = 0.25;
/**
 * The way down under power (see Nav.needOf()): slowed at this share of all the engines can
 * do, so there's some in hand; the last of it eased off over FLARE seconds to touch at
 * TOUCH m/s; and a speed off what it should be put right in SETTLE seconds.
 */
const GLIDE = 0.75;
const FLARE = 0.7;
const TOUCH = 1.5;
const SETTLE = 0.5;
/** The air's push on a craft is worked out for this many ways it could be going (see Nav.airOf()), and under this speed (m/s) not at all (as systems/Aero). */
const AIR_DIRS = 72;
const AIR_FROM = 2.5;

/** Where it comes down, coasting (local position, of the ground it meets; `t` seconds from now, at `speed` m/s, `vy` of it downward). */
export interface Landing {
  x: number;
  y: number;
  t: number;
  speed: number;
  vy: number;
}

/**
 * When to open the throttle to land (see Nav.burnOf()):
 * - wait: full throttle in `inS` seconds stops it just over the ground;
 * - now: full throttle now;
 * - late: full throttle now and it still hits the ground, at about `hit` m/s;
 * - nofuel: there isn't the fuel to stop it;
 * - aim: its engines don't point down enough to stop a fall;
 * - weak: its engines can't hold its weight.
 */
export interface Burn {
  state: 'wait' | 'now' | 'late' | 'nofuel' | 'aim' | 'weak';
  inS: number;
  /** Its speed at the ground if nothing better can be done (late, nofuel). */
  hit?: number;
  /**
   * The throttle (0 to 1 and over) that takes it down from here to touch the ground gently:
   * none while it's high and slow (let it fall), most of what the engines have on the way
   * down, eased off over the last few metres.
   */
  need: number;
}

/** A craft's path coasting from here (see Nav.predict()): local positions as they were at `at`. */
export interface Prediction {
  at: number;
  /** The origin and the air's base then: a local point's true place is (x + ox, y + base) for its height. */
  ox: number;
  base: number;
  n: number;
  ts: Float64Array;
  xs: Float64Array;
  ys: Float64Array;
  vxs: Float64Array;
  vys: Float64Array;
  /** The top and bottom of it (true heights, m), from here on. */
  apo: number;
  peri: number;
  /** It goes all the way round without coming down. */
  orbit: boolean;
  /** It's leaving the planet. */
  escape: boolean;
  land: Landing | null;
  burn: Burn | null;
}

/** What's steered for (see Nav.setTarget()): a thing, or the place it was. */
export interface NavTarget {
  e: Entity | null;
  /** Its true position (m), as last seen. */
  x: number;
  y: number;
  name: string;
  /** What kind of thing it was (its item), and whether its thing is to be looked for again (see Nav.forget()). */
  id?: string;
  lost?: boolean;
}

/** A craft as the path needs it. */
interface Body {
  /** kg, and how far its lowest point is under `ref`'s middle (m). */
  m: number;
  drop: number;
  /** The still air's hold on it (1/s at the ground: see Part.linDamp). */
  lin: number;
  /**
   * The air's push on it (m/s² per unit of density × speed²) going each of AIR_DIRS ways,
   * turned as it is now: its drag, and the lift of anything flat on it (see airOf()).
   */
  ax: Float32Array;
  ay: Float32Array;
  /**
   * The turn (rad) that would stand it on its tail, its engines pushing straight up: how a
   * rocket falls to a landing, whichever way it's pointed now (0 with wings or no engines:
   * it falls as it is). Its path down is worked out for the air on it turned so (see accel()).
   */
  up: number;
  /** Its throttle engines at full: push (N), which way (unit), fuel a second (kg/s) and fuel there is (Infinity: no need). */
  F: number;
  dx: number;
  dy: number;
  flow: number;
  fuel: number;
  /** Its throttle now (0 to 1): a burn opens it from here, as fast as W does (see Piloting's T_RATE). */
  T: number;
}

/**
 * Finding the way (0.5.3): a target to steer for, where what's flown comes down, its path
 * round the planet for the map, and when to open the throttle to land on its engines.
 *
 * All of it is the game's own physics run ahead in plain numbers: gravity as
 * systems/Altitude has it (weaker with height; going fast sideways, falling round the
 * planet), the still air's damping, and the air's push on each of this craft's parts as
 * systems/Aero works it out, for the way up it is now (parachutes and fins too).
 */
export class Nav {
  private game: Game;
  target: NavTarget | null = null;
  private pred: Prediction | null = null;
  private predFor: Part | null = null;

  constructor(game: Game) {
    this.game = game;
  }

  /** A new map: nothing steered for. */
  clear(): void {
    this.target = null;
    this.forget();
  }

  /**
   * The scene emptied (a load, an undo, a reset: see Game.clearAll()): the target's thing
   * is gone, but not where it was. If the scene made again has the same thing in the
   * same place, that's the target once more (see targetAt()).
   */
  forget(): void {
    if (this.target?.e) {
      this.targetAt();
      this.target.e = null;
      this.target.lost = true;
    }
    this.pred = null;
    this.predFor = null;
  }

  // ------------------------------------------------------------------ the target

  /** Steer for this thing (null: for nothing). */
  setTarget(e: Entity | null): void {
    if (!e || e.destroyed) {
      this.target = null;
      return;
    }
    const o = this.game.origin;
    const at = e.center();
    this.target = { e, x: at.x + o.x, y: at.y + o.y, name: e.label, id: e.def.id };
  }

  /** Steer for a place (local). */
  setPoint(x: number, y: number, name = 'Marked place'): void {
    const o = this.game.origin;
    this.target = { e: null, x: x + o.x, y: y + o.y, name };
  }

  isTarget(e: Entity): boolean {
    return !!this.target && this.target.e === e;
  }

  /** Where the target is now (local), or null with none. A thing destroyed leaves the place it was. */
  targetAt(): { x: number; y: number; name: string } | null {
    const t = this.target;
    if (!t) return null;
    const o = this.game.origin;
    if (t.lost) {
      // (its thing, made again by a load or an undo: the same kind within a couple of metres of where it was)
      t.lost = false;
      let best = 2.5;
      for (const e of this.game.entities) {
        if (e.destroyed || e.def.id !== t.id) continue;
        const at = e.center();
        const d = Math.hypot(at.x + o.x - t.x, at.y + o.y - t.y);
        if (d < best) {
          best = d;
          t.e = e;
        }
      }
    }
    if (t.e) {
      // (made again, longer or the other way round: it's still the target)
      if (t.e.destroyed) t.e = this.game.successorOf(t.e);
      if (t.e) {
        const at = t.e.center();
        t.x = at.x + o.x;
        t.y = at.y + o.y;
      }
    }
    return { x: t.x - o.x, y: t.y - o.y, name: t.name };
  }

  // ------------------------------------------------------------------ the physics, in numbers

  /** Vertical pull (m/s², down negative) at local height y, going sideways at vx (see systems/Altitude). */
  private pullAt(y: number, vx: number): number {
    const g = this.game;
    const air = g.air;
    if (!g.map.world || y + air.base <= FULL_G) return g.gravity;
    return g.gravity * air.gravityAt(y) + (vx * vx) / (air.radius + y + air.base);
  }

  /** The ground's height (local) under local x. */
  private groundAt(x: number, y: number): number {
    const g = this.game;
    return g.env.world ? g.env.groundAt(x, y) : WORLD.floor;
  }

  /** How far a craft's lowest point is under its reference part's middle (m). */
  private dropOf(c: Craft): number {
    let low = c.ref.y;
    for (const e of c.ents) {
      if (e.destroyed) continue;
      for (const p of e.parts) {
        if (p.destroyed) continue;
        for (const [px, py] of [[0, 0], [p.w, 0], [0, p.h], [p.w, p.h]]) low = Math.min(low, p.pixelToWorld(px, py).y);
      }
    }
    return c.ref.y - low;
  }

  /** The still air's damping on a craft (1/s at the ground): its parts', by their weight. */
  private linOf(c: Craft): number {
    let m = 0;
    let s = 0;
    for (const e of c.ents) {
      if (e.destroyed) continue;
      for (const p of e.parts) {
        if (p.destroyed) continue;
        const pm = p.body.mass();
        m += pm;
        s += pm * p.linDamp;
      }
    }
    return m > 0 ? s / m : 0;
  }

  /**
   * The air's push on a craft, turned as it is now, for each way it could be going: what
   * systems/Aero's push() gives each part (its faces pushed back along their normals, its
   * skin rubbed along), added up, per unit of density × speed², over its mass.
   */
  private airOf(c: Craft, m: number): { ax: Float32Array; ay: Float32Array } {
    const ax = new Float32Array(AIR_DIRS);
    const ay = new Float32Array(AIR_DIRS);
    for (const e of c.ents) {
      if (e.destroyed || e.ownFlight) continue;
      for (const p of e.parts) {
        if (p.destroyed) continue;
        const f = facesOf(p);
        const co = Math.cos(p.a);
        const si = Math.sin(p.a);
        for (let i = 0; i < AIR_DIRS; i++) {
          const a = (i / AIR_DIRS) * Math.PI * 2;
          const ux = Math.cos(a);
          const uy = Math.sin(a);
          const vu = ux * co + uy * si;
          const vn = uy * co - ux * si;
          const fn = -Math.sign(vn) * 0.5 * f.an * cn(Math.abs(vn));
          const fu = -Math.sign(vu) * 0.5 * f.au * cn(Math.abs(vu));
          const skin = -0.5 * CF * (f.an + f.au);
          ax[i] += (fu * co - fn * si + skin * ux) / m;
          ay[i] += (fu * si + fn * co + skin * uy) / m;
        }
      }
    }
    return { ax, ay };
  }

  private bodyOf(c: Craft): Body {
    const g = this.game;
    let m = 0;
    for (const e of c.ents) if (!e.destroyed) for (const p of e.parts) if (!p.destroyed) m += p.body.mass();
    m = Math.max(0.1, m);
    let fx = 0;
    let fy = 0;
    let flow = 0;
    for (const e of c.engines) {
      if (e.destroyed || e.starved || e.hovers || !c.mix.get(e)?.lift || g.piloting.held(e)) continue;
      if ((e as { broken?: boolean }).broken) continue;
      const d = e.pushDir();
      if (!d) continue;
      const f = e.pushForce();
      fx += d.x * f;
      fy += d.y * f;
      flow += (e as { burnRate?: () => number }).burnRate?.() ?? 0;
    }
    const F = Math.hypot(fx, fy);
    const tank = g.fuel.levelOf(c.ents);
    const fuel = g.fuel.mode === 'infinite' || (!tank.capacity && g.fuel.mode === 'free') ? Infinity : tank.fuel;
    const winged = c.ents.some((e) => !e.destroyed && typeof (e as { aoa?: number }).aoa === 'number');
    const up = F > 0 && !winged ? Math.atan2(Math.sin(Math.PI / 2 - Math.atan2(fy, fx)), Math.cos(Math.PI / 2 - Math.atan2(fy, fx))) : 0;
    return {
      m, drop: this.dropOf(c), lin: this.linOf(c), ...this.airOf(c, m), up,
      F, dx: F > 0 ? fx / F : 0, dy: F > 0 ? fy / F : 1, flow, fuel, T: c.T,
    };
  }

  // ------------------------------------------------------------------ the path ahead

  /**
   * The path of what's flown here, coasting from now (worked out a few times a second;
   * null with nothing flown). `fresh` works it out again whatever its age.
   */
  prediction(fresh = false): Prediction | null {
    const g = this.game;
    const c = g.piloting.mine;
    if (!c || c.ref.destroyed) return (this.pred = null);
    const pr = this.pred;
    const every = pr?.burn && pr.burn.inS < 4 ? EVERY_NEAR : EVERY;
    if (!fresh && pr && this.predFor === c.ref && pr.ox === g.origin.x && g.time >= pr.at && g.time - pr.at < every) return pr;
    this.predFor = c.ref;
    return (this.pred = this.predict(c));
  }

  private predict(c: Craft): Prediction {
    const g = this.game;
    const air = g.air;
    const world = !!g.map.world;
    const b = this.bodyOf(c);
    const p = c.ref;
    const old = this.pred;
    const pr: Prediction = {
      at: g.time, ox: g.origin.x, base: air.base, n: 0,
      ts: old?.ts ?? new Float64Array(MAX_PTS), xs: old?.xs ?? new Float64Array(MAX_PTS), ys: old?.ys ?? new Float64Array(MAX_PTS),
      vxs: old?.vxs ?? new Float64Array(MAX_PTS), vys: old?.vys ?? new Float64Array(MAX_PTS),
      apo: -Infinity, peri: Infinity, orbit: false, escape: false, land: null, burn: null,
    };
    let x = p.x;
    let y = p.y;
    let vx = p.vx;
    let vy = p.vy;
    let t = 0;
    const x0 = x;
    const top = world ? 4000 : 1e9;
    // (resting on the ground: it comes down where it is)
    const resting = y - b.drop - this.groundAt(x, y) < 0.3 && Math.hypot(vx, vy) < 1.5;
    let n = 0;
    while (n < MAX_PTS) {
      pr.ts[n] = t;
      pr.xs[n] = x;
      pr.ys[n] = y;
      pr.vxs[n] = vx;
      pr.vys[n] = vy;
      n++;
      const h = y + air.base;
      if (h > pr.apo) pr.apo = h;
      if (h < pr.peri) pr.peri = h;
      if (resting) break;
      const thin = air.thinness(y);
      const dt = thin > 0.004 ? DT_AIR : DT_SPACE;
      // (midpoint: good to a few metres over a turn of the planet at half-second steps)
      const a1 = this.accel(b, y, vx, vy, thin);
      const my = y + vy * dt * 0.5;
      const mvx = vx + a1.x * dt * 0.5;
      const mvy = vy + a1.y * dt * 0.5;
      const a2 = this.accel(b, my, mvx, mvy, air.thinness(my));
      const nx = x + mvx * dt;
      const ny = y + mvy * dt;
      // down onto the ground (looked for only near enough to it: hills are under 4 km)
      if (ny + air.base < top || !world) {
        const gy = this.groundAt(nx, ny);
        if (ny - b.drop <= gy) {
          const gap0 = y - b.drop - this.groundAt(x, y);
          const gap1 = ny - b.drop - gy;
          const k = gap0 > 0 ? Math.max(0, Math.min(1, gap0 / (gap0 - gap1))) : 0;
          const lvx = vx + a2.x * dt * k;
          const lvy = vy + a2.y * dt * k;
          pr.land = { x: x + (nx - x) * k, y: y + (ny - y) * k - b.drop, t: t + dt * k, speed: Math.hypot(lvx, lvy), vy: lvy };
          break;
        }
      }
      x = nx;
      y = ny;
      vx += a2.x * dt;
      vy += a2.y * dt;
      t += dt;
      if (world && Math.abs(x - x0) >= AROUND) {
        pr.orbit = true;
        break;
      }
      if (world && y + air.base > 400000) {
        pr.escape = true;
        pr.apo = Infinity;
        break;
      }
      if (t > MAX_T) {
        pr.orbit = world && pr.peri > 0;
        break;
      }
    }
    pr.n = n;
    if (pr.land && !resting) pr.burn = this.burnOf(b, pr);
    return pr;
  }

  /** What pulls on a coasting craft: gravity (and going round the planet), the still air's damping, its drag. */
  private accel(b: Body, y: number, vx: number, vy: number, thin: number): { x: number; y: number } {
    const g = this.game;
    const hold = b.lin * thin;
    // (climbing, slowed sideways; falling, sped up: see systems/Altitude)
    const h = y + g.air.base;
    const turn = g.map.world && h > FULL_G ? (-vx * vy) / (g.air.radius + h) : 0;
    let x = turn - hold * vx;
    let yy = this.pullAt(y, vx) - hold * vy;
    // the air's push, for the way it's going (between the two nearest of the ways worked out)
    const v2 = vx * vx + vy * vy;
    if (thin > 1e-6 && v2 > AIR_FROM * AIR_FROM) {
      // (falling, a rocket's taken as turned tail first: the boost back flown lying over,
      // where it comes down is said for the landing it will be stood up for)
      const rot = vy < 0 ? b.up : 0;
      let a = (((Math.atan2(vy, vx) - rot) / (Math.PI * 2)) * AIR_DIRS) % AIR_DIRS;
      if (a < 0) a += AIR_DIRS;
      const i = Math.floor(a) % AIR_DIRS;
      const j = (i + 1) % AIR_DIRS;
      const f = a - Math.floor(a);
      const q = RHO0 * thin * v2;
      const fx = q * (b.ax[i] + (b.ax[j] - b.ax[i]) * f);
      const fy = q * (b.ay[i] + (b.ay[j] - b.ay[i]) * f);
      const co = Math.cos(rot);
      const si = Math.sin(rot);
      x += fx * co - fy * si;
      yy += fx * si + fy * co;
    }
    return { x, y: yy };
  }

  // ------------------------------------------------------------------ the landing burn

  /**
   * The throttle opened to full from the path's point `i`, its engines kept pointing as they do now, till
   * it stops falling: how far over the ground that is, less the room a burn is timed to
   * leave (negative: it isn't stopped in time), and its speed at the ground if it hits.
   */
  private burnFrom(b: Body, pr: Prediction, i: number, wait = REACT): { clear: number; hit: number; dry: boolean } {
    const air = this.game.air;
    let x = pr.xs[i];
    let y = pr.ys[i];
    let vx = pr.vxs[i];
    let vy = pr.vys[i];
    let m = b.m;
    let fuel = b.fuel;
    const room = STOP_OVER + STOP_PER_SPEED * Math.hypot(vx, vy);
    let dry = false;
    for (let t = 0; t < BURN_MAX; t += DT_BURN) {
      const thin = air.thinness(y);
      const a = this.accel(b, y, vx, vy, thin);
      // (the throttle opened as W opens it: not all at once, and not the instant it's called)
      const T = Math.min(1, b.T + T_RATE * Math.max(0, t - wait));
      let push = 0;
      if (fuel > 0) push = (b.F * T) / m;
      else dry = true;
      vx += (a.x + push * b.dx) * DT_BURN;
      vy += (a.y + push * b.dy) * DT_BURN;
      x += vx * DT_BURN;
      y += vy * DT_BURN;
      if (fuel !== Infinity && fuel > 0) {
        const used = Math.min(fuel, b.flow * T * DT_BURN);
        fuel -= used;
        m = Math.max(b.m * 0.05, m - used);
      }
      const gap = y - b.drop - this.groundAt(x, y);
      if (gap <= 0) return { clear: -1, hit: Math.hypot(vx, vy), dry };
      if (vy >= 0) return { clear: gap - room, hit: 0, dry };
    }
    return { clear: -1, hit: Math.hypot(vx, vy), dry: true };
  }

  /**
   * The throttle that takes it down to a gentle landing, falling at `v` m/s with `gap` m
   * under it: the speed it should have at each height is what a steady slowing at GLIDE of
   * all it can do brings to FLARE seconds' worth above the ground, and from there less and
   * less, to TOUCH at the ground. Faster than that, more throttle; slower, less (none at
   * all, high and slow: hovering down burns the fuel a fall doesn't).
   */
  private needOf(v: number, gap: number, pull: number, lift: number): number {
    const net = Math.max(0, lift - pull);
    const slow = GLIDE * net;
    const vj = Math.max(TOUCH, slow * FLARE);
    const gj = (vj - TOUCH) * FLARE;
    let want: number;
    let ease: number;
    if (gap <= gj) {
      want = TOUCH + gap / FLARE;
      ease = want / FLARE;
    } else {
      want = Math.sqrt(vj * vj + 2 * slow * (gap - gj));
      ease = slow;
    }
    return Math.max(0, Math.min(1.5, (pull + ease + (v - want) / SETTLE) / lift));
  }

  /**
   * needOf() for where it will be by the time the throttle can be got there from `T` (W
   * opens it at T_RATE, and a pilot's a moment starting): said for here and now, the
   * throttle to hold would always come too late, and a burn called NOW would ask for a third.
   */
  private needSoon(T: number, v: number, gap: number, pull: number, lift: number): number {
    let need = this.needOf(v, gap, pull, lift);
    for (let k = 0; k < 2; k++) {
      const lag = Math.max(0, Math.min(1, need) - T) / T_RATE / 2 + (T < 0.05 ? REACT : 0);
      if (lag <= 0) break;
      const v1 = v + (pull - T * lift) * lag;
      const g1 = Math.max(0, gap - ((v + v1) / 2) * lag);
      need = Math.max(need, this.needOf(v1, g1, pull, lift));
    }
    return need;
  }

  /** When to open the throttle to land (see Burn), for a path that comes down. */
  private burnOf(b: Body, pr: Prediction): Burn | null {
    const last = pr.n - 1;
    if (b.F <= 0 || last < 1) return null;
    const vy0 = pr.vys[0];
    const y0 = pr.ys[0];
    const pull = -this.pullAt(y0, pr.vxs[0]);
    const gap = Math.max(0, y0 - b.drop - this.groundAt(pr.xs[0], y0));
    const lift = (b.F / b.m) * b.dy;
    const need = vy0 < 0.5 && lift > 0.01 ? this.needSoon(b.T, -vy0, gap, pull, lift) : 0;
    if (b.dy < 0.35) return { state: 'aim', inS: 0, need };
    if (lift < pull * 1.03) return { state: 'weak', inS: 0, need };
    if (b.fuel <= 0) return { state: 'nofuel', inS: 0, need, hit: pr.land?.speed };
    // the latest point of its fall a burn still stops it from: looked for coarsely from the
    // ground back (burning too early, the fuel can run out), then closed in on
    const ok = (i: number) => this.burnFrom(b, pr, i).clear >= 0;
    const STEPS = 24;
    let hi = last;
    let lo = -1;
    for (let k = 1; k <= STEPS; k++) {
      const i = Math.round(last * (1 - k / STEPS));
      if (i >= hi) continue;
      if (ok(i)) {
        lo = i;
        break;
      }
      hi = i;
    }
    if (lo < 0) {
      // (opened now it may still stop short of the ground, in the room a burn's timed to leave: that's now, not too late)
      const now = this.burnFrom(b, pr, 0, 0);
      if (now.hit <= 0) return { state: 'now', inS: 0, need };
      return { state: now.dry ? 'nofuel' : 'late', inS: 0, need, hit: now.hit };
    }
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ok(mid)) lo = mid;
      else hi = mid;
    }
    const inS = pr.ts[lo];
    return { state: inS <= NOW_S ? 'now' : 'wait', inS, need };
  }
}
