import './style.css';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Stage } from './stage';
import { Cage } from './cage';
import { Sfx } from './audio';
import { Confetti } from './confetti';
import { createBallBody, createBallMesh, disposeBall, setBallTextureRes, GROUP_BALL, GROUP_GHOST, type Ball } from './balls';
import { ballColor, patternPhrase, randomDeckCode, spokenCall, type Mode } from './bingo';
import { BALL_R, CAGE, CHUTE, PHYS, RACK, REVEAL_SPOT, CAM_WIDE, CAM_CLOSE } from './constants';
import * as ui from './ui';
import { Online } from './online';
import { Reel, type ReelRun } from './reel';
import type { DrawStyle } from './protocol';

type Phase = 'idle' | 'spinning' | 'parking' | 'settling' | 'dooropen' | 'rolling' | 'revealing' | 'reeling';

/** Volumes are 0..100. Saved on their own, so they apply in caller mode and in rooms. */
interface Settings {
  volume: number; voiceVolume: number; fxVolume: number; nicknames: boolean; autoDelay: number;
  /** Caller-only mode's draw style (rooms keep theirs on the server). */
  drawStyle: DrawStyle;
  /** A voice someone picked on this device (pack id or 'browser'); '' = follow the default. */
  voicePack: string;
}
/** active = a caller-only game is in progress, so a refresh goes straight back to it. */
interface Saved { mode: Mode; deck: string; called: number[]; active?: boolean }

const STORE_KEY = 'bingo-cage-3d';
const SETTINGS_KEY = 'bingo-settings';
const FIXED = 1 / 120;

// Reveal timeline (seconds)
const T_RISE = 1.0;
const T_REVEAL = 2.7;
const T_HOLD = 5.4;
const T_END = 6.4;

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const clamp01 = (k: number) => Math.min(1, Math.max(0, k));
const Y_AXIS = new THREE.Vector3(0, 1, 0);

interface Tween { t: number; dur: number; fn: (k: number) => void; done?: () => void }

class App {
  world = new RAPIER.World({ x: 0, y: -PHYS.gravity, z: 0 });
  stage: Stage;
  cage: Cage;
  sfx = new Sfx();
  confetti = new Confetti(ui.$<HTMLCanvasElement>('confetti'));
  reel = new Reel(this.sfx);
  /** How this game draws: set from settings (caller-only) or by the room (online). */
  drawStyle: DrawStyle = 'reel';
  /** Online: who's on the edge and which numbers are on my card, for the reel. */
  reelContext: (() => Pick<ReelRun, 'mine' | 'hot' | 'me'>) | null = null;

  mode: Mode = 75;
  deck = randomDeckCode();
  called: number[] = [];
  settings: Settings = { volume: 60, voiceVolume: 100, fxVolume: 80, nicknames: true, autoDelay: 8, drawStyle: 'reel', voicePack: '' };
  /** A caller-only (local) game is running. */
  private localActive = false;
  auto = false;
  private autoTimer = 0;

  inCage: Ball[] = [];
  rack: Ball[] = [];
  private chosen: Ball | null = null;
  private ghost: Ball | null = null;
  private phase: Phase = 'idle';
  private phaseT = 0;
  private revealDone = { moment: false, hold: false };
  private revealFrom = new THREE.Vector3();
  private revealFromQ = new THREE.Quaternion();
  private revealFinalQ = new THREE.Quaternion();
  private tweens: Tween[] = [];
  private acc = 0;
  private time = 0;
  private camK = 0; // 0 = wide, 1 = close-up
  paused = false;

  // ---- online play
  /** When set (online rooms), the Draw button asks the server instead of drawing locally. */
  drawHandler: (() => void) | null = null;
  online = false;
  gameId = 0;
  /** Online: the server is mid-draw (the Draw button stays disabled). */
  externalBusy = false;
  /** Ball the server has chosen for the draw in progress (null = let the physics pick). */
  private forced: number | null = null;
  private netQueue: number[] = [];
  onIdle: () => void = () => {};
  private onlineCtl: Online | null = null;

  constructor() {
    this.world.timestep = FIXED;
    this.world.numSolverIterations = 8;
    ui.trackDeskHeight();
    this.stage = new Stage(ui.$('app'), this.world);
    this.cage = new Cage(this.world, this.stage.scene);
    this.loadSettings();
    this.load();
    this.bindUI();
    this.newGame(this.mode, this.called);
    this.onlineCtl = new Online(this);
    // Refreshed mid caller-only game: go straight back to it.
    if (this.localActive && !this.online) ui.$('start').classList.remove('open');
    requestAnimationFrame(this.frame);
  }

