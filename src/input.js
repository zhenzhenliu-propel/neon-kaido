// Keyboard + gamepad input with smoothing for digital steering.
export class Input {
  constructor() {
    this.keys = new Set();
    this.pressed = new Set();
    this.steer = 0;
    addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    this.padPrev = {};
  }
  down(...codes) { return codes.some((c) => this.keys.has(c)); }
  hit(code) { return this.pressed.has(code); }
  endFrame() { this.pressed.clear(); }

  read(dt) {
    const pad = navigator.getGamepads ? [...navigator.getGamepads()].find((p) => p && p.connected) : null;
    let thr = this.down('KeyW', 'ArrowUp') ? 1 : 0;
    let brk = this.down('KeyS', 'ArrowDown') ? 1 : 0;
    let target = (this.down('KeyA', 'ArrowLeft') ? 1 : 0) - (this.down('KeyD', 'ArrowRight') ? 1 : 0);
    let hb = this.down('Space');
    let nitro = this.down('ShiftLeft', 'ShiftRight');
    // digital steering ramps in and recentres quickly
    const rate = target === 0 ? 7 : Math.sign(target) !== Math.sign(this.steer) && this.steer !== 0 ? 9 : 3.6;
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, target - this.steer));
    let steer = this.steer;
    if (pad) {
      const ax = pad.axes[0] || 0;
      const dz = Math.abs(ax) < 0.12 ? 0 : (ax - Math.sign(ax) * 0.12) / 0.88;
      if (dz !== 0) steer = -Math.sign(dz) * Math.abs(dz) ** 1.4;
      const rt = pad.buttons[7]?.value || 0, lt = pad.buttons[6]?.value || 0;
      thr = Math.max(thr, rt); brk = Math.max(brk, lt);
      hb = hb || pad.buttons[0]?.pressed;
      nitro = nitro || pad.buttons[2]?.pressed;
      const map = { 3: 'KeyC', 9: 'Escape', 1: 'KeyR', 12: 'KeyT', 13: 'KeyY', 8: 'KeyM', 5: 'Enter' };
      for (const [b, code] of Object.entries(map)) {
        const p = pad.buttons[b]?.pressed;
        if (p && !this.padPrev[b]) this.pressed.add(code);
        this.padPrev[b] = p;
      }
    }
    return { throttle: thr, brake: brk, steer, handbrake: hb, nitro };
  }
}
