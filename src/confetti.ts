// Lightweight 2D confetti on an overlay canvas.

interface Piece {
  x: number; y: number; vx: number; vy: number;
  rot: number; vr: number; tilt: number; vt: number;
  w: number; h: number; color: string; life: number; round: boolean;
}

const PALETTE = ['#ffd23f', '#ff4f79', '#3bceac', '#4d9de0', '#ee8434', '#ffffff', '#b77cff', '#e23b3b'];

export class Confetti {
  private ctx: CanvasRenderingContext2D;
  private pieces: Piece[] = [];
  private dpr = 1;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  private resize() {
    this.dpr = Math.min(2, devicePixelRatio);
    this.canvas.width = innerWidth * this.dpr;
    this.canvas.height = innerHeight * this.dpr;
  }

  private spawn(x: number, y: number, angle: number, spread: number, speed: number, colors = PALETTE) {
    const a = angle + (Math.random() - 0.5) * spread;
    const v = speed * (0.45 + Math.random() * 0.75);
    this.pieces.push({
      x, y,
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v,
      rot: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 14,
      tilt: Math.random() * Math.PI * 2,
      vt: 4 + Math.random() * 8,
      w: 7 + Math.random() * 7,
      h: 10 + Math.random() * 10,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 4 + Math.random() * 3,
      round: Math.random() < 0.2,
    });
  }

  /** Radial burst (e.g. behind a revealed ball). */
  burst(x: number, y: number, count = 160, colors?: string[]) {
    for (let i = 0; i < count; i++) this.spawn(x, y, Math.random() * Math.PI * 2, Math.PI * 2, 1100, colors);
  }

  /** Two cannons from the bottom corners. */
  cannons(count = 220) {
    const W = innerWidth, H = innerHeight;
    for (let i = 0; i < count; i++) {
      this.spawn(0, H, -Math.PI / 3.2, 0.7, 1900);
      this.spawn(W, H, -Math.PI + Math.PI / 3.2, 0.7, 1900);
    }
  }

  /** Gentle rain from the top. */
  rain(count = 150) {
    for (let i = 0; i < count; i++) {
      this.spawn(Math.random() * innerWidth, -20 - Math.random() * 300, Math.PI / 2, 0.4, 120);
    }
  }

  update(dt: number) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    if (!this.pieces.length) return;
    const g = 900;
    const out: Piece[] = [];
    for (const p of this.pieces) {
      p.vy += g * dt;
      const drag = Math.exp(-dt * 2.6);
      p.vx *= drag;
      p.vy = p.vy * drag + 0; // terminal velocity via drag
      p.x += (p.vx + Math.sin(p.tilt) * 40) * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      p.tilt += p.vt * dt;
      p.life -= dt;
      if (p.life <= 0 || p.y > innerHeight + 40) continue;
      out.push(p);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.scale(1, Math.cos(p.tilt));
      ctx.globalAlpha = Math.min(1, p.life);
      ctx.fillStyle = p.color;
      if (p.round) {
        ctx.beginPath();
        ctx.arc(0, 0, p.w * 0.45, 0, Math.PI * 2);
        ctx.fill();
      } else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    }
    this.pieces = out;
  }
}