  // ------------------------------------------------------------ persistence

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null') as Saved | null;
      if (!s) return;
      this.mode = s.mode === 90 ? 90 : 75;
      this.deck = s.deck || this.deck;
      this.called = Array.isArray(s.called) ? s.called.filter((n) => n >= 1 && n <= this.mode) : [];
      this.localActive = !!s.active;
    } catch {
      /* ignore corrupt storage */
    }
  }

  private save() {
    if (this.online) return;
    const s: Saved = { mode: this.mode, deck: this.deck, called: this.called, active: this.localActive };
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  }

  private loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (saved) {
        this.settings = { ...this.settings, ...saved };
        return;
      }
      // Older versions kept on/off switches inside the saved game.
      const old = JSON.parse(localStorage.getItem(STORE_KEY) || 'null')?.settings;
      if (old) {
        if (old.sound === false) this.settings.volume = 0;
        if (old.voice === false) this.settings.voiceVolume = 0;
        if (typeof old.nicknames === 'boolean') this.settings.nicknames = old.nicknames;
        if (typeof old.autoDelay === 'number') this.settings.autoDelay = old.autoDelay;
      }
    } catch {
      /* ignore corrupt storage */
    }
  }

  private saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
  }

  /** Fill the Caller voice picker from public/voices and load the chosen pack. */
  private async setupVoicePicker() {
    const s = this.settings;
    const packs = await Sfx.listVoices();
    const def = packs.find((p) => p.default) ?? packs[0];
    const defaultId = def?.id ?? 'browser';
    // A picked voice that has since been removed: go back to following the default.
    if (s.voicePack && s.voicePack !== 'browser' && !packs.some((p) => p.id === s.voicePack)) s.voicePack = '';
    const effective = () => s.voicePack || defaultId;
    void this.sfx.setVoicePack(effective());
    const sel = ui.$<HTMLSelectElement>('opt-voice-pack');
    sel.innerHTML = [
      ['', `Default (${def?.label ?? 'browser voice'})`],
      ...packs.map((p) => [p.id, p.label]),
      ['browser', 'Browser voice (built in)'],
    ]
      .map(([id, label]) => {
        const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        return `<option value="${esc(id)}">${esc(label)}</option>`;
      })
      .join('');
    sel.value = s.voicePack;
    sel.onchange = async () => {
      s.voicePack = sel.value; // '' keeps following the default, whatever it becomes
      this.saveSettings();
      this.sfx.unlock();
      await this.sfx.setVoicePack(effective());
      this.sfx.say('call-11.mp3', 'Legs eleven... 11.'); // a sample of the new voice
    };
  }

  private applyVolumes() {
    const s = this.settings;
    this.sfx.setVolumes({ master: s.volume / 100, voice: s.voiceVolume / 100, effects: s.fxVolume / 100 });
  }

  // ------------------------------------------------------------ game setup

  /** Bumped on every new game, so a draw still animating from the old game knows to stop. */
  private drawToken = 0;

  newGame(mode: Mode, called: number[] = []) {
    this.drawToken++;
    document.body.classList.remove('reeling');
    for (const b of [...this.inCage, ...this.rack]) {
      if (b.body) this.world.removeRigidBody(b.body);
      disposeBall(b);
    }
    if (this.chosen) {
      if (this.chosen.body) this.world.removeRigidBody(this.chosen.body);
      disposeBall(this.chosen);
    }
    this.chosen = null;
    this.ghost = null;
    this.inCage = [];
    this.rack = [];
    this.tweens = [];
    this.phase = 'idle';
    this.camK = 0;
    document.body.classList.remove('cinematic');
    ui.hideReveal();
    this.mode = mode;
    this.called = called;
    this.cage.reset();

    const remaining: number[] = [];
    for (let n = 1; n <= mode; n++) if (!called.includes(n)) remaining.push(n);
    const pts = Cage.spawnPoints(remaining.length, BALL_R);
    remaining.sort(() => Math.random() - 0.5);
    remaining.forEach((n, i) => {
      const mesh = createBallMesh(mode, n, this.stage.maxAniso);
      mesh.quaternion.random();
      const body = createBallBody(this.world, pts[i]);
      const q = mesh.quaternion;
      body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      this.stage.scene.add(mesh);
      this.inCage.push({ n, mesh, body, prevVel: new THREE.Vector3() });
    });
    // Restore the rack from a saved game (most recent first)
    called
      .slice(-RACK.slots)
      .reverse()
      .forEach((n, i) => {
        const mesh = createBallMesh(mode, n, this.stage.maxAniso);
        const ball: Ball = { n, mesh, body: null, prevVel: new THREE.Vector3() };
        this.placeInRack(ball, i);
        this.stage.scene.add(mesh);
        this.rack.push(ball);
      });

    ui.$('deck-code').textContent = this.deck;
    ui.buildBoard(mode);
    ui.markBoard(called);
    ui.setCurrent(mode, called, this.settings.nicknames);
    this.updateDrawButton();
    this.save();
  }

  private rackPos(i: number) {
    return new THREE.Vector3(RACK.x0 + i * RACK.dx, RACK.y, RACK.z);
  }

  private rackQuat(pos: THREE.Vector3) {
    const o = new THREE.Object3D();
    o.position.copy(pos);
    o.lookAt(CAM_WIDE.pos);
    return o.quaternion.clone();
  }

  private placeInRack(ball: Ball, i: number) {
    const p = this.rackPos(i);
    ball.mesh.position.copy(p);
    ball.mesh.quaternion.copy(this.rackQuat(p));
    ball.mesh.scale.setScalar(1);
  }

  // ------------------------------------------------------------ draw sequence

  get busy() {
    return this.phase !== 'idle';
  }

  draw() {
    this.sfx.unlock();
    if (this.drawHandler) return this.drawHandler();
    this.startDraw(null);
  }

  /** Run a draw. forced = the number that must come out (online), or null to let the game pick. */
  startDraw(forced: number | null) {
    if (this.busy || this.inCage.length === 0) return;
    if (forced !== null && !this.inCage.some((b) => b.n === forced)) return;
    clearTimeout(this.autoTimer);
    if (this.drawStyle === 'reel') {
      // Caller-only picks here; online the server already has.
      const n = forced ?? this.inCage[crypto.getRandomValues(new Uint32Array(1))[0] % this.inCage.length].n;
      void this.reelDraw(n);
      return;
    }
    this.forced = forced;
    this.setPhase('spinning');
    this.cage.spin();
    this.updateDrawButton();
  }

  /** Server says ball n is being drawn: animate it now, or after the current draw finishes. */
  netDraw(n: number) {
    if (this.called.includes(n) || this.netQueue.includes(n) || this.chosen?.n === n) return;
    if (this.busy) this.netQueue.push(n);
    else this.startDraw(n);
  }

  /** Bring the cage in line with the server (joins, refreshes, new games, missed draws). */
  syncFromServer(mode: Mode, gameId: number, called: number[]) {
    if (gameId !== this.gameId || mode !== this.mode) {
      this.gameId = gameId;
      this.netQueue = [];
      this.forced = null;
      this.newGame(mode, [...called]);
      return;
    }
    const known = new Set([...this.called, ...this.netQueue]);
    if (this.chosen) known.add(this.chosen.n);
    if (this.forced !== null) known.add(this.forced);
    for (const n of called) if (!known.has(n)) this.silentCall(n);
  }

  /** The case-opening draw: spin the reel to n, reveal it, then put the ball on the rack. */
  private async reelDraw(n: number) {
    const token = this.drawToken;
    this.setPhase('reeling');
    this.forced = n;
    this.updateDrawButton();
    document.body.classList.add('reeling');
    this.cage.spin(); // the cage tumbles away in the background
    const ctx = this.reelContext?.() ?? { mine: new Set<number>(), hot: new Map<number, string[]>() };
    await this.reel.run({ mode: this.mode, target: n, pool: this.inCage.map((b) => b.n), ...ctx });
    if (token !== this.drawToken) return this.reel.hide();
    this.cage.park();
    this.revealMoment(n, this.reel.markerPoint());
    await new Promise((r) => setTimeout(r, 3200));
    if (token !== this.drawToken) return this.reel.hide();
    ui.hideReveal();
    this.reel.hide();
    document.body.classList.remove('reeling');
    this.moveToRack(n);
    this.forced = null;
    this.setPhase('idle');
    this.updateDrawButton();
    this.scheduleAuto();
    this.afterIdle();
  }

  /** Take ball n out of the cage and put it at the front of the rack. */
  private moveToRack(n: number) {
    const b = this.inCage.find((x) => x.n === n);
    if (b) {
      if (b === this.ghost) this.ghost = null;
      this.world.removeRigidBody(b.body!);
      disposeBall(b);
      this.inCage = this.inCage.filter((x) => x !== b);
    }
    const mesh = createBallMesh(this.mode, n, this.stage.maxAniso);
    const ball: Ball = { n, mesh, body: null, prevVel: new THREE.Vector3() };
    this.stage.scene.add(mesh);
    this.shiftRack();
    this.placeInRack(ball, 0);
    this.rack.unshift(ball);
  }

  /** Mark a ball as called without the show (e.g. it was drawn while this tab was asleep). */
  private silentCall(n: number) {
    this.moveToRack(n);
    this.called = [...this.called, n];
    ui.markBoard(this.called);
    ui.setCurrent(this.mode, this.called, this.settings.nicknames);
    this.updateDrawButton();
  }

  private makeGhost(b: Ball) {
    this.ghost = b;
    b.body!.collider(0).setCollisionGroups(GROUP_GHOST);
  }

  /** Steer the ghost ball towards the door (it slips through the other balls). */
  private steerGhost(speed: number) {
    if (!this.ghost) return;
    const p = this.cage.toLocal(this.ghost.body!.translation());
    const dir = new THREE.Vector3(-p.x, -CAGE.apothem - 0.25 - p.y, -p.z).normalize().multiplyScalar(speed);
    const w = dir.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.cage.angle));
    this.ghost.body!.setLinvel({ x: w.x, y: w.y, z: w.z }, true);
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.phaseT = 0;
  }

  private update(dt: number) {
    this.phaseT += dt;
    const t = this.phaseT;
    const inHole = (p: { x: number; z: number }) =>
      Math.abs(p.x) < CAGE.hole / 2 + 0.02 && Math.abs(p.z) < CAGE.hole / 2 + 0.02;

    switch (this.phase) {
      case 'spinning':
        if ((t > 2.4 && this.cage.goodMomentToPark) || t > 4) {
          this.cage.park();
          this.setPhase('parking');
        }
        break;
      case 'parking':
        // Online: as the door comes round to the bottom, the chosen ball works its way down to it.
        if (this.forced !== null && !this.ghost && this.cage.parkRemaining < 1.4) {
          const b = this.inCage.find((x) => x.n === this.forced);
          if (b) this.makeGhost(b);
        }
        if (this.ghost && this.forced !== null) this.steerGhost(1.1);
        if (this.cage.parked) this.setPhase('settling');
        break;
      case 'settling': {
        let ready = t > 0.5;
        if (this.forced !== null && this.ghost) {
          this.steerGhost(1.1);
          const p = this.cage.toLocal(this.ghost.body!.translation());
          ready = t > 0.5 && (Math.hypot(p.x, p.y + CAGE.apothem, p.z) < 0.3 || t > 1.4);
        }
        if (ready) {
          this.cage.setDoor(true, this.forced !== null);
          this.sfx.clunk();
          this.setPhase('dooropen');
        }
        break;
      }
      case 'dooropen': {
        if (this.forced !== null && !this.chosen) {
          if (!this.ghost) {
            const b = this.inCage.find((x) => x.n === this.forced);
            if (b) this.makeGhost(b);
          }
          if (this.ghost) {
            const p = this.cage.toLocal(this.ghost.body!.translation());
            if (p.y < -CAGE.apothem - 0.03 && inHole(p)) this.chosen = this.ghost;
            else {
              this.steerGhost(1.4);
              if (t > 1.5) {
                const s = this.cage.toWorld(new THREE.Vector3(0, -CAGE.apothem + BALL_R * 0.5, 0));
                this.ghost.body!.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
              }
            }
          }
        } else if (!this.chosen) {
          for (const b of this.inCage) {
            const p = this.cage.toLocal(b.body!.translation());
            if (p.y < -CAGE.apothem - 0.03 && inHole(p)) {
              this.chosen = b;
              break;
            }
          }
          if (!this.chosen && t > 0.6) this.cage.rock(true);
          // Balls can lock into an arch over the hole. If rocking hasn't broken it, let the ball
          // nearest the hole slip past its neighbours (hidden under the pile) and guide it in.
          if (!this.chosen && t > (this.inCage.length < 25 ? 1.0 : 1.6)) {
            if (!this.ghost) {
              let bd = Infinity;
              for (const b of this.inCage) {
                const p = this.cage.toLocal(b.body!.translation());
                const d = Math.hypot(p.x, p.y + CAGE.apothem, p.z);
                if (d < bd) { bd = d; this.ghost = b; }
              }
              this.ghost?.body!.collider(0).setCollisionGroups(GROUP_GHOST);
            }
            if (this.ghost) {
              const p = this.cage.toLocal(this.ghost.body!.translation());
              const dir = new THREE.Vector3(-p.x, -CAGE.apothem - 0.25 - p.y, -p.z).normalize().multiplyScalar(1.6);
              const w = dir.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), this.cage.angle));
              this.ghost.body!.setLinvel({ x: w.x, y: w.y, z: w.z }, true);
              // Failsafe: never let a draw hang - drop it straight into the opening.
              if (t > 5) {
                const s = this.cage.toWorld(new THREE.Vector3(0, -CAGE.apothem + BALL_R * 0.5, 0));
                this.ghost.body!.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
              }
            }
          }
        }
        if (this.chosen) {
          const p = this.cage.toLocal(this.chosen.body!.translation());
          if (p.y < -CAGE.apothem - CAGE.wall - BALL_R - 0.01) {
            this.cage.setDoor(false);
            this.cage.rock(false);
            this.ghost?.body?.collider(0).setCollisionGroups(GROUP_BALL);
            this.ghost = null;
            this.sfx.clunk();
            // Anything else half-way through the hole gets pushed back inside.
            for (const b of this.inCage) {
              if (b === this.chosen) continue;
              const q = this.cage.toLocal(b.body!.translation());
              if (q.y < -CAGE.apothem + 0.01 && inHole(q)) {
                q.y = -CAGE.apothem + BALL_R + 0.03;
                const w = this.cage.toWorld(q);
                b.body!.setTranslation({ x: w.x, y: w.y, z: w.z }, true);
                b.body!.setLinvel({ x: 0, y: 0, z: 0 }, true);
              }
            }
            this.inCage = this.inCage.filter((b) => b !== this.chosen);
            this.forced = null;
            this.setPhase('rolling');
          }
        }
        break;
      }
      case 'rolling': {
        const b = this.chosen!;
        const p = b.body!.translation();
        const v = b.body!.linvel();
        const speed = Math.hypot(v.x, v.y, v.z);
        const settled = p.z > CHUTE.endZ - 0.45 && speed < 0.12;
        if ((settled && t > 0.6) || t > 6) this.startReveal();
        break;
      }
      case 'revealing':
        this.updateReveal(t);
        break;
    }

    // Safety net: any ball that somehow escaped the drum goes back in.
    for (const b of this.inCage) {
      const p = b.body!.translation();
      const r = Math.hypot(p.y - CAGE.axisY, p.z);
      if (r > CAGE.apothem / Math.cos(Math.PI / CAGE.sides) + 0.15 || Math.abs(p.x) > CAGE.length / 2 + 0.2) {
        if (this.phase === 'dooropen' && inHole(this.cage.toLocal(p))) continue;
        b.body!.setTranslation({ x: 0, y: CAGE.axisY, z: 0 }, true);
        b.body!.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
  }

  // ------------------------------------------------------------ the big reveal

  private startReveal() {
    const b = this.chosen!;
    this.revealFrom.copy(b.mesh.position);
    this.revealFromQ.copy(b.mesh.quaternion);
    this.world.removeRigidBody(b.body!);
    b.body = null;
    setBallTextureRes(b, this.mode, this.stage.maxAniso, true);
    const o = new THREE.Object3D();
    o.position.copy(REVEAL_SPOT);
    o.lookAt(CAM_CLOSE.pos);
    this.revealFinalQ.copy(o.quaternion);
    this.revealDone = { moment: false, hold: false };
    this.setPhase('revealing');
    this.sfx.prepareCall(b.n, this.settings.nicknames);
    document.body.classList.add('cinematic');
    this.sfx.whoosh(1.0);
    setTimeout(() => this.sfx.drumroll(T_REVEAL - 0.75), 650);
  }

  private updateReveal(t: number) {
    const b = this.chosen!;
    const m = b.mesh;

    // camera
    if (t < T_HOLD) this.camK = ease(clamp01(t / 1.3));
    else this.camK = 1 - ease(clamp01((t - T_HOLD) / (T_END - T_HOLD)));

    // orientation: fast spin decelerating to face the camera exactly at T_REVEAL
    const spinLeft = Math.max(0, 1 - t / T_REVEAL);
    const spinQ = this.revealFinalQ
      .clone()
      .multiply(new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.PI * 2 * 7 * Math.pow(spinLeft, 3)))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.sin(t * 9) * 0.25 * spinLeft));

    if (t < T_RISE) {
      const k = ease(t / T_RISE);
      m.position.lerpVectors(this.revealFrom, REVEAL_SPOT, k);
      m.position.y += Math.sin(Math.PI * k) * 0.3;
      m.scale.setScalar(1 + k * 0.9);
      m.quaternion.slerpQuaternions(this.revealFromQ, spinQ, clamp01(t / 0.35));
    } else if (t < T_HOLD) {
      m.position.copy(REVEAL_SPOT);
      m.position.y += Math.sin((t - T_RISE) * 2.4) * 0.012;
      const pulse = t > T_REVEAL ? 0.28 * Math.exp(-(t - T_REVEAL) * 7) * Math.cos((t - T_REVEAL) * 18) : 0;
      m.scale.setScalar(1.9 + pulse);
      m.quaternion.copy(spinQ);
    } else {
      if (!this.revealDone.hold) {
        this.revealDone.hold = true;
        ui.hideReveal();
        document.body.classList.remove('cinematic');
        this.sfx.whoosh(0.7);
        this.shiftRack();
      }
      const k = ease(clamp01((t - T_HOLD) / (T_END - T_HOLD)));
      const target = this.rackPos(0);
      m.position.lerpVectors(REVEAL_SPOT, target, k);
      m.position.y += Math.sin(Math.PI * k) * 0.35;
      m.scale.setScalar(1.9 - 0.9 * k);
      m.quaternion.slerpQuaternions(this.revealFinalQ, this.rackQuat(target), k);
      if (t >= T_END) {
        setBallTextureRes(b, this.mode, this.stage.maxAniso, false);
        this.placeInRack(b, 0);
        this.rack.unshift(b);
        this.chosen = null;
        this.setPhase('idle');
        this.updateDrawButton();
        this.scheduleAuto();
        this.afterIdle();
      }
    }

    // light swell
    const L = this.stage.revealLight;
    L.intensity = t < T_REVEAL ? 3 * clamp01(t / T_REVEAL) : 3 + 25 * Math.exp(-(t - T_REVEAL) * 3);
    if (t >= T_HOLD) L.intensity *= 1 - clamp01((t - T_HOLD) / 0.8);

    if (!this.revealDone.moment && t >= T_REVEAL) {
      this.revealDone.moment = true;
      this.revealMoment(b.n);
    }
  }

  private revealMoment(n: number, origin?: { x: number; y: number }) {
    this.called = [...this.called, n];
    this.save();
    this.sfx.crash();
    this.sfx.sting();
    ui.flash();
    ui.showReveal(this.mode, n, this.settings.nicknames);
    ui.markBoard(this.called);
    ui.setCurrent(this.mode, this.called, this.settings.nicknames);
    const sp = REVEAL_SPOT.clone().project(this.stage.camera);
    const rect = this.stage.renderer.domElement.getBoundingClientRect();
    const x = origin?.x ?? rect.left + ((sp.x + 1) / 2) * rect.width;
    const y = origin?.y ?? rect.top + ((1 - sp.y) / 2) * rect.height;
    const c = ballColor(this.mode, n);
    this.confetti.burst(x, y, 200, [c, c, '#ffd23f', '#ffffff', '#ff4f79', '#3bceac']);
    setTimeout(() => this.confetti.rain(80), 250);
    const nick = this.settings.nicknames;
    setTimeout(() => this.sfx.callNumber(n, nick, spokenCall(n, nick)), 450);
  }

  shiftRack() {
    this.rack.forEach((b, i) => {
      const from = b.mesh.position.clone();
      if (i + 1 >= RACK.slots) {
        this.tweens.push({
          t: 0, dur: 0.5,
          fn: (k) => b.mesh.scale.setScalar(1 - k),
          done: () => disposeBall(b),
        });
        return;
      }
      const to = this.rackPos(i + 1);
      const q = this.rackQuat(to);
      this.tweens.push({
        t: 0, dur: 0.55 + i * 0.04,
        fn: (k) => {
          const e = ease(k);
          b.mesh.position.lerpVectors(from, to, e);
          b.mesh.position.y += Math.sin(Math.PI * e) * 0.05;
          b.mesh.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), -0.08 * (1 - e));
          if (k >= 1) b.mesh.quaternion.copy(q);
        },
      });
    });
    this.rack = this.rack.slice(0, RACK.slots - 1);
  }

  /** Play any draws that arrived while we were busy (only the latest gets the full show). */
  private afterIdle() {
    while (this.netQueue.length > 1) this.silentCall(this.netQueue.shift()!);
    const next = this.netQueue.shift();
    if (next !== undefined) this.startDraw(next);
    this.onIdle();
  }

  private scheduleAuto() {
    clearTimeout(this.autoTimer);
    if (this.online || !this.auto || this.inCage.length === 0) return;
    this.autoTimer = window.setTimeout(() => {
      if (this.auto && !this.paused) this.draw();
    }, this.settings.autoDelay * 1000);
  }

  updateDrawButton() {
    const btn = ui.$<HTMLButtonElement>('btn-draw');
    btn.disabled = this.busy || this.inCage.length === 0 || this.externalBusy;
    btn.firstChild!.textContent = this.inCage.length === 0 ? 'All balls drawn' : this.busy || this.externalBusy ? 'Drawing…' : 'Draw a ball';
  }

  // ------------------------------------------------------------ main loop

  private frame = (now: number) => {
    requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, (now - (this.time || now)) / 1000);
    this.time = now;
    this.tick(dt, now / 1000);
  };

  /** Advance everything by dt seconds (also used for headless testing). */
  tick(dt: number, clock = performance.now() / 1000, render = true) {
    this.acc += dt;
    let steps = 0;
    while (this.acc >= FIXED && steps < 6) {
      this.cage.step(FIXED);
      this.world.step();
      this.acc -= FIXED;
      steps++;
    }
    if (steps === 6) this.acc = 0;

    this.update(dt);
    this.cage.syncVisual(dt);
    this.syncBalls(dt);
    this.tweens = this.tweens.filter((tw) => {
      tw.t += dt;
      const k = clamp01(tw.t / tw.dur);
      tw.fn(k);
      if (k >= 1) tw.done?.();
      return k < 1;
    });
    this.updateCamera(clock);
    if (render) this.stage.renderer.render(this.stage.scene, this.stage.camera);
    this.confetti.update(dt);
  }

  private syncBalls(dt: number) {
    let best = 0;
    const v3 = new THREE.Vector3();
    const list = this.chosen?.body ? [...this.inCage, this.chosen] : this.inCage;
    for (const b of list) {
      const body = b.body!;
      const p = body.translation();
      const q = body.rotation();
      b.mesh.position.set(p.x, p.y, p.z);
      b.mesh.quaternion.set(q.x, q.y, q.z, q.w);
      const v = body.linvel();
      v3.set(v.x, v.y, v.z);
      const dv = v3.distanceTo(b.prevVel) - PHYS.gravity * dt;
      b.prevVel.copy(v3);
      if (dv > best) best = dv;
    }
    // Rattle: the loudest impact this frame becomes a clack.
    if (best > 0.6) this.sfx.clack(clamp01((best - 0.6) / 3.5));
  }

  private updateCamera(time: number) {
    const cam = this.stage.camera;
    const k = this.camK;
    const sway = 1 - k;
    const pos = CAM_WIDE.pos.clone().lerp(CAM_CLOSE.pos, k);
    pos.x += Math.sin(time * 0.21) * 0.12 * sway;
    pos.y += Math.sin(time * 0.17) * 0.05 * sway;
    // slow push-in while holding the reveal
    if (this.phase === 'revealing' && this.phaseT > T_REVEAL && this.phaseT < T_HOLD) {
      pos.z -= (this.phaseT - T_REVEAL) * 0.05;
    }
    const target = CAM_WIDE.target.clone().lerp(CAM_CLOSE.target, k);
    cam.position.copy(pos);
    cam.lookAt(target);
  }

  // ------------------------------------------------------------ UI wiring

  private bindUI() {
    const s = this.settings;
    const chk = (id: string) => ui.$<HTMLInputElement>(id);
    chk('opt-nick').checked = s.nicknames;
    this.drawStyle = s.drawStyle;
    const style = ui.$<HTMLSelectElement>('opt-style');
    style.value = s.drawStyle;
    style.onchange = () => {
      const v: DrawStyle = style.value === 'cage' ? 'cage' : 'reel';
      if (this.online) return this.onlineCtl?.setDrawStyle(v);
      s.drawStyle = this.drawStyle = v;
      this.saveSettings();
    };
    chk('opt-delay').value = String(s.autoDelay);
    this.applyVolumes();
    void this.setupVoicePicker();

    const localMode = ui.$<HTMLSelectElement>('st-local-mode');
    localMode.value = String(this.mode);
    ui.$('btn-start').onclick = () => {
      this.sfx.unlock();
      speechSynthesis?.getVoices();
      // Always a fresh game of the chosen type (the card deck is kept, so printed cards still match).
      this.localActive = true;
      this.newGame(localMode.value === '90' ? 90 : 75, []);
      ui.$('start').classList.remove('open');
    };
    ui.$('btn-exit').onclick = () => {
      // In a room, exiting means leaving it (the game carries on for everyone else).
      if (this.online) return this.onlineCtl?.exitRoom();
      if (this.called.length && !confirm('End this game and go back to the start? The called numbers will be cleared.')) return;
      this.auto = false;
      chk('opt-auto').checked = false;
      clearTimeout(this.autoTimer);
      this.localActive = false;
      this.newGame(this.mode, []);
      localMode.value = String(this.mode);
      ui.$('start').classList.add('open');
    };
    ui.$('btn-draw').onclick = () => this.draw();
    chk('opt-nick').onchange = (e) => {
      s.nicknames = (e.target as HTMLInputElement).checked;
      ui.setCurrent(this.mode, this.called, s.nicknames);
      this.saveSettings();
    };
    chk('opt-delay').onchange = (e) => {
      s.autoDelay = Math.max(3, Math.min(120, Number((e.target as HTMLInputElement).value) || 8));
      this.saveSettings();
    };

    // Volume sliders: you hear a sample as you drag, so you can set the level by ear.
    const sliders: [string, 'volume' | 'voiceVolume' | 'fxVolume'][] = [
      ['vol-master', 'volume'], ['vol-voice', 'voiceVolume'], ['vol-fx', 'fxVolume'],
    ];
    let lastBlip = 0;
    for (const [id, key] of sliders) {
      const input = chk(id);
      const show = () => {
        input.style.setProperty('--pct', `${input.value}%`);
        ui.$(`${id}-out`).textContent = Number(input.value) === 0 ? 'Off' : `${input.value}%`;
      };
      input.value = String(s[key]);
      show();
      input.oninput = () => {
        this.sfx.unlock();
        s[key] = Number(input.value);
        show();
        this.applyVolumes();
        if (key !== 'voiceVolume' && performance.now() - lastBlip > 120) {
          lastBlip = performance.now();
          this.sfx.blip(true);
        }
      };
      input.onchange = () => {
        this.saveSettings();
        if (key !== 'fxVolume') this.sfx.say('call-11.mp3', 'Legs eleven... 11.');
      };
    }
    chk('opt-auto').onchange = (e) => {
      this.auto = (e.target as HTMLInputElement).checked;
      if (this.auto && !this.busy) this.draw();
      else clearTimeout(this.autoTimer);
    };
    ui.$('btn-full').onclick = () => this.toggleFullscreen();
    const fullLabel = () => (ui.$('btn-full').textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Go fullscreen');
    document.addEventListener('fullscreenchange', fullLabel);
    fullLabel();

    const open = (id: string) => {
      this.paused = true;
      clearTimeout(this.autoTimer);
      ui.$(id).classList.add('open');
    };
    const closeAll = () => {
      document.querySelectorAll('.modal:not(#start)').forEach((m) => m.classList.remove('open'));
      this.paused = false;
      if (!this.busy) this.scheduleAuto();
    };
    document.querySelectorAll('[data-close]').forEach((b) => ((b as HTMLElement).onclick = closeAll));
    document.querySelectorAll('.modal:not(#start)').forEach((m) =>
      m.addEventListener('click', (e) => e.target === m && closeAll()),
    );

    ui.$('btn-check').onclick = () => {
      chk('check-deck').value = this.deck;
      const sel = ui.$<HTMLSelectElement>('check-pattern');
      const names = [...ui.patternNames(this.mode), 'Any'];
      if (sel.dataset.mode !== String(this.mode)) {
        sel.innerHTML = names.map((n) => `<option>${n}</option>`).join('');
        sel.dataset.mode = String(this.mode);
      }
      ui.$('check-result').innerHTML = '';
      open('modal-check');
      setTimeout(() => chk('check-id').select(), 50);
    };
    const doCheck = () => {
      const deck = chk('check-deck').value.trim().toUpperCase() || this.deck;
      const id = Math.max(1, Math.floor(Number(chk('check-id').value) || 1));
      const target = ui.$<HTMLSelectElement>('check-pattern').value || 'Any';
      const win = ui.renderCheck(this.mode, deck, id, new Set(this.called), target);
      if (win) this.celebrate(`Card ${id} has ${patternPhrase(win)}`);
      else this.sfx.blip();
    };
    ui.$('check-go').onclick = doCheck;
    chk('check-id').onkeydown = (e) => {
      if (e.key === 'Enter') doCheck();
    };

    ui.$('btn-print').onclick = () => open('modal-print');
    ui.$('print-go').onclick = () => {
      const from = Math.max(1, Number(chk('print-from').value) || 1);
      const count = Math.max(1, Math.min(200, Number(chk('print-count').value) || 12));
      ui.printCards(this.mode, this.deck, from, count);
    };

    const openSettings = () => {
      this.sfx.unlock();
      open('modal-settings');
    };
    ui.$('btn-settings').onclick = openSettings;
    ui.$('st-settings').onclick = openSettings;

    addEventListener('keydown', (e) => {
      // Escape: close whatever dialog is open, otherwise open settings.
      if (e.key === 'Escape') {
        e.preventDefault();
        if (document.querySelector('.modal.open:not(#start)')) closeAll();
        else openSettings();
        return;
      }
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (document.querySelector('.modal.open')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this.draw();
      } else if (e.key === 'f' || e.key === 'F') this.toggleFullscreen();
    });
  }

  celebrate(sub: string) {
    this.sfx.unlock();
    this.sfx.fanfare();
    ui.bingoBanner(sub);
    this.confetti.cannons(260);
    setTimeout(() => this.confetti.cannons(180), 700);
    setTimeout(() => this.confetti.rain(250), 1300);
    setTimeout(() => this.sfx.say('bingo.mp3', `Bingo! ${sub}.`), 2200);
    this.auto = false;
    ui.$<HTMLInputElement>('opt-auto').checked = false;
  }

  private toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  }
}

RAPIER.init().then(() => {
  const app = new App();
  (window as unknown as { bingo: App }).bingo = app;
});
