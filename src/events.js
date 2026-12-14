// Free-roam events (street race, ring circuit, drift zone, speed trap, time attack),
// AI racers, checkpoint gates and the skill-chain scoring system.
import * as THREE from 'three/webgpu';
import { float, vec3, uv, time, sin, smoothstep, mix, uniform, positionLocal, fract, step, abs } from 'three/tsl';
import { roadLines, PITCH, clamp, lerp, KMH, ROAD_HW, EXPRESSWAY_Z } from './constants.js';
import { Vehicle, CARS } from './car.js';

const G = (i, j) => [roadLines[i], roadLines[j]];

export const EVENTS = [
  { id: 'sprint', name: 'Scramble Sprint', jp: 'スクランブル・スプリント', type: 'sprint', color: 0xff2d6f,
    grid: [[4, 7], [4, 4], [6, 4], [6, 2], [2, 2], [2, 5], [0, 5], [0, 8], [3, 8]], ai: 3, reward: 12000,
    desc: 'Street race through the scramble, under the expressway and out to the west side.' },
  { id: 'circuit', name: 'Kanjō Ring Circuit', jp: '環状サーキット', type: 'circuit', color: 0x1ae8ff,
    grid: [[0, 1], [0, 0], [8, 0], [8, 8], [0, 8]], laps: 1, ai: 3, reward: 18000,
    desc: 'Flat-out lap of the outer ring road. Long straights, four hard corners.' },
  { id: 'drift', name: 'Golden Alley Drift Zone', jp: 'ドリフト・ゾーン', type: 'drift', color: 0xffd31a,
    grid: [[1, 3], [1, 6], [3, 6], [3, 3]], duration: 75, target: [15000, 30000, 50000], reward: 9000,
    desc: 'Chain drifts around the west-side blocks. 75 seconds. Bank big combos.' },
  { id: 'speed', name: 'Shuto Speed Trap', jp: 'スピードトラップ', type: 'speedtrap', color: 0x2dff8a,
    grid: [[0, 2], [6, 2]], target: [180, 230, 270], reward: 6000,
    desc: 'Hit the camera under the elevated expressway as fast as you dare.' },
  { id: 'attack', name: 'Midnight Time Attack', jp: 'タイムアタック', type: 'timeattack', color: 0xb84dff,
    grid: [[7, 7], [7, 1], [3, 1], [3, 6], [5, 6], [5, 4]], limit: 80, reward: 10000,
    desc: 'Beat the clock through the business district. Every second counts.' },
];

function expandRoute(grid, closed) {
  const pts = [];
  const g = closed ? [...grid, grid[0]] : grid;
  for (let k = 0; k < g.length - 1; k++) {
    const [i0, j0] = g[k], [i1, j1] = g[k + 1];
    const steps = Math.max(Math.abs(i1 - i0), Math.abs(j1 - j0));
    for (let s = 0; s < steps; s++) {
      const i = i0 + Math.sign(i1 - i0) * s, j = j0 + Math.sign(j1 - j0) * s;
      pts.push(G(i, j));
    }
  }
  pts.push(G(...g[g.length - 1]));
  return pts;
}

// ---------------------------------------------------------------- visuals
function beamMaterial(color, { stripes = false } = {}) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  m.fog = false;
  const c = new THREE.Color(color);
  const v = uv().y;
  let a = smoothstep(1.0, 0.0, v).pow(1.6).mul(0.55);
  if (stripes) a = a.mul(step(0.5, fract(v.mul(8.0).sub(time.mul(1.5)))).mul(0.6).add(0.4));
  const tint = uniform(c);
  m.colorNode = vec3(tint).mul(1.1);
  m.opacityNode = a;
  m.userData.tint = tint;
  return m;
}

function labelSprite(text, sub, color) {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 256;
  const g = c.getContext('2d');
  g.textAlign = 'center';
  g.font = '800 92px "Helvetica Neue",Arial,sans-serif';
  g.fillStyle = '#fff'; g.shadowColor = '#' + new THREE.Color(color).getHexString(); g.shadowBlur = 30;
  g.fillText(text.toUpperCase(), 512, 120);
  g.font = '700 54px "Hiragino Sans","Yu Gothic",sans-serif'; g.shadowBlur = 10;
  g.fillStyle = '#' + new THREE.Color(color).getHexString();
  g.fillText(sub, 512, 205);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.SpriteNodeMaterial({ map: t, transparent: true, depthWrite: false });
  m.fog = false;
  const s = new THREE.Sprite(m);
  s.scale.set(18, 4.5, 1);
  return s;
}

