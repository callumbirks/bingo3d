// All sound effects are synthesised with WebAudio, so no asset files are needed.

/** A generated caller voice (see scripts/voices.ts). */
export interface VoicePack {
  id: string;
  label: string;
  /** The voice everyone gets unless they pick another one. */
  default?: boolean;
}

export interface Volumes {
  master: number;
  voice: number;
  effects: number;
}

/** Slider position (0..1) to gain: squared, so the slider feels even to the ear. */
const curve = (v: number) => v * v;

export class Sfx {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private fx!: GainNode;
  private voice!: GainNode;
  private noise!: AudioBuffer;
  private lastClack = 0;
  /** 0..1 each. master scales everything; voice = the caller; effects = everything else. */
  private vol: Volumes = { master: 0.6, voice: 1, effects: 0.8 };
  /** The selected voice pack (public/voices/<id>/); null = use the browser's built-in voice. */
  private pack: string | null = null;
  /** Clips the selected pack has; null while loading or with no pack. */
  private clips: Set<string> | null = null;
  private clipCache = new Map<string, Promise<AudioBuffer | null>>();

  /** The voice packs that exist (public/voices/index.json). */
  static async listVoices(): Promise<VoicePack[]> {
    try {
      const r = await fetch('/voices/index.json');
      return r.ok ? ((await r.json()) as VoicePack[]) : [];
    } catch {
      return [];
    }
  }

  /** Switch caller voice. 'browser' (or an unknown pack) uses the browser's own voice. */
  async setVoicePack(id: string) {
    this.pack = id === 'browser' ? null : id;
    this.clips = null;
    this.clipCache.clear();
    if (!this.pack) return;
    const want = this.pack;
    try {
      const r = await fetch(`/voices/${encodeURIComponent(want)}/manifest.json`);
      const m = r.ok ? ((await r.json()) as { files?: string[] }) : null;
      if (this.pack === want) this.clips = m?.files?.length ? new Set(m.files) : null;
    } catch {
      /* no pack: browser voice */
    }
  }

  /** Must be called from a user gesture before sounds will play. */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = curve(this.vol.master);
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master.connect(comp).connect(this.ctx.destination);
      this.fx = this.ctx.createGain();
      this.fx.gain.value = curve(this.vol.effects);
      this.fx.connect(this.master);
      this.voice = this.ctx.createGain();
      this.voice.gain.value = curve(this.vol.voice);
      this.voice.connect(this.master);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  setVolumes(v: Volumes) {
    this.vol = { ...v };
    if (this.ctx) {
      const t = this.ctx.currentTime;
      this.master.gain.setTargetAtTime(curve(v.master), t, 0.02);
      this.fx.gain.setTargetAtTime(curve(v.effects), t, 0.02);
      this.voice.gain.setTargetAtTime(curve(v.voice), t, 0.02);
    }
    if (!this.voiceAudible && 'speechSynthesis' in window) speechSynthesis.cancel();
  }

  private get ok() {
    return !!this.ctx && this.vol.master > 0 && this.vol.effects > 0;
  }

  private get voiceAudible() {
    return this.vol.master > 0 && this.vol.voice > 0;
  }

