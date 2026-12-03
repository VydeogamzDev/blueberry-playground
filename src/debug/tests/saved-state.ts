import type { Test, TestCtx } from './types';
import type { Entity } from '../../world/Entity';
import type { Human } from '../../entities/Human';
import type { HeatSeekerPod } from '../../entities/Combat';
import type { Tank } from '../../entities/Tank';
import type { StunGun } from '../../entities/StunGun';
import type { EmpGenerator } from '../../entities/Emp';
import type { EjectionSeat } from '../../entities/Crew';
import type { FirstAidKit, Defibrillator } from '../../entities/Medical';
import type { Radar } from '../../entities/Radar';
import type { Canopy } from '../../entities/Rocketry';
import type { Sensor } from '../../entities/Sensors';
import type { Flintlock } from '../../entities/MoreGuns';
import type { Syringe } from '../../entities/Syringe';
import type { Nuke } from '../../entities/Nuke';
import type { Explosive } from '../../entities/Explosive';
import type { Firearm } from '../../entities/Firearm';
import { LauncherRound } from '../../entities/Grenades';
import { Bolt } from '../../entities/Crossbow';
import { Rocket } from '../../entities/RPG';
import { Missile } from '../../entities/Missiles';
import { saveToString, loadFromString } from '../../world/SaveLoad';

