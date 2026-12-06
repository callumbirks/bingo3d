// Headless benchmark of how well the cage tumbles the balls.
//   npx tsx scripts/cage-bench.ts '{"gravity":25,"maxOmega":4.2}'
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { BALL_R, CAGE, PHYS } from '../src/constants';

const over = JSON.parse(process.argv[2] || '{}');
for (const k of Object.keys(over)) {
  if (k in PHYS) (PHYS as Record<string, number>)[k] = over[k];
  if (k in CAGE) (CAGE as Record<string, number>)[k] = over[k];
}
await RAPIER.init();
const { Cage } = await import('../src/cage');
const { createBallBody } = await import('../src/balls');

const world = new RAPIER.World({ x: 0, y: -PHYS.gravity, z: 0 });
world.timestep = 1 / 120;
world.numSolverIterations = 8;
const cage = new Cage(world, new THREE.Scene());
console.log('spawn points available:', Cage.spawnPoints(500, BALL_R).length);
const balls = Cage.spawnPoints(Number(over.balls ?? 75), BALL_R).map((p) => createBallBody(world, p));
const step = (secs: number, f?: () => void) => {
  for (let i = 0; i < secs * 120; i++) { cage.step(1 / 120); world.step(); f?.(); }
};
step(1.5); // settle
cage.spin();
const bottom = CAGE.axisY - CAGE.apothem;
let n = 0, h = 0, above = 0, fast = 0, top = 0, air = 0;
let t = 0;
step(4, () => {
  t += 1 / 120;
  if (t < 2) return; // reach steady state first
  for (const b of balls) {
    const p = b.translation(), v = b.linvel();
    const hh = (p.y - bottom) / (2 * CAGE.apothem);
    h += hh; n++;
    if (hh > 0.5) above++;
    if (hh > 0.8) top++;
    if (Math.hypot(v.x, v.y, v.z) > 1.5) fast++;
    // airborne = no active contact with anything
    const c = b.collider(0);
    let touching = false;
    world.contactPairsWith(c, (other) => {
      if (touching) return;
      world.contactPair(c, other, (m) => { if (m.numContacts() > 0) touching = true; });
    });
    if (!touching) air++;
  }
});
console.log(JSON.stringify({ ...over, meanHeight: +(h / n).toFixed(3), aboveAxis: +(above / n).toFixed(3), nearTop: +(top / n).toFixed(3), moving: +(fast / n).toFixed(3), airborne: +(air / n).toFixed(3) }));

// Natural door drops: park door-down, open, time until a ball falls out (no helpers, cap 5s).
if (over.draws) {
  const waits: number[] = [];
  let live = [...balls];
  for (let d = 0; d < Number(over.draws); d++) {
    cage.spin();
    step(2.5);
    cage.park();
    let guard = 0;
    while (!cage.parked && guard++ < 1200) step(1 / 120);
    step(0.5);
    cage.setDoor(true);
    let t = 0, out: RAPIER.RigidBody | null = null;
    while (t < 5 && !out) {
      step(1 / 120);
      t += 1 / 120;
      if (t > 0.6) cage.rock(true);
      out = live.find((b) => cage.toLocal(b.translation()).y < -CAGE.apothem - CAGE.wall - BALL_R) ?? null;
    }
    cage.setDoor(false);
    cage.rock(false);
    step(0.4);
    if (out) { world.removeRigidBody(out); live = live.filter((b) => b !== out); }
    waits.push(out ? +t.toFixed(2) : 99);
  }
  console.log('door waits', JSON.stringify(waits), 'median', [...waits].sort((a, b) => a - b)[waits.length >> 1]);
}
