import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { CAGE, PHYS } from './constants';

const { apothem: A, length: L, wall: T, hole: H, sides: N } = CAGE;
const FACE = 2 * A * Math.tan(Math.PI / N); // inner face width
const CORNER_R = A / Math.cos(Math.PI / N);
const TAU = Math.PI * 2;

const X_AXIS = new THREE.Vector3(1, 0, 0);
const qx = (angle: number) => new THREE.Quaternion().setFromAxisAngle(X_AXIS, angle);

/** Point on face i (angle θ) at axial x, tangential offset u, radial depth r (from centre). */
function facePoint(theta: number, x: number, u: number, r = A): THREE.Vector3 {
  return new THREE.Vector3(x, -r, u).applyQuaternion(qx(theta));
}

type Motion = 'hold' | 'spin' | 'park' | 'rock';

/**
 * A rotating octagonal wire drum. Physically it is a kinematic Rapier body made of
 * thick box walls, internal lifting fins and a funnel ("hopper") around a door on face 0.
 * When angle ≡ 0 (mod 2π) the door faces straight down.
 */
export class Cage {
  readonly body: RAPIER.RigidBody;
  readonly door: RAPIER.Collider;
  readonly group = new THREE.Group(); // rotates with the drum
  private doorPivot = new THREE.Group();
  private doorOpenK = 0;
  private doorTarget = 0;

  angle = 0;
  omega = 0;
  private motion: Motion = 'hold';
  private parkTarget = 0;
  private parkAlpha = 0;
  private rockT = 0;
  private rockBase = 0;
  private rockAmp = 0;
  private rockTarget = 0;

