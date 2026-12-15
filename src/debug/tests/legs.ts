import type { Test, TestCtx } from './types';
import type { Entity } from '../../world/Entity';
import { LandingLeg, LEG_ANGLES, legDefaults } from '../../entities/Rocketry';
import { LEG } from '../../art/rocketry';
import { saveToString, loadFromString } from '../../world/SaveLoad';

/** Landing legs and gear set one by one from their menus: length, how far they swing, which way (entities/Rocketry). */
export default function tests({ game, controls, kit }: TestCtx): Test[] {
  const C = game.connections;
  const weld = (a: Entity, b: Entity, at: { x: number; y: number }) => C.create('weld', a.parts[0], at, b.parts[0], at);
  /** The strut's angle from its mount's line (degrees, anticlockwise). */
  const rel = (l: LandingLeg) => {
    const d = l.strut.bodyAngle - l.mount.bodyAngle;
    return (Math.atan2(Math.sin(d), Math.cos(d)) * 180) / Math.PI;
  };
  const pivot = (l: LandingLeg) => l.mount.pixelToWorld(4, 4);
  /** The far end of the strut (where its foot or wheel is). */
  const end = (l: LandingLeg) => l.strut.pixelToWorld(l.strut.w - 2, 2);
  const reach = (l: LandingLeg) => {
    const p = pivot(l);
    const e = end(l);
    return Math.hypot(e.x - p.x, e.y - p.y);
  };
  /** A leg hung in the air by its mount, held there (nothing under it for its strut to touch). */
  const hung = (id: string, x: number, flip = false) => {
    const l = kit.spawn(id, x, 6, { flip }) as LandingLeg;
    l.mount.setFrozen(true);
    return l;
  };
  /** Opens a thing's right-click menu and picks the item with these words in it. */
  const pick = (e: Entity, words: string) => {
    (controls as unknown as { openMenuFor(p: unknown): void }).openMenuFor(e.parts[0]);
    const it = [...document.querySelectorAll('.ctx-item')].find((n) => n.textContent?.includes(words));
    if (!it) return false;
    it.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'mouse', bubbles: true }));
    return true;
  };
  const legsNow = () => game.entities.filter((e): e is LandingLeg => e instanceof LandingLeg && !e.destroyed);
  return [
    ['extra: legs: picked in a leg’s right-click menu, a length or the other way is a step Z takes back, and the leg stays selected and welded', () => {
      kit.reset();
      const tank = kit.spawn('fuel-tank', 0, 5);
      tank.setFrozen(true);
      const leg = kit.spawn('landing-leg', 0.32, 4.7) as LandingLeg;
      kit.advance(0.05);
      weld(tank, leg, { x: leg.mount.x, y: leg.mount.y });
      controls.selection = new Set([leg]);
      if (!pick(leg, 'Length 200%')) return 'no Length 200% in a leg’s menu';
      kit.advance(0.2);
      let now = legsNow();
      if (now.length !== 1 || now[0].len !== 2) return `after Length 200% there are ${now.length} legs, of length ${now.map((l) => l.len).join(', ')}`;
      if (!controls.selection.has(now[0]) || controls.selection.size !== 1) return 'made longer, the leg is no longer what’s selected';
      if (!C.connectionsOf(now[0]).some((c) => c.kind === 'weld')) return 'made longer from its menu, the leg lost its weld';
      controls.undo();
      kit.advance(0.2);
      now = legsNow();
      if (now.length !== 1 || now[0].len !== 1) return `Z after Length 200% left ${now.length} legs, of length ${now.map((l) => l.len).join(', ')}`;
      if (!pick(now[0], 'Swing the other way')) return 'no Swing the other way in a leg’s menu';
      kit.advance(0.2);
      now = legsNow();
      if (now.length !== 1 || !now[0].other) return 'Swing the other way in its menu did nothing';
      controls.undo();
      kit.advance(0.2);
      now = legsNow();
      if (now.length !== 1 || now[0].other) return 'Z didn’t take Swing the other way back';
      return true;
    }],
    ['extra: legs: a leg made twice as long from its menu reaches twice as far from its mount, and half as long, half as far', () => {
      kit.reset();
      const a = hung('landing-leg', -6);
      const b0 = hung('landing-leg', 0);
      const c0 = hung('landing-leg', 6);
      const b = b0.setLength(2);
      const c = c0.setLength(0.5);
      if (!b || !c) return 'a leg would not be made longer or shorter';
      if (b === b0 || !b0.destroyed) return 'made longer, the leg wasn’t made again';
      kit.advance(1.5);
      const ra = reach(a);
      const rb = reach(b);
      const rc = reach(c);
      if (rb < ra * 1.8) return `twice as long, its foot is ${rb.toFixed(2)} m from the mount (${ra.toFixed(2)} m as made)`;
      if (rc > ra * 0.6) return `half as long, its foot is ${rc.toFixed(2)} m from the mount (${ra.toFixed(2)} m as made)`;
      if (b.strut.w !== Math.round(LEG.strut.w * 2) || c.strut.w !== Math.round(LEG.strut.w * 0.5)) return `the struts are ${b.strut.w} and ${c.strut.w} px long (${LEG.strut.w * 2}, ${LEG.strut.w * 0.5})`;
      // (and still on their mounts: the strut put back on the pivot when it was made again)
      for (const l of [b, c]) {
        const p = pivot(l);
        const r = l.strut.pixelToWorld(2, 2);
        if (Math.hypot(p.x - r.x, p.y - r.y) > 0.05) return `a strut ${l.strut.w} px long is ${Math.hypot(p.x - r.x, p.y - r.y).toFixed(2)} m off its pivot`;
        if (!l.deployed) return 'made again, the leg came out folded';
      }
      return true;
    }],
    ['extra: legs: a leg swings down and folds up to the angles set in its menu (and a gear to its own)', () => {
      kit.reset();
      const l = hung('landing-leg', -3);
      const g = hung('landing-gear', 3);
      l.setSwing(30, 45);
      g.setSwing(70, 20);
      kit.advance(1.5);
      for (const [x, down] of [[l, 30], [g, 70]] as const) {
        if (Math.abs(rel(x) + down) > 3) return `${x.def.name} deployed sits ${(-rel(x)).toFixed(1)}° below its mount (set ${down}°)`;
      }
      l.activate();
      g.activate();
      kit.advance(1.5);
      if (l.deployed || g.deployed) return 'F didn’t fold them';
      for (const [x, up] of [[l, 45], [g, 20]] as const) {
        if (Math.abs(rel(x) - up) > 3) return `${x.def.name} folded sits ${rel(x).toFixed(1)}° above its mount (set ${up}°)`;
      }
      // (and kept within what's allowed)
      l.setSwing(500, -40);
      if (l.down !== 120 || l.up !== 0) return `asked for 500° down and -40° up, it was set to ${l.down}° and ${l.up}°`;
      return true;
    }],
    ['extra: legs: swung the other way, a leg’s foot comes down on the other side of its mount, as far out and as far down', () => {
      kit.reset();
      const a = hung('landing-leg', -3);
      const b0 = hung('landing-leg', 3);
      const b = b0.setOtherWay(true);
      if (!b) return 'it would not be made to swing the other way';
      if (!b.other) return 'made again, it doesn’t say it swings the other way';
      kit.advance(1.5);
      const pa = pivot(a);
      const ea = end(a);
      const pb = pivot(b);
      const eb = end(b);
      const ax = ea.x - pa.x;
      const bx = eb.x - pb.x;
      if (ax <= 0.3) return `as made, its foot is ${ax.toFixed(2)} m to the right of the mount (wanted right)`;
      if (bx >= -0.3) return `swung the other way, its foot is ${bx.toFixed(2)} m to the right of the mount (wanted left)`;
      if (Math.abs(ax + bx) > 0.1) return `the feet are ${ax.toFixed(2)} and ${bx.toFixed(2)} m out from their mounts: not mirrored`;
      if (Math.abs((ea.y - pa.y) - (eb.y - pb.y)) > 0.1) return `the feet are ${(ea.y - pa.y).toFixed(2)} and ${(eb.y - pb.y).toFixed(2)} m below their mounts`;
      if (b.strut.flip !== -1) return 'its strut’s picture wasn’t mirrored with it';
      // (and back again)
      const c = b.setOtherWay(false);
      if (!c || c.other) return 'it would not be made to swing its own way again';
      kit.advance(1.5);
      if (end(c).x - pivot(c).x <= 0.3) return 'swung back, its foot isn’t on the right again';
      return true;
    }],
    ['extra: legs: a big fuel tank on two legs made twice as long after they were welded on stays welded and stands upright on them, the legs neither folding nor splaying', () => {
      // (each length a leg can be: built hanging, its legs let swing down, then set on the floor)
      for (const len of [0.5, 2, 3]) {
        kit.reset();
        const tank = kit.spawn('big-fuel-tank', 0, 8);
        tank.setFrozen(true);
        const half = (tank.parts[0].h / 32) / 2;
        const dx = (tank.parts[0].w / 32) / 2 - 0.06;
        const legs0 = [-1, 1].map((s) => kit.spawn('landing-leg', s * dx, 8 - half + 0.12, { flip: s < 0 }) as LandingLeg);
        kit.advance(0.05);
        for (const l of legs0) weld(tank, l, { x: l.mount.x, y: l.mount.y });
        const made = legs0.map((l) => l.setLength(len));
        if (made.some((l) => !l)) return 'a welded leg would not be made longer';
        const legs = made as LandingLeg[];
        for (const l of legs) {
          const welded = C.connectionsOf(l).some((c) => c.kind === 'weld' && c.b && (c.a.entity === tank || c.b.entity === tank));
          if (!welded) return `made ${len} times as long, a leg lost its weld to the tank`;
        }
        kit.advance(1);
        let low = Infinity;
        for (const e of [tank, ...legs]) for (const p of e.parts) for (const [px, py] of [[0, 0], [p.w, 0], [0, p.h], [p.w, p.h]]) low = Math.min(low, p.pixelToWorld(px, py).y);
        const reach = tank.parts[0].y - half - low;
        tank.setFrozen(false);
        for (const e of [tank, ...legs]) {
          e.translate(0, 0.05 - low);
          for (const p of e.parts) p.body.setLinvel({ x: 0, y: 0 }, true);
        }
        const a0 = tank.parts[0].bodyAngle;
        kit.advance(4);
        const a = Math.atan2(Math.sin(tank.parts[0].bodyAngle - a0), Math.cos(tank.parts[0].bodyAngle - a0));
        if (Math.abs(a) > 0.15) return `standing on legs ${len} times as long it tipped to ${a.toFixed(2)} rad`;
        // (they hold the tank's foot as far up as they reached hanging; folded or splayed, far lower)
        const bottom = tank.parts[0].y - half;
        if (bottom < reach * 0.8) return `on legs ${len} times as long the tank's bottom is ${bottom.toFixed(2)} m up (they reach ${reach.toFixed(2)} m: they gave way under it)`;
        for (const l of legs) {
          if (!l.deployed) return 'a leg folded';
          if (Math.abs(Math.abs(rel(l)) - 58) > 12) return `on legs ${len} times as long, a leg stands ${Math.abs(rel(l)).toFixed(1)}° from its mount’s line (58°)`;
          if (!C.connectionsOf(l).some((c) => c.kind === 'weld')) return 'a leg’s weld broke';
        }
      }
      return true;
    }],
    ['extra: legs: saved and loaded, a leg and a gear keep their length, swing angles and direction, the gear’s wheel at the end of its strut', () => {
      kit.reset();
      const l0 = hung('landing-leg', -3);
      l0.setSwing(40, 100);
      const l = l0.setLength(1.5)?.setOtherWay(true);
      const g0 = hung('landing-gear', 3);
      const g = g0.setLength(0.5)?.setOtherWay(true);
      if (!l || !g) return 'they would not be made longer, shorter or the other way';
      g.setSwing(60, 30);
      kit.advance(0.5);
      const s = saveToString(game);
      kit.reset();
      loadFromString(game, s);
      kit.advance(1);
      const legs = game.entities.filter((e): e is LandingLeg => e instanceof LandingLeg);
      const leg = legs.find((e) => e.def.id === 'landing-leg');
      const gear = legs.find((e) => e.def.id === 'landing-gear');
      if (!leg || !gear) return 'they weren’t loaded';
      const want: [LandingLeg, number, number, number][] = [[leg, 1.5, 40, 100], [gear, 0.5, 60, 30]];
      for (const [e, len, down, up] of want) {
        const t = e.settings;
        if (t.len !== len || t.down !== down || t.up !== up || !t.other) return `${e.def.name} loaded as ${JSON.stringify(t)} (length ${len}, ${down}° down, ${up}° up, the other way)`;
        if (e.strut.w !== Math.round(LEG.strut.w * len)) return `${e.def.name}'s strut loaded ${e.strut.w} px long`;
        if (Math.abs(rel(e) - down) > 3) return `${e.def.name} loaded deployed ${rel(e).toFixed(1)}° from its mount (${down}° down, the other way)`;
      }
      const w = gear.wheel;
      if (!w) return 'the gear came without its wheel';
      const foot = end(gear);
      if (Math.hypot(foot.x - w.x, foot.y - w.y) > 0.05) return `the gear's wheel is ${Math.hypot(foot.x - w.x, foot.y - w.y).toFixed(2)} m from the end of its strut`;
      return true;
    }],
    ['extra: legs: a leg and a gear left alone are as they always were: the strut the size drawn, the angles the old constants, no config saved', () => {
      kit.reset();
      const l = hung('landing-leg', -3);
      const g = hung('landing-gear', 3);
      for (const [e, wheel] of [[l, false], [g, true]] as const) {
        const d = legDefaults(wheel);
        const a = wheel ? LEG_ANGLES.gear : LEG_ANGLES.leg;
        if (d.down !== -a.down || d.up !== a.up || d.len !== 1 || d.other) return `${e.def.name}'s defaults are ${JSON.stringify(d)}`;
        const t = e.settings;
        if (t.len !== 1 || t.down !== -a.down || t.up !== a.up || t.other) return `${e.def.name} came as ${JSON.stringify(t)}`;
        if (e.config !== undefined) return `${e.def.name} has a config (${JSON.stringify(e.config)}) left alone`;
        if (e.strut.w !== LEG.strut.w || e.strut.h !== LEG.strut.h + (wheel ? 0 : 4)) return `${e.def.name}'s strut is ${e.strut.w} x ${e.strut.h} px`;
        if (e.strut.flip !== e.mount.flip) return `${e.def.name}'s strut faces the other way to its mount`;
      }
      kit.advance(1.5);
      for (const [e, a] of [[l, LEG_ANGLES.leg], [g, LEG_ANGLES.gear]] as const) {
        if (Math.abs(rel(e) - a.down) > 3) return `${e.def.name} deployed sits at ${rel(e).toFixed(1)}° (${a.down}°)`;
      }
      l.activate();
      g.activate();
      kit.advance(1.5);
      for (const [e, a] of [[l, LEG_ANGLES.leg], [g, LEG_ANGLES.gear]] as const) {
        if (Math.abs(rel(e) - a.up) > 3) return `${e.def.name} folded sits at ${rel(e).toFixed(1)}° (${a.up}°)`;
      }
      return true;
    }],
  ];
}
