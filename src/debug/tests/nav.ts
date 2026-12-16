import type { Test, TestCtx } from './types';
import type { Entity } from '../../world/Entity';
import type { Part } from '../../world/Part';
import type { MapView } from '../../ui/MapView';
import { burnText } from '../../ui/UI';
import { AIR_TOP } from '../../systems/Nav';
import { saveToString, loadFromString } from '../../world/SaveLoad';
import { WORLD_MAP, LAB } from '../../world/Maps';

/**
 * Finding the way (0.5.3: systems/Nav, ui/MapView): a target to steer for, where what's
 * flown comes down, orbits that hold, the map, and when to open the throttle to land.
 */
export default function tests({ game, controls, kit }: TestCtx): Test[] {
  const C = game.connections;
  const r = game.renderer;
  const ui = (controls as unknown as { ui: { toggleMap(): void; map: MapView } }).ui;
  const weld = (a: Entity, b: Entity, at: { x: number; y: number }) => C.create('weld', a.parts[0], at, b.parts[0], at);
  /**
   * A little lander on the World: a fuel tank on a swivelling engine, a gyroscope to keep
   * it upright, a cockpit on top and two legs; a launch pad `padAt` m to its right. Flown.
   */
  const lander = (padAt = 6) => {
    kit.reset();
    game.setMap(WORLD_MAP);
    r.camX = 0;
    r.camY = 2;
    kit.advance(0);
    const gy = game.env.groundAt(0, 0);
    const tank = kit.spawn('fuel-tank', 0, gy + 1.3);
    const thr = kit.spawn('gimbal-thruster', 0, gy + 0.7, { angle: Math.PI / 2 });
    const gyro = kit.spawn('gyroscope', 0, gy + 1.3);
    const cockpit = kit.spawn('cockpit', 0, gy + 2.05);
    const pad = kit.spawn('rocket-pad', padAt, game.env.groundAt(padAt, 0) + 0.2);
    kit.advance(0);
    weld(tank, thr, { x: 0, y: (tank.parts[0].y + thr.parts[0].y) / 2 });
    weld(tank, gyro, { x: 0, y: tank.parts[0].y });
    weld(tank, cockpit, { x: 0, y: (tank.parts[0].y + cockpit.parts[0].y) / 2 });
    const ents: Entity[] = [tank, thr, gyro, cockpit];
    for (const s of [-1, 1]) {
      const leg = kit.spawn('landing-leg', s * 0.32, gy + 1.05, { flip: s < 0 });
      weld(tank, leg, { x: s * 0.3, y: gy + 1.05 });
      ents.push(leg);
    }
    kit.advance(0.6);
    controls.selection = new Set([cockpit]);
    kit.advance(0.1);
    return { tank, cockpit, pad, ents, p: tank.parts[0], h0: controls.pilotHud()!.height, a0: tank.parts[0].bodyAngle };
  };
  /** Steps `s` seconds with the camera on `p`, nothing drawn; `each` after every step (false stops it). */
  const fly = (p: Part, s: number, each?: (t: number) => boolean | void) => {
    const n = Math.round(s / game.stepDt);
    for (let i = 0; i < n; i++) {
      r.camX = p.x;
      r.camY = p.y;
      game.step();
      if (each && each((i + 1) * game.stepDt) === false) break;
    }
  };
  /** The craft up to true height `h` (in hops, a step each), then given a velocity. */
  const lift = (k: { ents: Entity[]; p: Part }, h: number, vx: number, vy: number) => {
    for (let i = 0; i < 400 && k.p.y + game.origin.y < h - 1e-6; i++) {
      const d = Math.min(200, h - (k.p.y + game.origin.y));
      for (const e of k.ents) {
        e.translate(0, d);
        for (const q of e.parts) q.body.setLinvel({ x: 0, y: 0 }, true);
      }
      r.camX = k.p.x;
      r.camY = k.p.y;
      game.step();
    }
    for (const e of k.ents) for (const q of e.parts) q.body.setLinvel({ x: vx, y: vy }, true);
    fly(k.p, 0.2);
  };
  const alt = (p: Part) => p.y + game.origin.y;
  /**
   * Up on the throttle for `upS` seconds, the throttle shut, then the fall: W pressed
   * `lateS` seconds after the readout says BURN NOW and held till it has stood still a
   * second. Everything the readout said on the way (numbers apart), and how it met the ground.
   */
  const hop = (upS: number, lateS: number) => {
    const k = lander();
    const said: string[] = [];
    let last = '';
    let climbing = '';
    const hear = () => {
      const hud = controls.pilotHud();
      const line = hud ? burnText(hud, 'W') : null;
      const text = line ? line.text.replace(/[\d.]+/g, 'N') : '';
      if (text && text !== last) said.push(line!.text);
      last = text;
      return { hud, text: line?.text ?? '' };
    };
    kit.key('KeyW', true);
    fly(k.p, upS, () => {
      const h = hear();
      if (h.text) climbing = h.text;
    });
    kit.key('KeyW', false);
    kit.key('ShiftLeft', true);
    kit.key('KeyS', true);
    fly(k.p, 0.1);
    kit.key('KeyS', false);
    kit.key('ShiftLeft', false);
    let cue = -1;
    let pressed = false;
    let down: number | null = null;
    let worst = 0;
    let still = 0;
    let top = 0;
    fly(k.p, 240, (t) => {
      const { hud, text } = hear();
      if (!hud) return false;
      top = Math.max(top, hud.height - k.h0);
      // (said while it still climbs: nothing should be)
      if (hud.climb > 2 && text) climbing = text;
      if (cue < 0 && /BURN NOW/.test(text)) cue = t;
      if (!pressed && cue >= 0 && t >= cue + lateS) {
        pressed = true;
        kit.key('KeyW', true);
      }
      // (met the ground: its legs on it. How hard is its fall a moment before)
      if (down === null && t > 2 && hud.height < k.h0 + 0.12) down = worst;
      worst = hud.height < k.h0 + 1.5 ? Math.max(worst * 0.9, -hud.climb) : 0;
      still = down !== null && Math.hypot(k.p.vx, k.p.vy) < 0.3 ? still + game.stepDt : 0;
      if (still > 1) return false;
    });
    const hud = controls.pilotHud();
    kit.key('KeyW', false);
    return { cue, said, climbing, down: down as number | null, top, throttle: hud?.throttle ?? 1, fuel: hud?.fuel ?? 0, tilt: Math.abs(Math.atan2(Math.sin(k.p.bodyAngle - k.a0), Math.cos(k.p.bodyAngle - k.a0))), k };
  };

  return [
    ['extra: nav: a launch pad set as the target is marked and steered for: the readout says how far off it is and which way, an arrow points to it once it’s out of sight, and where the craft comes down is said by it; loading the scene again keeps it', () => {
      const k = lander(30);
      game.nav.setTarget(k.pad);
      if (!game.nav.isTarget(k.pad)) return 'the pad set as the target isn’t it';
      kit.advance(0.1);
      let hud = controls.pilotHud();
      if (!hud?.target) return 'with a target set, the readout has none';
      if (Math.abs(hud.target.dx + 30) > 1.5) return `the pad 30 m to its right, the readout has the craft ${hud.target.dx.toFixed(1)} m right of it`;
      if (hud.target.name !== k.pad.label) return `the target’s called “${hud.target.name}”`;
      // thrown up and to the right: it comes down past the pad, and the readout says by how far
      lift(k, 300, 40, 25);
      fly(k.p, 1);
      hud = controls.pilotHud();
      const land = hud?.land;
      if (!land || land.miss === undefined) return 'thrown up, the readout doesn’t say where it comes down by the target';
      const t0 = { x: k.p.x + game.origin.x };
      const padX = k.pad.center().x + game.origin.x;
      const said = padX + land.miss;
      let met: number | null = null;
      fly(k.p, 60, () => {
        const h = controls.pilotHud();
        if (h && h.height < k.h0 + 0.3) {
          met = k.p.x + game.origin.x;
          return false;
        }
      });
      if (met === null) return 'it never came down';
      const flew = (met as number) - t0.x;
      if (Math.abs(said - (met as number)) > Math.max(12, flew * 0.2)) return `said to come down ${(said - padX).toFixed(0)} m right of the pad; it came down ${((met as number) - padX).toFixed(0)} m right of it (having flown ${flew.toFixed(0)} m)`;
      // out of sight, the arrow shows; in sight, it doesn't (nothing flown: the camera's left where it's put)
      controls.selection = new Set();
      kit.advance(0.05);
      r.camX = k.pad.center().x + 400;
      kit.advance(0.05);
      const arrow = document.querySelector('.nav-arrow');
      if (!arrow || arrow.classList.contains('hidden')) return 'the pad 400 m off the screen, no arrow points to it';
      if (!arrow.textContent?.includes(k.pad.label)) return `the arrow says “${arrow.textContent}”`;
      r.camX = k.pad.center().x;
      r.camY = k.pad.center().y;
      kit.advance(0.05);
      if (!arrow.classList.contains('hidden')) return 'the pad in the middle of the screen, the arrow still shows';
      // the scene saved and loaded: the pad made again is the target still
      const at = game.nav.targetAt()!;
      loadFromString(game, saveToString(game));
      kit.advance(0.1);
      const again = game.nav.targetAt();
      if (!again) return 'loaded again, there’s no target';
      if (Math.hypot(again.x - at.x, again.y - at.y) > 1) return `loaded again, the target’s ${Math.hypot(again.x - at.x, again.y - at.y).toFixed(1)} m from where it was`;
      const pad2 = game.entities.find((e) => e.def.id === 'rocket-pad');
      if (!pad2 || !game.nav.isTarget(pad2)) return 'loaded again, the target is the place the pad was, not the pad';
      game.nav.setTarget(null);
      if (game.nav.targetAt()) return 'cleared, the target’s still there';
      return true;
    }],
    ['extra: nav: an orbit holds: a little faster than going round takes, a craft over the air goes round between a top and a bottom that stay put for ten minutes (0.5.2: it climbed away for ever), as the map says it will; slower, it comes down where the map says', () => {
      const k = lander();
      const R = game.air.radius;
      const h = 11000;
      const round = R * Math.sqrt(Math.abs(game.gravity) / (R + h));
      lift(k, h, round * 1.03, 0);
      const pr = game.nav.prediction(true);
      if (!pr) return 'no path for what’s flown';
      if (!pr.orbit || pr.land) return `3% over the speed that goes round at 11 km, the map says it ${pr.land ? `comes down in ${pr.land.t.toFixed(0)} s` : 'doesn’t go round'}`;
      if (pr.peri < h - 300 || pr.apo < h + 1500 || pr.apo > h + 12000) return `the map says its path is ${(pr.peri / 1000).toFixed(1)} to ${(pr.apo / 1000).toFixed(1)} km (from 11 km, a few km higher at the top)`;
      let lo = Infinity;
      let hi = -Infinity;
      fly(k.p, 600, () => {
        const a = alt(k.p);
        lo = Math.min(lo, a);
        hi = Math.max(hi, a);
      });
      if (lo < pr.peri - 250 || hi > pr.apo + 250) return `over ten minutes it went from ${(lo / 1000).toFixed(2)} to ${(hi / 1000).toFixed(2)} km; the map said ${(pr.peri / 1000).toFixed(2)} to ${(pr.apo / 1000).toFixed(2)} km`;
      const hud = controls.pilotHud();
      if (hud?.peri === undefined || hud.peri < AIR_TOP) return `going round over the air, the readout’s bottom of the path is ${hud?.peri}`;
      // slower than goes round: it comes down, and about when the map says
      const k2 = lander();
      lift(k2, h, round * 0.8, 0);
      const pr2 = game.nav.prediction(true);
      if (!pr2?.land || pr2.orbit) return 'at four fifths of the speed that goes round, the map doesn’t say it comes down';
      const saidT = pr2.land.t;
      const saidX = pr2.land.x + pr2.ox;
      let metT = -1;
      fly(k2.p, saidT * 1.5 + 30, (t) => {
        const h2 = controls.pilotHud();
        if (h2 && h2.height < k2.h0 + 1) {
          metT = t;
          return false;
        }
      });
      if (metT < 0) return `said to come down in ${saidT.toFixed(0)} s, it hadn’t in ${(saidT * 1.5 + 30).toFixed(0)}`;
      const metX = k2.p.x + game.origin.x;
      if (Math.abs(metT - saidT) > saidT * 0.12 + 3) return `said to come down in ${saidT.toFixed(0)} s, it did in ${metT.toFixed(0)}`;
      if (Math.abs(metX - saidX) > Math.abs(saidX) * 0.06 + 200) return `said to come down ${(saidX / 1000).toFixed(1)} km on, it did ${(metX / 1000).toFixed(1)} km on`;
      return true;
    }],
    ['extra: nav: the map opens on M on the World (not on a map with no planet, nor turned off in Settings), with the path of what’s flown: its top, and that it’s in orbit once the bottom is over the air', () => {
      const k = lander();
      if (ui.map.open) ui.toggleMap();
      ui.map.enabled = true;
      kit.press('KeyM');
      if (!ui.map.open) return 'M didn’t open the map';
      lift(k, 9000, 200, 80);
      kit.advance(0.2);
      ui.map.draw();
      let info = document.querySelector('.map-info')?.textContent ?? '';
      if (!/Top of the path \(Ap\)/.test(info) || !/comes down in/.test(info)) return `going up at 9 km, too slow to go round, the map says: ${info}`;
      const R = game.air.radius;
      lift(k, 11000, R * Math.sqrt(Math.abs(game.gravity) / (R + 11000)) * 1.02, 0);
      kit.advance(0.3);
      ui.map.draw();
      info = document.querySelector('.map-info')?.textContent ?? '';
      if (!/IN ORBIT/.test(info) || !/Stop burning/.test(info)) return `going round over the air, the map says: ${info}`;
      kit.press('KeyM');
      if (ui.map.open) return 'M again didn’t close the map';
      ui.map.enabled = false;
      kit.press('KeyM');
      const shut = !ui.map.open;
      ui.map.enabled = true;
      if (!shut) return 'turned off in Settings, M opened the map all the same';
      kit.reset();
      game.setMap(LAB);
      kit.advance(0);
      kit.press('KeyM');
      const none = !ui.map.open;
      if (ui.map.open) ui.toggleMap();
      if (!none) return 'on the Lab, which has no planet, M opened the map';
      return true;
    }],
    ['extra: nav: the landing burn: nothing is said of it at launch or on the way up; falling, the readout counts down and says BURN NOW, and W held from then is all it takes: the craft is set down on its legs at a walking pace, upright, with fuel left and the throttle shut, the readout never having changed its mind; W a third of a second late still lands it, two seconds late it hits hard', () => {
      for (const [upS, lateS] of [[3, 0.1], [6, 0.1], [6, 0.3]] as const) {
        const a = hop(upS, lateS);
        const how = `after ${upS} s of climbing (to ${a.top.toFixed(0)} m), W held ${lateS} s after the call`;
        if (a.climbing) return `at launch or still climbing, the readout said “${a.climbing}”`;
        if (a.cue < 0) return `after ${upS} s of climbing (to ${a.top.toFixed(0)} m), the readout never said to burn`;
        if (a.down === null) return `${how}, it never came down (it said: ${a.said.join(' / ')})`;
        if (a.down > 3.5) return `${how}, it met the ground at ${a.down.toFixed(1)} m/s (it said: ${a.said.join(' / ')})`;
        if (a.tilt > 0.5) return `${how}, it ended ${((a.tilt * 180) / Math.PI).toFixed(0)}° from upright`;
        if (!(a.fuel > 1)) return `${how}, it landed with ${a.fuel.toFixed(1)} kg of fuel`;
        if (a.throttle > 0.02) return `${how}, it stood with the throttle still at ${Math.round(a.throttle * 100)}%`;
        // a countdown, the call, and to keep holding: nothing taken back, nothing else
        const odd = a.said.filter((t) => !/^LANDING BURN in|^BURN NOW|^LANDING: keep holding/.test(t));
        if (odd.length || a.said.length > 4) return `${how}, the readout said ${a.said.length} things: ${a.said.join(' / ')}`;
      }
      const late = hop(6, 2);
      if (late.down === null || late.down < 8) return `W two seconds after the call, it met the ground at ${late.down === null ? 'no speed at all' : `${late.down.toFixed(1)} m/s`} (it should hit hard: the moment matters)`;
      return true;
    }],
    ['extra: nav: lying over for the boost back, where it comes down is said for the fall it will make stood on its tail: the same place whichever way it’s pointed', () => {
      const k = lander();
      lift(k, k.h0 + 400, -25, 20);
      const upright = game.nav.prediction(true)?.land?.x;
      if (upright === undefined) return 'no landing said for a craft thrown up at 400 m';
      const ox = game.origin.x;
      // (turned over on its side where it is, going the same way)
      const c = k.p.body.translation();
      for (const e of k.ents) for (const q of e.parts) {
        const t = q.body.translation();
        const dx = t.x - c.x;
        const dy = t.y - c.y;
        q.body.setTranslation({ x: c.x - dy, y: c.y + dx }, true);
        q.body.setRotation(q.body.rotation() + Math.PI / 2, true);
      }
      const over = game.nav.prediction(true)?.land?.x;
      if (over === undefined) return 'no landing said for it lying over';
      if (Math.abs(over + game.origin.x - (upright + ox)) > 6) return `lying over it’s said to come down ${Math.abs(over + game.origin.x - upright - ox).toFixed(1)} m from where it’s said to upright`;
      return true;
    }],
    ['extra: nav: the landing burn’s words: a countdown while there’s time, NOW when there isn’t, the throttle to hold once the engines run, and a warning with too little fuel; Shift with the throttle takes it to full or to none at once', () => {
      const base = { speed: 30, height: 80, climb: -30, throttle: 0, engines: 1, running: 0 };
      const land = { t: 6, speed: 40 };
      const say = (burn: Parameters<typeof burnText>[0]['burn'], more: Partial<typeof base> = {}) => burnText({ ...base, ...more, land, burn })?.text ?? '';
      if (!/in 2\.5 s/.test(say({ state: 'wait', inS: 2.5, need: 0.6, gap: 50 }))) return `2.5 s to go: “${say({ state: 'wait', inS: 2.5, need: 0.6, gap: 50 })}”`;
      if (!/BURN NOW/.test(say({ state: 'now', inS: 0, need: 1, gap: 50 }))) return `now: “${say({ state: 'now', inS: 0, need: 1, gap: 50 })}”`;
      if (!/to 60%/.test(say({ state: 'wait', inS: 1, need: 0.6, gap: 50 }, { throttle: 0.8, running: 1 }))) return `burning early: “${say({ state: 'wait', inS: 1, need: 0.6, gap: 50 }, { throttle: 0.8, running: 1 })}”`;
      if (!/fuel/.test(say({ state: 'nofuel', inS: 0, need: 2, gap: 50, hit: 30 }))) return `no fuel: “${say({ state: 'nofuel', inS: 0, need: 2, gap: 50, hit: 30 })}”`;
      if (say({ state: 'wait', inS: 2, need: 0.5, gap: 50 }, { climb: 5 })) return 'climbing, it still talks of a landing burn';
      // (hovering high with the engines on burns the fuel a fall doesn't: it says to let go, and when to burn)
      const high = say({ state: 'wait', inS: 3.2, need: 0, gap: 50 }, { throttle: 0.4, running: 1, climb: -0.5 });
      if (!/throttle off/.test(high) || !/3\.2 s/.test(high)) return `hovering high: “${high}”`;
      if (!/hold W/.test(burnText({ ...base, land, burn: { state: 'now', inS: 0, need: 1, gap: 50 } }, 'W')?.text ?? '')) return 'the burn’s call doesn’t name the key it’s given';
      // (W held through it: the throttle's kept for the pilot, and that's all it says)
      const kept = burnText({ ...base, throttle: 0.6, running: 1, land, burn: { state: 'wait', inS: 0.4, need: 0.6, gap: 20, auto: true } }, 'W')?.text ?? '';
      if (!/keep holding W/.test(kept)) return `W held through the burn: “${kept}”`;
      if (burnText({ ...base, land: { t: 200, speed: 40 }, burn: { state: 'wait', inS: 190, need: 0, gap: 50 } })) return 'minutes from the ground, it already talks of a landing burn';
      const k = lander();
      kit.key('ShiftLeft', true);
      kit.key('KeyW', true);
      fly(k.p, 0.1);
      kit.key('KeyW', false);
      const full = controls.pilotHud()?.throttle ?? 0;
      kit.key('KeyS', true);
      fly(k.p, 0.1);
      kit.key('KeyS', false);
      kit.key('ShiftLeft', false);
      const none = controls.pilotHud()?.throttle ?? 1;
      if (full < 0.99) return `Shift and W for a tenth of a second left the throttle at ${Math.round(full * 100)}%`;
      if (none > 0.01) return `Shift and S for a tenth of a second left the throttle at ${Math.round(none * 100)}%`;
      return true;
    }],
  ];
}