/** State kept through a save and a load (serializeExtra / restoreExtra): timers, things under way, numbers from a save edited by hand. */
export default function tests({ game, kit, human, arm }: TestCtx): Test[] {
  const reload = () => loadFromString(game, saveToString(game));
  /** The one (still there) made from `id`: after a load everything is made anew. */
  const one = <T extends Entity>(id: string) => game.entities.find((e) => e.def.id === id && !e.destroyed) as T | undefined;
  /** Counts the plays of a sound while `fn` runs. */
  const plays = (id: string, fn: () => void): number => {
    let n = 0;
    const play = game.sound.play.bind(game.sound);
    game.sound.play = ((k: string, o?: unknown) => {
      if (k === id) n++;
      return play(k, o as never);
    }) as typeof game.sound.play;
    try {
      fn();
    } finally {
      game.sound.play = play;
    }
    return n;
  };
  return [
    ['extra: saved: a heat-seeker pod\'s, a tank\'s and a stun gun\'s reload carry on after a load (no free shot, no fresh wait)', () => {
      kit.reset();
      const pod = kit.spawn('heat-seeker-pod', -20, 1.5) as HeatSeekerPod;
      const tank = kit.spawn('tank', 10, 0.6) as Tank;
      const stun = kit.spawn('stun-gun', -30, 0.3) as StunGun;
      kit.advance(1);
      pod.parts[0].setFrozen(true);
      const m = pod.fire();
      if (!m) return 'the pod didn’t fire';
      game.remove(m);
      tank.fire();
      if (tank.shots !== 1) return 'the tank didn’t fire';
      stun.fire();
      const full = stun.charge;
      if (!(full > 0)) return 'the stun gun didn’t fire';
      kit.advance(0.8);
      const left = stun.charge;
      reload();
      const pod2 = one<HeatSeekerPod>('heat-seeker-pod');
      const tank2 = one<Tank>('tank');
      const stun2 = one<StunGun>('stun-gun');
      if (!pod2 || !tank2 || !stun2) return 'something didn’t come back';
      // (read fresh: the steps change it where the type checker can't see)
      const rounds = () => pod2.rounds;
      if (rounds() !== 1) return `the pod came back with ${rounds()} missiles`;
      kit.advance(0.1);
      if (rounds() !== 1) return 'loaded, the pod had its next missile at once (4 s to go)';
      tank2.fire();
      if (tank2.shots) return 'loaded mid-reload, the tank fired again at once';
      if (Math.abs(stun2.charge - left) > 0.15) return `a stun gun with ${left.toFixed(2)} s of charging left came back with ${stun2.charge.toFixed(2)} s (of ${full.toFixed(2)})`;
      kit.advance(3.5);
      if (rounds() !== 2) return 'the pod never loaded its next missile';
      return true;
    }],
    ['extra: saved: an EMP generator still recharging after a load can’t go off again at once, and does once it has recharged', () => {
      kit.reset();
      const emp = kit.spawn('emp-generator', 0, 0.3) as EmpGenerator;
      kit.advance(0.3);
      emp.blast();
      if (emp.blasts !== 1) return 'it didn’t go off';
      kit.advance(0.5);
      reload();
      const e2 = one<EmpGenerator>('emp-generator');
      if (!e2) return 'it didn’t come back';
      e2.blast();
      if (e2.blasts) return 'loaded while recharging, it went off again at once';
      kit.advance(2);
      e2.blast();
      if (e2.blasts !== 1) return 'it never recharged after the load';
      return true;
    }],
    ['extra: saved: an ejection seat loaded mid-ejection still lets its pilot go', () => {
      kit.reset();
      const seat = kit.spawn('ejection-seat', 0, 0.75) as EjectionSeat;
      const h = human(-2) as Human;
      kit.advance(0.5);
      seat.takeIn(h, seat.main.pixelToWorld(9, 12));
      if (seat.pilot !== h) return 'they didn’t sit in the seat';
      seat.eject();
      kit.advance(0.15);
      reload();
      const s2 = one<EjectionSeat>('ejection-seat');
      if (!s2 || !s2.fired) return 'the fired seat didn’t come back fired';
      if (!s2.pilot) return 'setup: after the load the pilot isn’t back in the seat';
      kit.advance(2);
      if (s2.pilot) return 'loaded mid-ejection, the pilot is still strapped into the fired seat 2 s on';
      return true;
    }],
    ['extra: saved: a first aid kit saved while it sees to someone doesn’t lose that use', () => {
      kit.reset();
      const h = human(0) as Human;
      kit.advance(0.5);
      const k = arm(h, 'first-aid-kit') as unknown as FirstAidKit | undefined;
      if (!k) return 'setup: they didn’t take the kit';
      k.activate();
      if (!k.busy || k.uses !== 2) return `setup: in their hand, Use didn’t start on them (busy ${k.busy}, ${k.uses} uses)`;
      reload();
      const k2 = one<FirstAidKit>('first-aid-kit');
      if (!k2) return 'the kit didn’t come back';
      if (k2.uses !== 3) return `saved part way through its first use, it came back with ${k2.uses} uses`;
      return true;
    }],
    ['extra: saved: a radar that lost sight of its lock keeps where it last saw it through a load', () => {
      kit.reset();
      const radar = kit.spawn('radar', 0, 2.3) as Radar;
      const box = kit.spawn('metal-box', 20, 0.4);
      kit.advance(0.3);
      radar.lock = box;
      radar.lostT = 1;
      (radar as unknown as { lastAt: { x: number; y: number } }).lastAt = { x: 15, y: 3 };
      reload();
      const r2 = one<Radar>('radar');
      if (!r2 || !r2.lock || r2.lock.def.id !== 'metal-box') return 'the lock didn’t come back';
      const at = r2.lockPoint();
      if (!at || Math.hypot(at.x - 15, at.y - 3) > 0.01) return `it last saw it at (15, 3), and after the load it guides to (${at?.x.toFixed(1)}, ${at?.y.toFixed(1)})`;
      return true;
    }],
    ['extra: saved: a torn canopy loads torn without tearing again (no snap, no shreds); a cut one keeps how long it has drifted', () => {
      kit.reset();
      const c = kit.spawn('parachute-canopy', 0, 1) as Canopy;
      kit.advance(0.2);
      c.tear();
      c.cut = true;
      kit.advance(1.5);
      const save = saveToString(game);
      const snaps = plays('machine/rope_snap', () => loadFromString(game, save));
      const c2 = one<Canopy>('parachute-canopy');
      if (!c2) return 'the canopy didn’t come back';
      if (!c2.torn || !c2.cut) return `it came back torn ${c2.torn}, cut ${c2.cut}`;
      if (snaps) return `loaded, it tore again (${snaps} snaps)`;
      const t = (c2 as unknown as { cutT: number }).cutT;
      if (!(t >= 0.9)) return `cut away 1.5 s before, it came back as cut ${t.toFixed(2)} s ago`;
      return true;
    }],
    ['extra: saved: rounds loaded just out of a crossbow, an RPG, a grenade launcher and a heat-seeker pod still pass through what fired them', () => {
      kit.reset();
      const ids = ['crossbow', 'rpg', 'grenade-launcher'];
      const guns = ids.map((id, i) => kit.spawn(id, -40 + i * 20, 0.3) as Firearm);
      // (held up in the air: lying on the floor, its missile touches that as it leaves and goes off)
      const pod = kit.spawn('heat-seeker-pod', 20, 4) as HeatSeekerPod;
      pod.parts[0].setFrozen(true);
      kit.advance(1);
      for (const g of guns) g.fire();
      if (!pod.fire()) return 'the pod didn’t fire';
      kit.advance(0.02);
      reload();
      const rounds: [string, Entity | undefined][] = [
        ['crossbow', game.entities.find((e) => e instanceof Bolt && e.state === 'flying')],
        ['rpg', game.entities.find((e) => e instanceof Rocket)],
        ['grenade-launcher', game.entities.find((e) => e instanceof LauncherRound)],
        ['heat-seeker-pod', game.entities.find((e) => e instanceof Missile)],
      ];
      for (const [id, r] of rounds) {
        const from = one(id);
        if (!r || r.destroyed || !from) return `the ${id}’s round (or the ${id}) didn’t come back`;
        const nc = r.parts[0].noCollide;
        if (!from.parts.some((q) => nc?.has(q))) return `loaded 0.02 s out, the ${id}’s round can hit the ${id}`;
      }
      return true;
    }],
    ['extra: saved: a g-meter keeps the most it has read; a flintlock past ramming its ball doesn’t ram it again (with the sound) after a load', () => {
      kit.reset();
      const gm = kit.spawn('g-meter', 0, 0.3) as Sensor;
      const fl = kit.spawn('flintlock', 4, 0.3) as Flintlock;
      kit.advance(0.3);
      gm.peak = 7.3;
      fl.loaded = false;
      fl.reload = 1;
      kit.advance(0.1);
      const save = saveToString(game);
      const rams = plays('gun/shell_in', () => {
        loadFromString(game, save);
        kit.advance(0.2);
      });
      const gm2 = one<Sensor>('g-meter');
      if (!gm2 || Math.abs(gm2.peak - 7.3) > 0.05) return `a g-meter that read 7.3 g at most came back with ${gm2?.peak.toFixed(1)} g`;
      if (rams) return `the flintlock rammed its ball again after the load (${rams} times)`;
      return true;
    }],
    ['extra: saved: numbers edited by hand into a save (Infinity) are kept in bounds: a nuke\'s and a grenade\'s timer, a syringe\'s fill, a kit\'s uses, a defibrillator\'s charge', () => {
      kit.reset();
      const n = kit.spawn('nuke', -10, 0.4) as Nuke;
      const g = kit.spawn('grenade', -4, 0.3) as Explosive;
      kit.spawn('syringe-life', 0, 0.3);
      kit.spawn('first-aid-kit', 4, 0.3);
      const d = kit.spawn('defibrillator', 8, 0.3) as Defibrillator;
      kit.advance(0.3);
      n.activate();
      g.activate();
      d.activate();
      kit.advance(0.05);
      const huge = (s: string, key: string) => s.replace(new RegExp(`"${key}":[-0-9.e+]+`, 'g'), `"${key}":1e999`);
      let save = saveToString(game);
      for (const key of ['timer', 'countdown', 'fill', 'uses', 'charge']) save = huge(save, key);
      if (!save.includes('"timer":1e999') || !save.includes('"charge":1e999')) return 'setup: the save has no timer or charge to edit';
      loadFromString(game, save);
      const n2 = one<Nuke>('nuke');
      const g2 = one<Explosive>('grenade');
      const s2 = one<Syringe>('syringe-life');
      const k2 = one<FirstAidKit>('first-aid-kit');
      const d2 = one<Defibrillator>('defibrillator');
      if (!n2 || !g2 || !s2 || !k2 || !d2) return 'something didn’t come back';
      if (!Number.isFinite(n2.timer) || !Number.isFinite(n2.countdown)) return `the nuke came back with timer ${n2.timer}, countdown ${n2.countdown}`;
      if (!Number.isFinite(g2.timer) || g2.timer > 5) return `the grenade came back with timer ${g2.timer}`;
      if (!(s2.fill >= 0 && s2.fill <= 1)) return `the syringe came back ${s2.fill} full`;
      if (!(k2.uses >= 0 && k2.uses <= 3)) return `the kit came back with ${k2.uses} uses`;
      const ct = (d2 as unknown as { chargeT: number }).chargeT;
      if (!Number.isFinite(ct)) return `the defibrillator came back with ${ct} s of charging left`;
      return true;
    }],
  ];
}