  constructor(world: RAPIER.World, scene: THREE.Scene) {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, CAGE.axisY, 0),
    );
    const mat = (d: RAPIER.ColliderDesc) => d.setFriction(PHYS.wallFriction).setRestitution(PHYS.wallRestitution);
    const box = (hx: number, hy: number, hz: number, pos: THREE.Vector3, q: THREE.Quaternion) =>
      world.createCollider(
        mat(RAPIER.ColliderDesc.cuboid(hx, hy, hz))
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
        this.body,
      );

    const halfU = (A + T) * Math.tan(Math.PI / N) + 0.01; // overlap corners
    let door: RAPIER.Collider | null = null;
    for (let i = 0; i < N; i++) {
      const th = (i * TAU) / N;
      const q = qx(th);
      if (i !== 0) {
        box(L / 2 + T, T / 2, halfU, facePoint(th, 0, 0, A + T / 2), q);
        continue;
      }
      // Face 0 with a square hole, split into 4 pieces + a removable door.
      const hx = (L / 2 + T - H / 2) / 2;
      box(hx, T / 2, halfU, facePoint(th, -(H / 2 + hx), 0, A + T / 2), q);
      box(hx, T / 2, halfU, facePoint(th, H / 2 + hx, 0, A + T / 2), q);
      const hz = (halfU - H / 2) / 2;
      box(H / 2, T / 2, hz, facePoint(th, 0, -(H / 2 + hz), A + T / 2), q);
      box(H / 2, T / 2, hz, facePoint(th, 0, H / 2 + hz, A + T / 2), q);
      door = box(H / 2, T / 2, H / 2, facePoint(th, 0, 0, A + T / 2), q);
    }
    this.door = door!;

    // Lifting fins along each inner corner (they make the balls tumble rather than slide).
    const finH = PHYS.finHeight;
    const fins: number[] = [];
    for (let i = 1; i < N - 1; i++) {
      // (no fins on the two corners beside the door, or they'd dam balls away from it)
      const th = ((i + 0.5) * TAU) / N;
      fins.push(th);
      box(L / 2, finH / 2, 0.012, facePoint(th, 0, 0, CORNER_R - finH / 2 + 0.01), qx(th));
    }

    // End caps (cylinders so the static chute below never overlaps them).
    for (const s of [-1, 1]) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
      world.createCollider(
        mat(RAPIER.ColliderDesc.cylinder(T / 2, A + T))
          .setTranslation(s * (L / 2 + T / 2), 0, 0)
          .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
        this.body,
      );
    }

    // Hopper ramps on face 0 so balls funnel into the door when parked door-down.
    // Each one is a wedge whose top is a ramp from the door edge up to the next corner of the
    // drum, and whose sides lie exactly in the neighbouring faces, so there are no ledges.
    const phiTop = (1.5 * TAU) / N;
    const yTop = -CORNER_R * Math.cos(phiTop);
    const zTop = CORNER_R * Math.sin(phiTop);
    const zBot = FACE / 2;
    const x0 = H / 2 + 0.008;
    const x1 = L / 2 + 0.02;
    const hopper: THREE.Vector3[][] = [];
    for (const s of [-1, 1]) {
      const top = [
        new THREE.Vector3(s * x0, -A, -zBot),
        new THREE.Vector3(s * x0, -A, zBot),
        new THREE.Vector3(s * x1, yTop, zTop),
        new THREE.Vector3(s * x1, yTop, -zTop),
      ];
      const pts = [...top, new THREE.Vector3(s * x1, -A, zBot), new THREE.Vector3(s * x1, -A, -zBot),
        new THREE.Vector3(s * x0, -A - 0.03, 0)];
      const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(pts.flatMap((p) => [p.x, p.y, p.z])));
      if (desc) world.createCollider(mat(desc), this.body);
      hopper.push(top);
    }

    this.buildVisual(hopper, fins);
    this.group.position.set(0, CAGE.axisY, 0);
    scene.add(this.group);
  }

  // ---------------------------------------------------------------- visuals

  private buildVisual(hopper: THREE.Vector3[][], fins: number[]) {
    const chrome = new THREE.MeshStandardMaterial({ color: 0xe8e8ee, metalness: 1, roughness: 0.16 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xd9a940, metalness: 1, roughness: 0.28 });
    const segs: { a: THREE.Vector3; b: THREE.Vector3; r: number; brass?: boolean }[] = [];
    const seg = (a: THREE.Vector3, b: THREE.Vector3, r: number, isBrass = false) => segs.push({ a, b, r, brass: isBrass });

    const wire = 0.011, bar = 0.02;
    const rings = [-L / 2, -0.45, -0.2, 0.2, 0.45, L / 2];
    for (let i = 0; i < N; i++) {
      const th = (i * TAU) / N;
      // longitudinal wires
      for (const k of [-0.5, -1 / 6, 1 / 6]) {
        const u = k * FACE;
        const r = k === -0.5 ? bar : wire;
        if (i === 0 && Math.abs(u) < H / 2) {
          seg(facePoint(th, -L / 2, u), facePoint(th, -H / 2, u), r);
          seg(facePoint(th, H / 2, u), facePoint(th, L / 2, u), r);
        } else seg(facePoint(th, -L / 2, u), facePoint(th, L / 2, u), r);
      }
      // ring segments
      for (const x of rings) {
        seg(facePoint(th, x, -FACE / 2), facePoint(th, x, FACE / 2), Math.abs(x) === L / 2 ? bar : wire);
      }
    }
    // End-cap spokes + hubs
    for (const s of [-1, 1]) {
      for (let i = 0; i < N; i++) {
        const th = ((i + 0.5) * TAU) / N;
        seg(new THREE.Vector3(s * L / 2, 0, 0), facePoint(th, s * L / 2, 0, CORNER_R), bar, true);
      }
    }
    // Lifting paddles: a brass ladder along each corner (matches the fin colliders)
    const finIn = CORNER_R - PHYS.finHeight;
    for (const th of fins) {
      seg(facePoint(th, -L / 2, 0, finIn), facePoint(th, L / 2, 0, finIn), bar, true);
      for (let k = 0; k <= 6; k++) {
        const x = -L / 2 + (k * L) / 6;
        seg(facePoint(th, x, 0, finIn), facePoint(th, x, 0, CORNER_R), wire * 1.3, true);
      }
    }
    // Door frame
    const df = (x: number, u: number) => facePoint(0, x, u);
    seg(df(-H / 2, -H / 2), df(H / 2, -H / 2), bar, true);
    seg(df(-H / 2, H / 2), df(H / 2, H / 2), bar, true);
    seg(df(-H / 2, -H / 2), df(-H / 2, H / 2), bar, true);
    seg(df(H / 2, -H / 2), df(H / 2, H / 2), bar, true);

    const cyl = new THREE.CylinderGeometry(1, 1, 1, 10, 1);
    for (const isBrass of [false, true]) {
      const list = segs.filter((s) => !!s.brass === isBrass);
      const mesh = new THREE.InstancedMesh(cyl, isBrass ? brass : chrome, list.length);
      const m = new THREE.Matrix4();
      const up = new THREE.Vector3(0, 1, 0);
      list.forEach((s, idx) => {
        const dir = s.b.clone().sub(s.a);
        const len = dir.length();
        const q = new THREE.Quaternion().setFromUnitVectors(up, dir.normalize());
        m.compose(s.a.clone().add(s.b).multiplyScalar(0.5), q, new THREE.Vector3(s.r, len + s.r, s.r));
        mesh.setMatrixAt(idx, m);
      });
      mesh.castShadow = true;
      this.group.add(mesh);
    }

    // Hubs, axle, crank
    for (const s of [-1, 1]) {
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 24), brass);
      hub.rotation.z = Math.PI / 2;
      hub.position.x = s * (L / 2 + 0.02);
      this.group.add(hub);
    }
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.4, 16), chrome);
    axle.rotation.z = Math.PI / 2;
    this.group.add(axle);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.4, 0.06), brass);
    arm.position.set(1.18, 0.18, 0);
    this.group.add(arm);
    const grip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, 0.18, 16),
      new THREE.MeshStandardMaterial({ color: 0x7a1020, roughness: 0.35 }),
    );
    grip.rotation.z = Math.PI / 2;
    grip.position.set(1.28, 0.36, 0);
    this.group.add(grip);

    // Hopper plates (perforated brass look)
    const plateMat = new THREE.MeshStandardMaterial({
      color: 0xc99a3a, metalness: 0.9, roughness: 0.4, transparent: true, opacity: 0.55, side: THREE.DoubleSide,
    });
    for (const quad of hopper) {
      const g = new THREE.BufferGeometry().setFromPoints([quad[0], quad[1], quad[2], quad[0], quad[2], quad[3]]);
      g.computeVertexNormals();
      const p = new THREE.Mesh(g, plateMat);
      p.position.y = 0.003;
      p.receiveShadow = true;
      this.group.add(p);
    }

    // Hinged door (hinge along X at u = +H/2)
    this.doorPivot.position.copy(facePoint(0, 0, H / 2));
    const doorMesh = new THREE.Group();
    const dseg = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
      const dir = b.clone().sub(a);
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, dir.length() + r, 8), brass);
      mesh.position.copy(a).add(b).multiplyScalar(0.5);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      mesh.castShadow = true;
      doorMesh.add(mesh);
    };
    const e = H / 2 - 0.02;
    const p = (x: number, z: number) => new THREE.Vector3(x, -0.025, z - H / 2);
    dseg(p(-e, -e), p(e, -e), 0.016);
    dseg(p(-e, e), p(e, e), 0.016);
    dseg(p(-e, -e), p(-e, e), 0.016);
    dseg(p(e, -e), p(e, e), 0.016);
    for (const k of [-1 / 3, 1 / 3]) {
      dseg(p(k * e * 1.5, -e), p(k * e * 1.5, e), 0.009);
      dseg(p(-e, k * e * 1.5), p(e, k * e * 1.5), 0.009);
    }
    this.doorPivot.add(doorMesh);
    this.group.add(this.doorPivot);
  }

  // ---------------------------------------------------------------- control

  reset() {
    this.angle = 0;
    this.omega = 0;
    this.motion = 'hold';
    this.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    this.body.setNextKinematicRotation({ x: 0, y: 0, z: 0, w: 1 });
    this.setDoor(false);
  }

  spin() {
    this.motion = 'spin';
  }

  /** Distance (rad) the drum would need to brake comfortably from its current speed. */
  private brakeDistance() {
    return Math.max(0.8, (this.omega * this.omega) / (2 * 5.5));
  }

  /** True when braking now would stop close to "door down" without an extra lap. */
  get goodMomentToPark() {
    const d = this.brakeDistance();
    const rem = Math.ceil((this.angle + d) / TAU) * TAU - this.angle;
    return rem - d < 1.2;
  }

  /** Decelerate and stop exactly with the door at the bottom. */
  park() {
    const dMin = this.brakeDistance();
    this.parkTarget = Math.ceil((this.angle + dMin) / TAU) * TAU;
    const dist = this.parkTarget - this.angle;
    const w = Math.max(this.omega, 1.2);
    this.omega = w;
    this.parkAlpha = (w * w) / (2 * dist);
    this.motion = 'park';
  }

  /** Rock the drum back and forth around its parked angle (breaks up ball "arches" over the door). */
  rock(on: boolean) {
    if (on) {
      if (this.motion !== 'rock') {
        this.rockBase = this.angle;
        this.rockT = 0;
        this.rockAmp = 0;
      }
      this.motion = 'rock';
      this.rockTarget = 0.2;
    } else this.rockTarget = 0;
  }

  /** Transform a world point into the drum's local frame (door on -Y when angle = 0). */
  toLocal(p: { x: number; y: number; z: number }): THREE.Vector3 {
    return new THREE.Vector3(p.x, p.y - CAGE.axisY, p.z).applyQuaternion(qx(-this.angle));
  }

  toWorld(local: THREE.Vector3): THREE.Vector3 {
    return local.clone().applyQuaternion(qx(this.angle)).add(new THREE.Vector3(0, CAGE.axisY, 0));
  }

  get parked() {
    return this.motion === 'hold' && this.omega === 0;
  }

  /**
   * Open/close the door. With ghostOnly the door swings open but stays solid for ordinary
   * balls: only a "ghost" ball (see balls.ts collision groups) can pass. Used to make every
   * screen in an online room produce the server's chosen ball.
   */
  setDoor(open: boolean, ghostOnly = false) {
    if (open && ghostOnly) {
      this.door.setEnabled(true);
      this.door.setCollisionGroups((0x0008 << 16) | 0xffff);
    } else {
      this.door.setCollisionGroups(0xffffffff);
      this.door.setEnabled(!open);
    }
    this.doorTarget = open ? 1 : 0;
  }

  /** Radians left before the drum stops (while parking). */
  get parkRemaining() {
    return this.motion === 'park' ? this.parkTarget - this.angle : 0;
  }

  step(dt: number) {
    switch (this.motion) {
      case 'spin':
        this.omega = Math.min(CAGE.maxOmega, this.omega + 4.5 * dt);
        this.angle += this.omega * dt;
        break;
      case 'park': {
        const rem = this.parkTarget - this.angle;
        if (rem < 1e-4) {
          this.angle = this.parkTarget;
          this.omega = 0;
          this.motion = 'hold';
          break;
        }
        this.omega = Math.sqrt(2 * this.parkAlpha * rem);
        this.angle = Math.min(this.parkTarget, this.angle + Math.max(this.omega, 0.05) * dt);
        break;
      }
      case 'rock': {
        this.rockT += dt;
        this.rockAmp += (this.rockTarget - this.rockAmp) * Math.min(1, dt * 5);
        this.angle = this.rockBase + this.rockAmp * Math.sin(this.rockT * Math.PI * 2 * 1.3);
        this.omega = 0.0001;
        if (this.rockTarget === 0 && this.rockAmp < 0.004) {
          this.angle = this.rockBase;
          this.omega = 0;
          this.motion = 'hold';
        }
        break;
      }
      case 'hold':
        this.omega = 0;
        break;
    }
    const q = qx(this.angle);
    this.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  }

  syncVisual(dt: number) {
    this.group.quaternion.copy(qx(this.angle));
    const k = 1 - Math.exp(-dt * 14);
    this.doorOpenK += (this.doorTarget - this.doorOpenK) * k;
    this.doorPivot.rotation.x = -this.doorOpenK * 1.9;
  }

  /** Random spawn positions inside the drum (world space, assumes angle = 0). */
  static spawnPoints(count: number, r: number): THREE.Vector3[] {
    const pts: THREE.Vector3[] = [];
    const step = r * 2.08;
    // Stay clear of the lifting paddles that reach in from the corners.
    const maxR = CORNER_R - PHYS.finHeight - r - 0.02;
    for (let x = -L / 2 + r + 0.05; x <= L / 2 - r - 0.05; x += step)
      for (let y = -maxR; y <= maxR; y += step)
        for (let z = -maxR; z <= maxR; z += step)
          if (Math.hypot(y, z) < maxR) pts.push(new THREE.Vector3(x, y + CAGE.axisY, z));
    // prefer lower points so balls start as a pile
    pts.sort((p, q) => p.y - q.y + (Math.random() - 0.5) * 0.4);
    return pts.slice(0, count);
  }
}
