import type { Test, TestCtx } from './types';
import type { Prop } from '../../entities/Prop';
import { getItem } from '../../catalog/items';
import { saveToString, loadFromString } from '../../world/SaveLoad';

/** Things made bigger and smaller that have no picture drawn for each size (ItemDef.scaled, entities/Prop). */
export default function tests({ game, kit, controls }: TestCtx): Test[] {
  const IDS = ['chair', 'table', 'tire', 'ball', 'buoyancy-tube', 'armour-plate', 'ramp', 'rocket-pad', 'fin', 'wing', 'heat-shield', 'fuel-tank', 'big-fuel-tank'];
  return [
    ['extra: resizing: furniture, a tyre, a ball, armour plate, a ramp, a fin, a wing, a heat shield and fuel tanks can be made any size (0.5.1: none of them), their weight by their area; saved and loaded, they are that size still', () => {
      kit.reset();
      const made: [string, number, number][] = [];
      for (const [i, id] of IDS.entries()) {
        const def = getItem(id);
        if (!def) return `no ${id}`;
        if (!def.resizable) return `${def.name} can't be resized`;
        const x = -60 + i * 9;
        const a = kit.spawn(id, x, 6) as Prop;
        const b = controls.setSize(kit.spawn(id, x + 4, 12), a.main.w * 2, a.main.h * 2) as Prop | null;
        if (!b) return `${def.name} would not be made twice the size`;
        if (b.main.w !== a.main.w * 2 || b.main.h !== a.main.h * 2) return `${def.name} twice the size is ${b.main.w} x ${b.main.h} px, from ${a.main.w} x ${a.main.h}`;
        const k = b.main.mass / a.main.mass;
        if (k < 3.6 || k > 4.4) return `${def.name} twice the size weighs ${k.toFixed(2)} times as much (4)`;
        if (b.main.colliders.length !== a.main.colliders.length) return `${def.name} twice the size has ${b.main.colliders.length} shapes, not ${a.main.colliders.length}`;
        made.push([id, b.main.w, b.main.h]);
        const small = controls.setSize(a, Math.round(a.main.w * 0.5), Math.round(a.main.h * 0.5)) as Prop | null;
        if (!small) return `${def.name} would not be made half the size`;
        game.remove(small);
      }
      kit.advance(1.5);
      for (const e of game.entities) for (const p of e.parts) if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.y < -2) return `${e.def.name} twice the size ended at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}`;
      const s = saveToString(game);
      kit.reset();
      loadFromString(game, s);
      kit.advance(0.1);
      for (const [id, w, h] of made) {
        const e = game.entities.find((q) => q.def.id === id) as Prop | undefined;
        if (!e) return `${id} wasn't loaded`;
        if (e.main.w !== w || e.main.h !== h) return `${id} loaded ${e.main.w} x ${e.main.h} px, saved ${w} x ${h}`;
      }
      return true;
    }],
    ['extra: resizing: a tyre stays round whatever size is asked of it; a fuel tank twice the size each way holds four times the fuel; Reset size makes each its own size again', () => {
      kit.reset();
      const t0 = kit.spawn('tire', -4, 3) as Prop;
      const d = t0.main.w;
      const t = controls.setSize(t0, d * 3, d * 1.5) as Prop | null;
      if (!t) return 'the tyre would not resize';
      if (t.main.w !== t.main.h) return `a tyre asked to be ${d * 3} x ${d * 1.5} px came out ${t.main.w} x ${t.main.h}: not round`;
      if (t.main.w !== Math.round(d * 1.5)) return `the tyre came out ${t.main.w} px across (${Math.round(d * 1.5)})`;
      // (and its shape with its picture: as far out from its middle as that is)
      const r = t.main.reach * 32;
      if (Math.abs(r - t.main.w / 2) > 0.6) return `the tyre ${t.main.w} px across has a shape ${(r * 2).toFixed(1)} px across`;
      const a = kit.spawn('fuel-tank', 4, 3) as Prop & { capacity: number; fuel: number };
      const cap = a.capacity;
      const b = controls.setSize(a, a.main.w * 2, a.main.h * 2) as (Prop & { capacity: number; fuel: number }) | null;
      if (!b) return 'the fuel tank would not resize';
      if (Math.abs(b.capacity / cap - 4) > 0.05) return `a fuel tank twice the size holds ${b.capacity.toFixed(0)} kg, from ${cap.toFixed(0)}`;
      const back = controls.setSize(b) as (Prop & { capacity: number }) | null;
      if (!back || back.capacity !== cap || back.main.w * 2 !== b.main.w) return `Reset size left the tank ${back?.main.w} px wide holding ${back?.capacity}`;
      return true;
    }],
  ];
}