// ---------------------------------------------------------------- AI driver
class AIDriver {
  constructor(vehicle, route, skill) {
    this.v = vehicle; this.route = route; this.skill = skill; this.idx = 1; this.stuck = 0; this.offset = 0; this.reverseT = 0; this.noProgress = 0; this.lastIdx = 1;
  }
  input(dt, others, traffic, rubber) {
    const v = this.v, p = v.pos;
    const R = this.route;
    // advance waypoint index when close
    while (this.idx < R.length - 1) {
      const [x, z] = R[this.idx];
      const d = Math.hypot(x - p.x, z - p.z);
      const [nx, nz] = R[this.idx + 1];
      const segLen = Math.hypot(nx - x, nz - z);
      // passed if closer to next waypoint than this one is to next
      if (d < 10 || Math.hypot(nx - p.x, nz - p.z) < segLen - 2) this.idx++; else break;
    }
    const look = 10 + v.speed * 0.55;
    // lookahead point along polyline
    let [tx, tz] = R[this.idx];
    let remain = look - Math.hypot(tx - p.x, tz - p.z);
    let k = this.idx;
    while (remain > 0 && k < R.length - 1) {
      const [ax, az] = R[k], [bx, bz] = R[k + 1];
      const L = Math.hypot(bx - ax, bz - az);
      if (remain < L) { tx = ax + (bx - ax) * remain / L; tz = az + (bz - az) * remain / L; break; }
      remain -= L; k++; [tx, tz] = R[k];
    }
    const [fx, fz] = v.forward;
    const lx = Math.cos(v.heading), lz = -Math.sin(v.heading);
    // avoid cars ahead by shifting laterally
    let avoid = 0;
    const check = (ox, oz) => {
      const rx = ox - p.x, rz = oz - p.z;
      const al = rx * fx + rz * fz, lat = rx * lx + rz * lz;
      if (al > 2 && al < 22 && Math.abs(lat) < 2.6) avoid += (lat > 0 ? -1 : 1) * (1 - al / 22) * 3.5;
    };
    for (const c of traffic.cars) if (c.alive) check(c.x, c.z);
    for (const o of others) if (o !== v) check(o.pos.x, o.pos.z);
    this.offset = lerp(this.offset, clamp(avoid, -5, 5), 1 - Math.exp(-dt * 3));
    tx += lx * this.offset; tz += lz * this.offset;
    const dx = tx - p.x, dz = tz - p.z;
    const ang = Math.atan2(dx * lx + dz * lz, dx * fx + dz * fz);
    let steer = clamp(ang * 2.4 - v.yawRate * 0.15, -1, 1);
    // corner speed planning
    let allowed = 95 * this.skill;
    let acc = 0;
    for (let j = this.idx; j < Math.min(R.length - 1, this.idx + 4); j++) {
      const [ax, az] = j === this.idx ? [p.x, p.z] : R[j - 1];
      const [bx, bz] = R[j], cpt = R[j + 1];
      acc += Math.hypot(bx - ax, bz - az);
      const a1 = Math.atan2(bx - ax, bz - az), a2 = Math.atan2(cpt[0] - bx, cpt[1] - bz);
      let turn = Math.abs(((a2 - a1 + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      if (turn > 0.3) {
        const vc = lerp(30, 15.5, Math.min(1, turn / (Math.PI / 2))) * this.skill * rubber;
        const dist = Math.max(0, acc - 10);
        allowed = Math.min(allowed, Math.sqrt(vc * vc + 2 * 7.5 * dist));
      }
    }
    let throttle = v.speed < allowed ? 1 : 0;
    let brake = v.speed > allowed + 1.5 ? clamp((v.speed - allowed) / 6, 0.2, 1) : 0;
    // hard recovery: no waypoint progress for a while -> respawn on the route
    if (this.idx !== this.lastIdx) { this.lastIdx = this.idx; this.noProgress = 0; } else this.noProgress += dt;
    if (this.noProgress > 9) {
      const [ax, az] = R[this.idx - 1], [bx, bz] = R[this.idx];
      v.place(ax + (bx - ax) * 0.15, az + (bz - az) * 0.15, Math.atan2(bx - ax, bz - az));
      this.noProgress = 0; this.stuck = 0; this.reverseT = 0;
    }
    // stuck recovery
    if (v.speed < 1.2 && throttle > 0) this.stuck += dt; else this.stuck = Math.max(0, this.stuck - dt);
    if (this.stuck > 1.6) { this.reverseT = 1.2; this.stuck = 0; }
    if (this.reverseT > 0) { this.reverseT -= dt; return { throttle: 0, brake: 1, steer: -steer, handbrake: false, nitro: false }; }
    return { throttle, brake, steer, handbrake: false, nitro: v.speed > 40 && Math.abs(ang) < 0.05 && rubber > 1.02 };
  }
}

// ---------------------------------------------------------------- skills
export class Skills {
  constructor(hud) { this.hud = hud; this.chain = 0; this.mult = 1; this.timer = 0; this.bank = 0; this.total = 0; this.driftAcc = 0; this.label = ''; this.nearCooldown = new WeakMap(); this.speedAcc = 0; }
  add(points, label) {
    this.chain += points;
    this.timer = 3.2;
    if (label && label !== this.label) { this.mult = Math.min(9, this.mult + 1); this.label = label; this.hud.skill(label, this.chain, this.mult); }
    else this.hud.skill(this.label, this.chain, this.mult);
  }
  update(dt, car, traffic) {
    // drift
    if (car.drift > 0 && car.speed > 9) {
      this.driftAcc += car.speed * Math.abs(car.beta) * dt * 22;
      if (this.driftAcc > 50) { this.add(Math.floor(this.driftAcc), 'DRIFT'); this.driftAcc = 0; }
    }
    // speed
    if (car.speed * KMH > 200) { this.speedAcc += dt; if (this.speedAcc > 1) { this.add(250, 'SPEED'); this.speedAcc = 0; } }
    // near misses
    if (car.speed > 22) {
      const [fx, fz] = car.forward;
      for (const c of traffic.cars) {
        if (!c.alive || c.knocked > 0) continue;
        const rx = c.x - car.pos.x, rz = c.z - car.pos.z;
        const al = rx * fx + rz * fz, lat = Math.abs(rx * fz - rz * fx);
        if (Math.abs(al) < 2.5 && lat > 1.7 && lat < 3.3) {
          const last = this.nearCooldown.get(c) || 0;
          if (performance.now() - last > 3000) { this.nearCooldown.set(c, performance.now()); this.add(400, 'NEAR MISS'); }
        }
      }
    }
    if (this.timer > 0) {
      this.timer -= dt;
      if (this.timer <= 0 && this.chain > 0) {
        const pts = this.chain * this.mult;
        this.total += pts; this.bank = pts;
        this.hud.skillBank(pts, this.total);
        this.chain = 0; this.mult = 1; this.label = '';
      }
    }
  }
  crash() {
    if (this.chain > 0) this.hud.skillFail();
    this.chain = 0; this.mult = 1; this.timer = 0; this.label = ''; this.driftAcc = 0;
  }
}

// ---------------------------------------------------------------- manager
export class Events {
  constructor(scene, ctx) {
    this.scene = scene; this.ctx = ctx; // ctx: {player, traffic, colliders, hud, audio, library, getPaint}
    this.state = 'free';
    this.markers = [];
    for (const e of EVENTS) {
      const route = expandRoute(e.grid, e.type === 'circuit' || e.type === 'drift');
      e.route = route;
      const [x, z] = route[0], [x1, z1] = route[1];
      const dir = Math.atan2(x1 - x, z1 - z);
      e.start = { x: x + Math.sin(dir) * 22, z: z + Math.cos(dir) * 22, heading: dir };
      const g = new THREE.Group();
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 40, 32, 1, true).translate(0, 20, 0), beamMaterial(e.color, { stripes: true }));
      const ring = new THREE.Mesh(new THREE.RingGeometry(5.2, 6, 48).rotateX(-Math.PI / 2), beamMaterial(e.color));
      ring.position.y = 0.05;
      const label = labelSprite(e.name, e.jp, e.color); label.position.y = 11;
      g.add(beam, ring, label);
      g.position.set(e.start.x, 0, e.start.z);
      scene.add(g);
      this.markers.push({ e, g });
    }
    // checkpoint gates (pool of 2: next + following)
    this.gates = [0, 1].map((k) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 9, 40, 1, true).translate(0, 4.5, 0), beamMaterial(0x1ae8ff, { stripes: true }));
      m.visible = false; scene.add(m); return m;
    });
    this.ai = [];
    this.prompt = null;
    this.bestTimes = JSON.parse(localStorage.getItem('nk_best') || '{}');
  }

  nearestPrompt() {
    const p = this.ctx.player.pos;
    for (const { e } of this.markers) if (Math.hypot(p.x - e.start.x, p.z - e.start.z) < 9) return e;
    return null;
  }

  start(e) {
    const { player, hud, audio } = this.ctx;
    this.event = e; this.state = 'countdown'; this.t = 0; this.count = 3.5;
    this.cp = 1; this.lap = 1; this.score = 0; this.maxSpeed = 0; this.finishTime = 0; this.trapped = false; this.position = 1;
    this.scoreBase = this.ctx.skills.total;
    this.markers.forEach((m) => (m.g.visible = false));
    const [x0, z0] = e.route[0], [x1, z1] = e.route[1];
    const h = Math.atan2(x1 - x0, z1 - z0);
    const fx = Math.sin(h), fz = Math.cos(h), lx = Math.cos(h), lz = -Math.sin(h);
    const slot = (k) => {
      const row = Math.floor(k / 2), col = k % 2 ? -1 : 1;
      return [x0 - fx * (16 + row * 8) + lx * col * 2.6, z0 - fz * (16 + row * 8) + lz * col * 2.6];
    };
    // AI racers
    this.clearAI();
    if (e.ai) {
      const keys = ['raiden', 'kaze', 'hoshi', 'kaze'];
      const paints = [0xffc21a, 0x111114, 0x19c46b, 0x9b30ff];
      for (let k = 0; k < e.ai; k++) {
        const v = new Vehicle(keys[k % keys.length], paints[k], this.ctx.colliders);
        const [sx, sz] = slot(k);
        v.place(sx, sz, h);
        this.scene.add(v.root);
        const base = e.type === 'circuit' ? this.loopRoute(e.route, e.laps || 1) : e.route;
        // keep racers out of the expressway piers that sit in that road's median
        const route = base.map(([x, z], i) => {
          const prev = base[i - 1], next = base[i + 1];
          const alongExp = Math.abs(z - EXPRESSWAY_Z) < 1 && ((prev && Math.abs(prev[1] - EXPRESSWAY_Z) < 1) || (next && Math.abs(next[1] - EXPRESSWAY_Z) < 1));
          return alongExp ? [x, z + (k % 2 ? 4.2 : -4.2)] : [x, z];
        });
        const drv = new AIDriver(v, route, 0.93 + k * 0.035);
        this.ai.push({ v, drv, cp: 1, lap: 1, done: false, time: 0, name: ['RYU', 'AKANE', 'SORA', 'KENJI'][k] });
      }
      const [px, pz] = slot(e.ai);
      player.place(px, pz, h);
    } else {
      player.place(e.start.x, e.start.z, h);
    }
    hud.eventStart(e);
    this.updateGates();
  }

  loopRoute(route, laps) {
    let out = [];
    for (let l = 0; l < laps; l++) out = out.concat(l ? route.slice(1) : route);
    return out;
  }

  clearAI() { for (const a of this.ai) this.scene.remove(a.v.root); this.ai = []; }

  end(result) {
    const { hud } = this.ctx;
    this.state = 'finished';
    this.gates.forEach((g) => (g.visible = false));
    hud.eventEnd(result);
  }

  exit() {
    this.state = 'free'; this.event = null; this.clearAI();
    this.gates.forEach((g) => (g.visible = false));
    this.markers.forEach((m) => (m.g.visible = true));
    this.ctx.hud.eventExit();
  }

  get checkpoints() {
    const e = this.event;
    if (!e) return [];
    if (e.type === 'circuit') return this.loopRoute(e.route, e.laps || 1);
    return e.route;
  }

  updateGates() {
    const cps = this.checkpoints;
    this.gates.forEach((g, k) => {
      const i = this.cp + k;
      if (!this.event || this.event.type === 'drift' || i >= cps.length) { g.visible = false; return; }
      g.visible = true;
      g.position.set(cps[i][0], 0, cps[i][1]);
      const last = i === cps.length - 1;
      g.material.userData.tint.value.set(last ? 0xff2d6f : k === 0 ? 0x1ae8ff : 0x2a5a7a);
      g.scale.setScalar(k === 0 ? 1 : 0.7);
    });
  }

  progressOf(vpos, cp, route) {
    const i = Math.min(cp, route.length - 1);
    const [ax, az] = route[i - 1], [bx, bz] = route[i];
    const L = Math.hypot(bx - ax, bz - az) || 1;
    const d = Math.hypot(bx - vpos.x, bz - vpos.z);
    return cp + clamp(1 - d / L, 0, 1);
  }

  update(dt, input, wetGrip) {
    const { player, hud, audio, traffic } = this.ctx;
    for (const m of this.markers) m.g.children[2].material.rotation = 0;
    if (this.state === 'free') {
      const e = this.nearestPrompt();
      if (e !== this.prompt) { this.prompt = e; hud.prompt(e); }
      return { locked: false };
    }
    const e = this.event;
    if (this.state === 'countdown') {
      const before = Math.ceil(this.count);
      this.count -= dt;
      const now = Math.ceil(this.count);
      if (now !== before && now >= 1 && now <= 3) { hud.countdown(now); audio.beep(660, 0.2); }
      if (this.count <= 0) { this.state = 'racing'; hud.countdown('GO'); audio.beep(1320, 0.4); }
      for (const a of this.ai) { a.v.update(dt, { throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false }, wetGrip); a.v.sync(dt); }
      return { locked: true };
    }
    if (this.state === 'finished') {
      this.updateAI(dt, wetGrip);
      return { locked: false };
    }
    // racing
    this.t += dt;
    const cps = this.checkpoints;
    const p = player.pos;
    this.maxSpeed = Math.max(this.maxSpeed, player.speed * KMH);
    if (e.type !== 'drift' && this.cp < cps.length) {
      const [cx, cz] = cps[this.cp];
      if (Math.hypot(p.x - cx, p.z - cz) < 10.5) {
        this.cp++; audio.beep(1040, 0.08, 0.1);
        if (e.type === 'timeattack') hud.flash(`+ CHECKPOINT`);
        this.updateGates();
        if (this.cp >= cps.length) return this.finishPlayer(), { locked: false };
      }
    }
    if (e.type === 'drift') {
      this.score = this.ctx.skills.total - this.scoreBase;
      const left = e.duration - this.t;
      if (left <= 0) {
        const medal = this.score >= e.target[2] ? 'GOLD' : this.score >= e.target[1] ? 'SILVER' : this.score >= e.target[0] ? 'BRONZE' : null;
        this.end({ title: medal ? `${medal} — DRIFT ZONE` : 'DRIFT ZONE OVER', lines: [`Score ${this.score.toLocaleString()}`, `Targets ${e.target.map((t) => t / 1000 + 'k').join(' / ')}`], reward: medal ? e.reward : 0, medal });
      }
    }
    if (e.type === 'timeattack' && this.t > e.limit) this.end({ title: 'TIME UP', lines: [`Reached checkpoint ${this.cp - 1} of ${cps.length - 1}`], reward: 0 });
    if (e.type === 'speedtrap') {
      const [tx, tz] = cps[1];
      if (Math.abs(p.x - tx) < 4 && Math.abs(p.z - tz) < 12 && !this.trapped) {
        this.trapped = true;
        const kmh = player.speed * KMH;
        const medal = kmh >= e.target[2] ? 'GOLD' : kmh >= e.target[1] ? 'SILVER' : kmh >= e.target[0] ? 'BRONZE' : null;
        this.end({ title: `${Math.round(kmh)} KM/H`, lines: [medal ? `${medal} speed trap` : 'Too slow — try again', `Targets ${e.target.join(' / ')} km/h`], reward: medal ? e.reward : 0, medal });
      }
    }
    this.updateAI(dt, wetGrip);
    // race standings
    if (this.ai.length) {
      const route = cps;
      const me = this.progressOf(p, this.cp, route);
      let pos = 1;
      for (const a of this.ai) if (a.done || this.progressOf(a.v.pos, a.cp, route) > me) pos++;
      this.position = pos;
    }
    return { locked: false };
  }

  start_drift_base() { this.scoreBase = this.ctx.skills.total; }

  updateAI(dt, wetGrip) {
    const cps = this.checkpoints;
    const { player, traffic } = this.ctx;
    const pp = this.progressOf(player.pos, this.cp, cps);
    const vehicles = this.ai.map((a) => a.v);
    for (const a of this.ai) {
      const ap = this.progressOf(a.v.pos, a.cp, cps);
      const rubber = clamp(1 + (pp - ap) * 0.06, 0.94, 1.12);
      const inp = a.done ? { throttle: 0, brake: 0.6, steer: 0, handbrake: false, nitro: false } : a.drv.input(dt, [...vehicles, player], traffic, rubber);
      a.v.update(dt, inp, wetGrip);
      traffic.collideVehicle(a.v);
      a.v.sync(dt);
      if (!a.done && a.cp < cps.length) {
        const [cx, cz] = cps[a.cp];
        if (Math.hypot(a.v.pos.x - cx, a.v.pos.z - cz) < 12) { a.cp++; if (a.cp >= cps.length) { a.done = true; a.time = this.t; } }
      }
    }
    // car-to-car contact between racers and player
    const all = [player, ...vehicles];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const A = all[i], B = all[j];
      const dx = A.pos.x - B.pos.x, dz = A.pos.z - B.pos.z, d = Math.hypot(dx, dz);
      if (d < 2.3 && d > 1e-3) {
        const nx = dx / d, nz = dz / d, push = (2.3 - d) / 2;
        A.pos.x += nx * push; A.pos.z += nz * push; B.pos.x -= nx * push; B.pos.z -= nz * push;
        const rvx = A.vel.x - B.vel.x, rvz = A.vel.y - B.vel.y, vn = rvx * nx + rvz * nz;
        if (vn < 0) {
          const j2 = -vn * 0.65;
          A.vel.x += nx * j2; A.vel.y += nz * j2; B.vel.x -= nx * j2; B.vel.y -= nz * j2;
          if (A === player && -vn > 3) this.ctx.onContact?.(-vn);
        }
      }
    }
  }

  finishPlayer() {
    const e = this.event;
    const t = this.t;
    const best = this.bestTimes[e.id];
    if (!best || t < best) { this.bestTimes[e.id] = t; localStorage.setItem('nk_best', JSON.stringify(this.bestTimes)); }
    if (e.type === 'timeattack') {
      const ok = t <= e.limit;
      return this.end({ title: ok ? 'TIME ATTACK CLEARED' : 'TIME UP', lines: [`Time ${fmt(t)}  (limit ${fmt(e.limit)})`, `Best ${fmt(this.bestTimes[e.id])}`], reward: ok ? e.reward : 0, medal: ok ? 'GOLD' : null });
    }
    const pos = this.position || 1;
    const place = ['1st', '2nd', '3rd', '4th', '5th'][pos - 1];
    this.end({ title: pos === 1 ? 'VICTORY' : `FINISHED ${place}`, lines: [`Time ${fmt(t)}`, `Best ${fmt(this.bestTimes[e.id])}`, `Top speed ${Math.round(this.maxSpeed)} km/h`], reward: Math.round(e.reward / pos), medal: pos === 1 ? 'GOLD' : pos === 2 ? 'SILVER' : pos === 3 ? 'BRONZE' : null });
  }

  hudInfo() {
    const e = this.event;
    if (!e || this.state === 'free') return null;
    const cps = this.checkpoints;
    const info = { name: e.name, type: e.type, t: this.t };
    if (e.type === 'drift') { info.score = this.score; info.left = Math.max(0, e.duration - this.t); info.target = e.target; }
    else if (e.type === 'timeattack') { info.left = Math.max(0, e.limit - this.t); info.cp = `${Math.min(this.cp, cps.length - 1)}/${cps.length - 1}`; }
    else if (e.type === 'speedtrap') { info.target = e.target; }
    else { info.pos = this.position || 1; info.of = this.ai.length + 1; info.cp = `${Math.min(this.cp, cps.length - 1)}/${cps.length - 1}`; }
    return info;
  }
}

export const fmt = (t) => {
  if (t === undefined || t === null) return '--:--.--';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
};
