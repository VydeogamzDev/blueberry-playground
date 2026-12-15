import type { Game } from '../world/Game';
import { AIR_TOP } from '../systems/Nav';
import { AROUND } from '../world/Terrain';

/** How many points round the planet its ground is drawn with. */
const GROUND_PTS = 720;
/** The map shows at least this far over the ground (m), whatever's flown. */
const SHOW_OVER = 14000;
/** The furthest the wheel zooms in. */
const ZOOM_MOST = 60;

const COL = {
  space: '#0b0e13', land: '#35523a', rock: '#243528', air: 'rgba(96, 150, 210, 0.16)', airEdge: 'rgba(140, 185, 235, 0.55)',
  path: '#6fd3ff', pathDim: 'rgba(111, 211, 255, 0.4)', craft: '#ffffff', apo: '#8fe38f', peri: '#ffb36a', target: '#ffd84a', land2: '#ff7a5a', text: '#dfe6ec', dim: '#8d98a3',
};

/** A height as the map writes it. */
function alt(m: number): string {
  if (!Number.isFinite(m)) return '∞';
  return Math.abs(m) < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(Math.abs(m) < 100000 ? 2 : 0)} km`;
}

/** A time as the map writes it. */
function clock(s: number): string {
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
}

/**
 * The map (0.5.3): the World's planet seen from far off, what's flown on it, and its
 * path from here if its engines stopped now: the top of it (Ap), the bottom (Pe) once
 * it goes all the way round, where it comes down if it doesn't, and the target. What a
 * launch needs to know: when the bottom of the path is over the air, it's in orbit, and
 * burning more only wastes fuel.
 *
 * The planet's drawn round, the way round it being the way along the ground (go far
 * enough and the land repeats: see world/Terrain's AROUND). The game runs on under it:
 * the throttle, turning and staging keys all still work.
 */
export class MapView {
  readonly el: HTMLDivElement;
  private canvas: HTMLCanvasElement;
  private info: HTMLDivElement;
  private game: Game;
  open = false;
  /** May be opened at all (Settings). */
  enabled = true;
  private zoom = 1;
  private ground: Float32Array | null = null;
  private groundFor: unknown = null;
  private drawnAt = -1;

  constructor(game: Game, root: HTMLElement, close: () => void) {
    this.game = game;
    this.el = document.createElement('div');
    this.el.className = 'map-view hidden';
    this.canvas = document.createElement('canvas');
    this.info = document.createElement('div');
    this.info.className = 'map-info';
    const x = document.createElement('button');
    x.className = 'map-close';
    x.textContent = '×';
    x.title = 'Close the map';
    x.addEventListener('click', close);
    this.el.append(this.canvas, this.info, x);
    root.appendChild(this.el);
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoom = Math.max(1, Math.min(ZOOM_MOST, this.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
      this.drawnAt = -1;
    }, { passive: false });
  }

  show(on: boolean): void {
    this.open = on;
    this.el.classList.toggle('hidden', !on);
    this.drawnAt = -1;
    if (on) this.zoom = 1;
  }

  /** The ground's true height all the way round, looked up once a map. */
  private groundOf(): Float32Array {
    const g = this.game;
    if (this.ground && this.groundFor === g.map) return this.ground;
    const out = new Float32Array(GROUND_PTS);
    for (let i = 0; i < GROUND_PTS; i++) {
      const x = (i / GROUND_PTS) * AROUND;
      out[i] = Math.max(0, g.env.groundAt(x - g.origin.x, 0) + g.origin.y);
    }
    this.ground = out;
    this.groundFor = g.map;
    return out;
  }

  /** Each frame while it's open (drawn a few times a second: it's a path worked out that often). */
  frame(): void {
    if (!this.open) return;
    const now = performance.now();
    if (now - this.drawnAt < 90) return;
    this.drawnAt = now;
    const g = this.game;
    const c = this.canvas;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const k = c.getContext('2d');
    if (!k) return;
    k.setTransform(dpr, 0, 0, dpr, 0, 0);
    k.fillStyle = COL.space;
    k.fillRect(0, 0, w, h);
    if (!g.map.world) {
      this.info.textContent = 'This map has no planet to go round: the map is for the World (Maps, in the toolbar).';
      return;
    }
    const R = g.air.radius;
    const craft = g.piloting.mine;
    const pr = craft ? g.nav.prediction() : null;
    const p = craft && !craft.ref.destroyed ? craft.ref : null;
    const hereX = p ? p.x + g.origin.x : g.renderer.camX + g.origin.x;
    const hereH = p ? p.y + g.air.base : Math.max(0, g.renderer.camY + g.air.base);
    // how far out to show: the path's top, within reason
    const topH = Math.max(SHOW_OVER, hereH * 1.15, pr ? Math.min(pr.apo, R * 3) * 1.12 : 0);
    // (the flight readout lies over the top of the screen: the planet sits under it)
    const TOP = 150;
    const fit = (Math.min(w, h - TOP) * 0.46) / (R + topH);
    const s = fit * this.zoom;
    // (zoomed in, what's flown is kept in the middle; zoomed out, the planet is)
    const mix = Math.min(1, (this.zoom - 1) / 1.5);
    const fa = hereX / R;
    const fx = Math.sin(fa) * (R + hereH);
    const fy = -Math.cos(fa) * (R + hereH);
    const cx = w / 2 - fx * s * mix;
    const cy = TOP + (h - TOP) / 2 - fy * s * mix;
    const at = (x: number, ht: number): [number, number] => {
      const a = x / R;
      return [cx + Math.sin(a) * (R + ht) * s, cy - Math.cos(a) * (R + ht) * s];
    };

    // the air, the ground
    k.beginPath();
    k.arc(cx, cy, (R + AIR_TOP) * s, 0, Math.PI * 2);
    k.fillStyle = COL.air;
    k.fill();
    k.setLineDash([6, 6]);
    k.strokeStyle = COL.airEdge;
    k.lineWidth = 1;
    k.stroke();
    k.setLineDash([]);
    const gr = this.groundOf();
    k.beginPath();
    for (let i = 0; i <= GROUND_PTS; i++) {
      const [x, y] = at(((i % GROUND_PTS) / GROUND_PTS) * AROUND, gr[i % GROUND_PTS]);
      if (i === 0) k.moveTo(x, y);
      else k.lineTo(x, y);
    }
    k.fillStyle = COL.land;
    k.fill();
    k.beginPath();
    k.arc(cx, cy, Math.max(0, R - 1500) * s, 0, Math.PI * 2);
    k.fillStyle = COL.rock;
    k.fill();
    k.font = `12px ${getComputedStyle(this.el).fontFamily || 'sans-serif'}`;
    k.textBaseline = 'middle';
    const label = (text: string, x: number, y: number, col: string) => {
      k.fillStyle = 'rgba(8, 10, 14, 0.75)';
      const tw = k.measureText(text).width;
      k.fillRect(x + 8, y - 9, tw + 8, 18);
      k.fillStyle = col;
      k.fillText(text, x + 12, y);
    };
    const [ex, ey] = at(hereX + AROUND * 0.06, AIR_TOP);
    label('top of the air, 8 km', ex - 8, ey - 14, COL.airEdge);

    // the path ahead
    let iApo = -1;
    let iPeri = -1;
    if (pr && pr.n > 1) {
      k.beginPath();
      let hi = -Infinity;
      let lo = Infinity;
      for (let i = 0; i < pr.n; i++) {
        const ht = pr.ys[i] + pr.base;
        const [x, y] = at(pr.xs[i] + pr.ox, ht);
        if (i === 0) k.moveTo(x, y);
        else k.lineTo(x, y);
        if (ht > hi) {
          hi = ht;
          iApo = i;
        }
        if (ht < lo) {
          lo = ht;
          iPeri = i;
        }
      }
      k.strokeStyle = COL.path;
      k.lineWidth = 2;
      k.stroke();
    }
    const dot = (x: number, y: number, r: number, col: string) => {
      k.beginPath();
      k.arc(x, y, r, 0, Math.PI * 2);
      k.fillStyle = col;
      k.fill();
    };
    if (pr && iApo > 0 && iApo < pr.n - 1) {
      const [x, y] = at(pr.xs[iApo] + pr.ox, pr.ys[iApo] + pr.base);
      dot(x, y, 4, COL.apo);
      label(`Ap ${alt(pr.apo)} · in ${clock(pr.ts[iApo])}`, x, y, COL.apo);
    }
    if (pr && pr.orbit && iPeri > 0) {
      const [x, y] = at(pr.xs[iPeri] + pr.ox, pr.ys[iPeri] + pr.base);
      dot(x, y, 4, COL.peri);
      label(`Pe ${alt(pr.peri)}`, x, y, COL.peri);
    }
    if (pr?.land && pr.land.t > 0.5) {
      const [x, y] = at(pr.land.x + pr.ox, pr.land.y + pr.base);
      k.strokeStyle = COL.land2;
      k.lineWidth = 2;
      k.beginPath();
      k.moveTo(x - 5, y - 5);
      k.lineTo(x + 5, y + 5);
      k.moveTo(x + 5, y - 5);
      k.lineTo(x - 5, y + 5);
      k.stroke();
      label(`comes down in ${clock(pr.land.t)}`, x, y, COL.land2);
    }
    // the target
    const tg = g.nav.targetAt();
    let targetLine = '';
    if (tg) {
      const [x, y] = at(tg.x + g.origin.x, tg.y + g.air.base);
      k.strokeStyle = COL.target;
      k.lineWidth = 2;
      k.beginPath();
      k.moveTo(x, y - 7);
      k.lineTo(x + 7, y);
      k.lineTo(x, y + 7);
      k.lineTo(x - 7, y);
      k.closePath();
      k.stroke();
      label(tg.name, x, y, COL.target);
      if (pr?.land) {
        const miss = pr.land.x - tg.x;
        targetLine = `Coming down ${alt(Math.abs(miss))} ${miss > 0 ? 'right' : 'left'} of ${tg.name}`;
      } else if (p) targetLine = `${tg.name}: ${alt(Math.abs(tg.x - p.x))} ${tg.x > p.x ? 'to the right' : 'to the left'}`;
    }
    // what's flown
    if (p) {
      const [x, y] = at(hereX, hereH);
      const a = hereX / R;
      // (its heading on the map: along the ground is round the planet, up is out from it)
      const ux = Math.cos(a) * p.vx + Math.sin(a) * p.vy;
      const uy = Math.sin(a) * p.vx - Math.cos(a) * p.vy;
      const ang = Math.hypot(ux, uy) > 0.5 ? Math.atan2(uy, ux) : -Math.PI / 2 + a;
      k.save();
      k.translate(x, y);
      k.rotate(ang);
      k.beginPath();
      k.moveTo(9, 0);
      k.lineTo(-6, 5);
      k.lineTo(-3, 0);
      k.lineTo(-6, -5);
      k.closePath();
      k.fillStyle = COL.craft;
      k.fill();
      k.restore();
    }

    // what it means, in words
    const lines: string[] = [];
    if (!p || !pr) lines.push('Nothing is being flown. Select a build with engines and a cockpit or a flight computer, and its path shows here.');
    else {
      const side = Math.abs(p.vx);
      const round = R * Math.sqrt(Math.abs(g.gravity) / (R + hereH));
      lines.push(`Height ${alt(hereH)} · sideways ${side.toFixed(0)} m/s · ${p.vy >= 0 ? 'climbing' : 'falling'} ${Math.abs(p.vy).toFixed(0)} m/s`);
      if (pr.escape) lines.push('Leaving the planet: nothing brings it back.');
      else if (pr.orbit && pr.peri >= AIR_TOP) lines.push(`IN ORBIT: ${alt(pr.peri)} to ${alt(pr.apo)}, all of it over the air. Stop burning.`);
      else if (pr.orbit) lines.push(`Going round, but the bottom of the path (Pe ${alt(pr.peri)}) is in the air: it slows a little each time round and comes down. Burn sideways at the top (Ap) to lift it over 8 km.`);
      else {
        lines.push(`Top of the path (Ap) ${alt(pr.apo)}${pr.land ? ` · comes down in ${clock(pr.land.t)} at ${pr.land.speed.toFixed(0)} m/s` : ''}`);
        if (pr.apo >= AIR_TOP) lines.push(`For an orbit: tip over and burn sideways until the path goes all the way round. Going round at this height takes ${round.toFixed(0)} m/s sideways; it has ${side.toFixed(0)}.`);
        else lines.push(`For an orbit: climb until the top of the path is over the air (8 km), then burn sideways. Going round takes about ${round.toFixed(0)} m/s sideways.`);
      }
    }
    if (targetLine) lines.push(targetLine);
    lines.push('Wheel: zoom · the flying keys still work');
    const text = lines.join('\n');
    if (this.info.textContent !== text) this.info.textContent = text;
  }

  /** Drawn now, whenever it last was (the tests). */
  draw(): void {
    this.drawnAt = -1;
    this.frame();
  }
}