  private noiseSrc(): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    return s;
  }

  private env(g: GainNode, t: number, peak: number, attack: number, decay: number) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  /** Plastic ball hitting ball/wire. intensity 0..1 */
  clack(intensity: number) {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    if (t - this.lastClack < 0.018) return;
    this.lastClack = t;
    const src = this.noiseSrc();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 2200 + Math.random() * 3200;
    bp.Q.value = 5 + Math.random() * 4;
    const g = ctx.createGain();
    this.env(g, t, 0.05 + intensity * 0.5, 0.001, 0.03 + Math.random() * 0.03);
    src.connect(bp).connect(g).connect(this.fx);
    src.start(t, Math.random() * 1.5);
    src.stop(t + 0.1);
    const o = ctx.createOscillator();
    o.frequency.value = 1400 + Math.random() * 1600;
    const og = ctx.createGain();
    this.env(og, t, 0.02 + intensity * 0.12, 0.001, 0.025);
    o.connect(og).connect(this.fx);
    o.start(t);
    o.stop(t + 0.06);
  }

  /** Metal door latch */
  clunk() {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(320, t);
    o.frequency.exponentialRampToValueAtTime(90, t + 0.12);
    const g = ctx.createGain();
    this.env(g, t, 0.5, 0.002, 0.18);
    o.connect(g).connect(this.fx);
    o.start(t);
    o.stop(t + 0.3);
    const src = this.noiseSrc();
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 3800;
    hp.Q.value = 2;
    const ng = ctx.createGain();
    this.env(ng, t, 0.3, 0.001, 0.06);
    src.connect(hp).connect(ng).connect(this.fx);
    src.start(t);
    src.stop(t + 0.1);
  }

  whoosh(dur = 0.9) {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = this.noiseSrc();
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(300, t);
    bp.frequency.exponentialRampToValueAtTime(3500, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.45, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp).connect(g).connect(this.fx);
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  /** Snare drumroll with crescendo; returns nothing, ends after dur. */
  drumroll(dur: number) {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t0 = ctx.currentTime;
    let t = 0;
    while (t < dur) {
      const k = t / dur;
      const at = t0 + t;
      const src = this.noiseSrc();
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1700 + Math.random() * 400;
      bp.Q.value = 0.8;
      const g = ctx.createGain();
      this.env(g, at, 0.06 + 0.5 * k * k, 0.002, 0.06);
      src.connect(bp).connect(g).connect(this.fx);
      src.start(at, Math.random());
      src.stop(at + 0.09);
      t += 0.075 - 0.045 * k + (Math.random() - 0.5) * 0.006;
    }
    // low tom swell underneath
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(70, t0);
    o.frequency.linearRampToValueAtTime(95, t0 + dur);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(0.25, t0 + dur);
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.05);
    o.connect(og).connect(this.fx);
    o.start(t0);
    o.stop(t0 + dur + 0.1);
  }

  crash() {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = this.noiseSrc();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 4500;
    const g = ctx.createGain();
    this.env(g, t, 0.55, 0.003, 1.8);
    src.connect(hp).connect(g).connect(this.fx);
    src.start(t);
    src.stop(t + 2);
    // boom
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.5);
    const og = ctx.createGain();
    this.env(og, t, 0.9, 0.004, 0.6);
    o.connect(og).connect(this.fx);
    o.start(t);
    o.stop(t + 0.7);
  }

  private note(freq: number, t: number, dur: number, type: OscillatorType, peak: number, cutoff = 3000) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(cutoff, t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(300, cutoff * 0.3), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.015);
    g.gain.setValueAtTime(peak, t + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(lp).connect(g).connect(this.fx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** Bright "ta-da" chord stab + sparkle for each reveal. */
  sting() {
    if (!this.ok) return;
    const t = this.ctx!.currentTime;
    const root = [261.63, 293.66, 329.63, 349.23][Math.floor(Math.random() * 4)];
    for (const r of [1, 1.26, 1.5, 2]) {
      this.note(root * r, t, 1.3, 'sawtooth', 0.09, 4000);
      this.note(root * r * 1.003, t, 1.3, 'sawtooth', 0.06, 4000);
    }
    this.note(root / 2, t, 1.2, 'triangle', 0.25, 1200);
    [2, 2.52, 3, 4, 5.04, 6].forEach((r, i) => this.note(root * r, t + 0.06 + i * 0.05, 0.35, 'sine', 0.08));
  }

  /** Big fanfare for a confirmed BINGO. */
  fanfare() {
    if (!this.ok) return;
    const t = this.ctx!.currentTime;
    const seq: [number, number, number][] = [
      [392, 0, 0.16], [523.25, 0.16, 0.16], [659.25, 0.32, 0.16], [783.99, 0.48, 0.42],
      [659.25, 0.9, 0.16], [783.99, 1.06, 1.3],
    ];
    for (const [f, at, d] of seq) {
      this.note(f, t + at, d + 0.1, 'sawtooth', 0.12, 3500);
      this.note(f * 1.5, t + at, d + 0.1, 'square', 0.03, 2500);
      this.note(f / 2, t + at, d + 0.1, 'triangle', 0.15, 1000);
    }
    setTimeout(() => this.crash(), 1060);
  }

  /** Reel tick as a ball passes the marker. speed 0..1: fast ticks are higher and lighter. */
  tick(speed: number) {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(900 + speed * 1300, t);
    o.frequency.exponentialRampToValueAtTime(320, t + 0.03);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3200;
    const g = ctx.createGain();
    this.env(g, t, 0.16 - speed * 0.07, 0.001, 0.035);
    o.connect(lp).connect(g).connect(this.fx);
    o.start(t);
    o.stop(t + 0.06);
  }

  /** Dauber stamp on a card: soft thump + squish. */
  dab() {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(220, t);
    o.frequency.exponentialRampToValueAtTime(70, t + 0.09);
    const g = ctx.createGain();
    this.env(g, t, 0.45, 0.003, 0.1);
    o.connect(g).connect(this.fx);
    o.start(t);
    o.stop(t + 0.15);
    const src = this.noiseSrc();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 1200;
    const ng = ctx.createGain();
    this.env(ng, t, 0.15, 0.002, 0.05);
    src.connect(lp).connect(ng).connect(this.fx);
    src.start(t, Math.random());
    src.stop(t + 0.08);
  }

  /** "Wah wah waaah" for a false bingo call. */
  sad() {
    if (!this.ok) return;
    const ctx = this.ctx!;
    const t0 = ctx.currentTime;
    [[392, 0, 0.35], [370, 0.38, 0.35], [349, 0.76, 0.35], [330, 1.14, 1.0]].forEach(([f, at, d]) => {
      const t = t0 + at;
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, t);
      if (d > 0.5) {
        const lfo = ctx.createOscillator();
        lfo.frequency.value = 6;
        const lg = ctx.createGain();
        lg.gain.value = 8;
        lfo.connect(lg).connect(o.frequency);
        lfo.start(t);
        lfo.stop(t + d);
      }
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 900;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.04);
      g.gain.setValueAtTime(0.18, t + d * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(lp).connect(g).connect(this.fx);
      o.start(t);
      o.stop(t + d + 0.05);
    });
  }

  /** Soft UI blip */
  blip(high = false) {
    if (!this.ok) return;
    this.note(high ? 1320 : 880, this.ctx!.currentTime, 0.12, 'sine', 0.08);
  }

  private clip(file: string): Promise<AudioBuffer | null> {
    let p = this.clipCache.get(file);
    if (!p) {
      p = fetch(`/voices/${encodeURIComponent(this.pack ?? '')}/${file}`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((b) => this.ctx!.decodeAudioData(b))
        .catch(() => null);
      this.clipCache.set(file, p);
    }
    return p;
  }

  private callFile(n: number, withNickname: boolean) {
    return `${withNickname ? 'call' : 'num'}-${n}.mp3`;
  }

  /** Start downloading a number's clip ahead of the reveal. */
  prepareCall(n: number, withNickname: boolean) {
    const f = this.callFile(n, withNickname);
    if (this.ctx && this.clips?.has(f)) void this.clip(f);
  }

  /** Call a number: the generated clip if there is one, otherwise the browser's voice. */
  callNumber(n: number, withNickname: boolean, fallbackText: string) {
    this.say(this.callFile(n, withNickname), fallbackText);
  }

  /** Play a voice clip by file name, or speak the fallback text if the clip isn't available. */
  say(file: string, fallbackText: string) {
    if (!this.voiceAudible) return;
    if (!this.ctx || !this.clips?.has(file)) return this.speak(fallbackText);
    void this.clip(file).then((buf) => {
      if (!buf) return this.speak(fallbackText);
      const src = this.ctx!.createBufferSource();
      src.buffer = buf;
      src.connect(this.voice);
      src.start();
    });
  }

  speak(text: string) {
    if (!text || !this.voiceAudible || !('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voices = speechSynthesis.getVoices();
    const v =
      voices.find((v) => v.lang === 'en-GB' && /male|george|ryan|daniel/i.test(v.name)) ||
      voices.find((v) => v.lang === 'en-GB') ||
      voices.find((v) => v.lang.startsWith('en'));
    if (v) u.voice = v;
    u.volume = Math.min(1, curve(this.vol.master) * curve(this.vol.voice) * 1.6);
    u.rate = 0.92;
    u.pitch = 1;
    speechSynthesis.speak(u);
  }
}
