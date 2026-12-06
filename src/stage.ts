import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CAGE, CHUTE, RACK, CAM_WIDE } from './constants';

/** Renderer, camera, lighting and all the static set dressing (stand, chute, tray, rack). */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly revealLight: THREE.PointLight;
  readonly maxAniso: number;

  constructor(container: HTMLElement, private world: RAPIER.World) {
    const r = new THREE.WebGLRenderer({ antialias: true });
    r.setPixelRatio(Math.min(2, devicePixelRatio));
    const w0 = container.clientWidth || innerWidth, h0 = container.clientHeight || innerHeight;
    r.setSize(w0, h0);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.05;
    container.appendChild(r.domElement);
    this.renderer = r;
    this.maxAniso = r.capabilities.getMaxAnisotropy();

    this.camera = new THREE.PerspectiveCamera(40, w0 / h0, 0.05, 60);
    this.camera.position.copy(CAM_WIDE.pos);
    this.camera.lookAt(CAM_WIDE.target);
    new ResizeObserver(() => {
      const w = container.clientWidth, h = container.clientHeight;
      if (!w || !h) return;
      this.camera.aspect = w / h;
      // Narrow (portrait) screens: widen the view so the whole cage still fits.
      this.camera.fov = this.camera.aspect < 1 ? 58 : 40;
      this.camera.updateProjectionMatrix();
      r.setSize(w, h);
    }).observe(container);

    const s = this.scene;
    s.background = new THREE.Color(0x150a24);
    s.fog = new THREE.Fog(0x150a24, 8, 18);
    const pmrem = new THREE.PMREMGenerator(r);
    s.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    s.environmentIntensity = 0.55;

    s.add(new THREE.HemisphereLight(0xffe9d0, 0x2a1240, 0.35));
    const key = new THREE.DirectionalLight(0xfff1dc, 2.4);
    key.position.set(2.5, 6, 4);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, { left: -3, right: 3, top: 3.5, bottom: -2, near: 1, far: 15 });
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    s.add(key);
    const rim = new THREE.SpotLight(0xb46cff, 40, 12, 0.6, 0.6);
    rim.position.set(-3, 4.5, -3.5);
    rim.target.position.set(0, 1.5, 0);
    s.add(rim, rim.target);
    const rim2 = new THREE.SpotLight(0xff5a8a, 25, 12, 0.6, 0.6);
    rim2.position.set(3.5, 3.5, -3);
    rim2.target.position.set(0, 1.4, 0);
    s.add(rim2, rim2.target);
    this.revealLight = new THREE.PointLight(0xffe2a8, 0, 4, 1.5);
    this.revealLight.position.set(0.3, 1.5, 2.8);
    s.add(this.revealLight);

    this.buildSet();
  }

  private staticBox(
    half: THREE.Vector3, pos: THREE.Vector3, q: THREE.Quaternion, mat: THREE.Material | null,
    friction = 0.35, restitution = 0.2,
  ) {
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setFriction(friction)
        .setRestitution(restitution),
    );
    if (mat) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(half.x * 2, half.y * 2, half.z * 2), mat);
      m.position.copy(pos);
      m.quaternion.copy(q);
      m.castShadow = true;
      m.receiveShadow = true;
      this.scene.add(m);
    }
  }

  private buildSet() {
    const s = this.scene;
    const wood = new THREE.MeshStandardMaterial({ color: 0x4a2414, roughness: 0.45, metalness: 0.05 });
    const lacquer = new THREE.MeshStandardMaterial({ color: 0x9e1630, roughness: 0.3, metalness: 0.35 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xd9a940, metalness: 1, roughness: 0.28 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xe8e8ee, metalness: 1, roughness: 0.16 });
    const acrylic = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, roughness: 0.05, transmission: 0.9, thickness: 0.02, transparent: true, opacity: 0.35,
    });
    const felt = new THREE.MeshStandardMaterial({ color: 0x0f5a3a, roughness: 0.9 });

    // Floor / table
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(9, 64),
      new THREE.MeshStandardMaterial({ color: 0x2a1530, roughness: 0.35, metalness: 0.2 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    s.add(floor);
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.1, 20).setTranslation(0, -0.1, 0));

    // Stage plinth (visual only, slightly above the floor)
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.8, 0.04, 64), wood);
    plinth.position.y = 0.02;
    plinth.receiveShadow = true;
    s.add(plinth);
    const trim = new THREE.Mesh(new THREE.TorusGeometry(2.72, 0.02, 8, 96), brass);
    trim.rotation.x = Math.PI / 2;
    trim.position.y = 0.04;
    s.add(trim);

    // Stand: an A-frame at each end of the axle
    const H = CAGE.axisY;
    for (const sx of [-1, 1]) {
      const x = sx * 0.98;
      for (const sz of [-1, 1]) {
        const a = new THREE.Vector3(x, 0.04, sz * 0.8);
        const b = new THREE.Vector3(x, H, 0);
        const dir = b.clone().sub(a);
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, dir.length(), 0.07), lacquer);
        leg.position.copy(a).add(b).multiplyScalar(0.5);
        leg.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
        leg.castShadow = true;
        s.add(leg);
        const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.05, 16), brass);
        foot.position.set(x, 0.065, sz * 0.8);
        s.add(foot);
      }
      const brace = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.85), brass);
      brace.position.set(x, 0.75, 0);
      s.add(brace);
      const bearing = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.12, 24), brass);
      bearing.rotation.z = Math.PI / 2;
      bearing.position.set(x, H, 0);
      bearing.castShadow = true;
      s.add(bearing);
    }

    // Chute: ramp from under the door down to the tray
    const top = new THREE.Vector3(0, CHUTE.topY, CHUTE.topZ);
    const end = new THREE.Vector3(0, CHUTE.endY, CHUTE.endZ);
    const beta = Math.atan2(CHUTE.topY - CHUTE.endY, CHUTE.endZ - CHUTE.topZ);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), beta);
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const len = top.distanceTo(end);
    const mid = top.clone().add(end).multiplyScalar(0.5);
    const th = 0.025;
    this.staticBox(
      new THREE.Vector3(CHUTE.halfW + 0.03, th, len / 2 + 0.02),
      mid.clone().addScaledVector(normal, -th), q, felt, 0.4, 0.15,
    );
    for (const sx of [-1, 1]) {
      this.staticBox(
        new THREE.Vector3(0.015, CHUTE.wallH / 2, len / 2),
        mid.clone().addScaledVector(normal, CHUTE.wallH / 2 - 0.01).add(new THREE.Vector3(sx * (CHUTE.halfW + 0.015), 0, 0)),
        q, acrylic, 0.2, 0.3,
      );
      // brass rails on top of the acrylic walls
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, len, 10), brass);
      rail.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
      rail.position.copy(mid).addScaledVector(normal, CHUTE.wallH).add(new THREE.Vector3(sx * (CHUTE.halfW + 0.015), 0, 0));
      s.add(rail);
    }
    const ident = new THREE.Quaternion();
    // back stop under the door
    this.staticBox(new THREE.Vector3(CHUTE.halfW + 0.03, 0.08, 0.015), new THREE.Vector3(0, CHUTE.topY + 0.04, CHUTE.topZ - 0.02), ident, acrylic);
    // front stop at the tray
    this.staticBox(new THREE.Vector3(CHUTE.halfW + 0.03, 0.12, 0.02), new THREE.Vector3(0, CHUTE.endY + 0.07, CHUTE.endZ + 0.02), ident, brass, 0.4, 0.25);
    // chute support posts
    for (const z of [CHUTE.topZ + 0.1, CHUTE.endZ - 0.15]) {
      const y = CHUTE.topY + ((z - CHUTE.topZ) / (CHUTE.endZ - CHUTE.topZ)) * (CHUTE.endY - CHUTE.topY);
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, y, 10), chrome);
      post.position.set(0, y / 2, z);
      s.add(post);
    }

    // Rack of drawn balls (visual only)
    const rackLen = RACK.dx * RACK.slots + 0.1;
    const rackMid = RACK.x0 + RACK.dx * (RACK.slots - 1) / 2;
    const base = new THREE.Mesh(new THREE.BoxGeometry(rackLen, 0.04, 0.2), wood);
    base.position.set(rackMid, 0.06, RACK.z);
    base.castShadow = base.receiveShadow = true;
    s.add(base);
    for (const dz of [-0.055, 0.055]) {
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, rackLen, 8), brass);
      rail.rotation.z = Math.PI / 2;
      rail.position.set(rackMid, 0.085, RACK.z + dz);
      s.add(rail);
    }
  }
}
