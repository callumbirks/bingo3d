import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { BALL_R, PHYS } from './constants';
import { ballColor, letterFor, type Mode } from './bingo';

/** Collision groups: (membership << 16) | filter. Balls are group 2; a "ghost" only touches the world. */
export const GROUP_BALL = (0x0002 << 16) | 0xffff;
export const GROUP_GHOST = (0x0004 << 16) | 0x0001;

export interface Ball {
  n: number;
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody | null;
  prevVel: THREE.Vector3;
}

const UNDERLINE = new Set([6, 9, 16, 18, 19, 61, 66, 68, 81, 86, 89, 91]);
const geometry = new THREE.SphereGeometry(BALL_R, 32, 20);

export function makeBallTexture(mode: Mode, n: number, maxAniso: number, hiRes = false): THREE.CanvasTexture {
  const W = 1024, Hh = 512;
  const scale = hiRes ? 2 : 0.5;
  const c = document.createElement('canvas');
  c.width = W * scale;
  c.height = Hh * scale;
  const g = c.getContext('2d')!;
  g.scale(scale, scale);
  const base = ballColor(mode, n);
  g.fillStyle = base;
  g.fillRect(0, 0, W, Hh);
  // subtle equator stripe for the "N" (white) balls so they still read as coloured
  if (base === '#f4f1ea') {
    g.fillStyle = '#d9d2c3';
    g.fillRect(0, Hh / 2 - 6, W, 12);
  }
  const pxPerRad = Hh / Math.PI;
  const R = 122;
  for (const cx of [W * 0.25, W * 0.75]) {
    // circle pre-distorted for the equirectangular mapping so it looks round on the sphere
    g.beginPath();
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const dy = R * Math.cos(a);
      const lat = dy / pxPerRad;
      const x = cx + (R * Math.sin(a)) / Math.cos(lat);
      if (i === 0) g.moveTo(x, Hh / 2 + dy);
      else g.lineTo(x, Hh / 2 + dy);
    }
    g.closePath();
    g.fillStyle = '#ffffff';
    g.fill();
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(0,0,0,0.12)';
    g.stroke();

    g.fillStyle = '#121212';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const letter = letterFor(mode, n);
    const numY = letter ? Hh / 2 + 22 : Hh / 2 + 4;
    if (letter) {
      g.font = '900 46px "Arial Black", "Segoe UI Black", Impact, sans-serif';
      g.fillText(letter, cx, Hh / 2 - 66);
    }
    const s = String(n);
    g.font = `900 ${s.length > 1 ? 112 : 124}px "Arial Black", "Segoe UI Black", Impact, sans-serif`;
    g.fillText(s, cx, numY);
    if (UNDERLINE.has(n)) {
      g.fillRect(cx - 34, numY + 54, 68, 9);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

export function createBallMesh(mode: Mode, n: number, maxAniso: number): THREE.Mesh {
  const mat = new THREE.MeshPhysicalMaterial({
    map: makeBallTexture(mode, n, maxAniso),
    roughness: 0.22,
    clearcoat: 1,
    clearcoatRoughness: 0.08,
  });
  const mesh = new THREE.Mesh(geometry, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function createBallBody(world: RAPIER.World, pos: THREE.Vector3): RAPIER.RigidBody {
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setLinearDamping(0.05)
      .setAngularDamping(0.25),
  );
  world.createCollider(
    RAPIER.ColliderDesc.ball(BALL_R).setDensity(1).setFriction(PHYS.ballFriction).setRestitution(PHYS.ballRestitution).setCollisionGroups(GROUP_BALL),
    body,
  );
  return body;
}

/** Swap a ball's texture (hi-res for the close-up reveal, low-res otherwise). */
export function setBallTextureRes(ball: Ball, mode: Mode, maxAniso: number, hiRes: boolean) {
  const mat = ball.mesh.material as THREE.MeshPhysicalMaterial;
  mat.map?.dispose();
  mat.map = makeBallTexture(mode, ball.n, maxAniso, hiRes);
  mat.needsUpdate = true;
}

export function disposeBall(ball: Ball) {
  const mat = ball.mesh.material as THREE.MeshPhysicalMaterial;
  mat.map?.dispose();
  mat.dispose();
  ball.mesh.removeFromParent();
}
