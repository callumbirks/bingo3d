import * as THREE from 'three';

export const BALL_R = 0.1;

/**
 * Physics tuning. The scene is about 5x real size (20cm balls), so gravity is scaled up
 * to make the balls fall and tumble at the speed real ones would.
 */
export const PHYS = {
  // Tuned with scripts/cage-bench.ts: slow enough that balls never get pinned to the wall
  // (centrifuging), bouncy like real plastic balls, with tall paddles to lift and throw them.
  gravity: 25,
  wallFriction: 0.3,
  wallRestitution: 0.7,
  ballFriction: 0.15,
  ballRestitution: 0.8,
  finHeight: 0.3,
};

/** Octagonal drum, axis along world X. */
export const CAGE = {
  axisY: 1.7,
  apothem: 0.9, // centre -> inner face distance
  length: 1.4, // inner length along X
  wall: 0.12, // collider thickness
  hole: 0.33, // square door opening (~1.65 ball diameters)
  sides: 12,
  maxOmega: 3.5, // rad/s while spinning (~0.56 turns/s)
};

/** Ramp from under the door down to the presentation tray (towards +Z / camera). */
export const CHUTE = {
  topZ: -0.42,
  topY: 0.5,
  endZ: 1.55,
  endY: 0.17,
  halfW: 0.2,
  wallH: 0.12,
};

export const RACK = {
  x0: 0.55,
  dx: 0.235,
  y: 0.178,
  z: 1.42,
  slots: 6,
};

export const REVEAL_SPOT = new THREE.Vector3(0, 1.02, 1.95);

export const CAM_WIDE = {
  pos: new THREE.Vector3(2.4, 2.45, 5.7),
  target: new THREE.Vector3(0.45, 1.36, 0.35),
};
export const CAM_CLOSE = {
  pos: new THREE.Vector3(0.0, 1.12, 3.05),
  target: REVEAL_SPOT.clone().add(new THREE.Vector3(0, -0.13, 0)),
};
