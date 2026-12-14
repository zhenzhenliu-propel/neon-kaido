// Ambient traffic: instanced cars that follow lanes (driving on the left), obey
// signals, turn at intersections, queue behind each other and react to hits.
import * as THREE from 'three/webgpu';
import { HALF, PITCH, ROAD_HW, LANES, N, roadLines, clamp, lerp } from './constants.js';
import { createCarVisual, simplifyGeometry } from './car.js';

const TYPES = [
  { node: 'car_taxi', paints: [0xf2c21b, 0x1a6b3a, 0x111111, 0xe8e2d0, 0x2b4a8a], w: 4, len: 4.6 },
  { node: 'car_kei', paints: [0xf4f4f0, 0xb8c2c8, 0x9fd0e8, 0xe8d8a8, 0x3a3a3a], w: 3, len: 3.4 },
  { node: 'car_hoshi', paints: [0x8a1a1a, 0x22252a, 0xd8d8d8, 0x23415e], w: 1.2, len: 4.3, wheel: 'wheel_sport' },
  { node: 'car_kaze', paints: [0x0e0e10, 0x6a6e72, 0xf0f0f0, 0x5a1020], w: 1, len: 4.5, wheel: 'wheel_sport' },
];

function signalState(axis, ph) { // 0 green, 1 amber, 2 red
  if (axis === 'x') return ph < 0.42 ? 0 : ph < 0.5 ? 1 : 2;
  return ph < 0.5 ? 2 : ph < 0.92 ? 0 : 1;
}

const headingOf = (axis, dir) => axis === 'x' ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : (dir > 0 ? 0 : Math.PI);

export class Traffic {
  constructor(scene, library, count) {
    this.scene = scene;
    this.cars = [];
    this.meshes = [];
    const totalW = TYPES.reduce((a, t) => a + t.w, 0);
    const per = TYPES.map((t) => Math.round((count * t.w) / totalW));
    this.types = TYPES.map((t, ti) => {
      const vis = createCarVisual(null, 0xffffff, { traffic: t.node });
      // bake the visual (body + static wheels) into per-material instanced meshes
      vis.root.updateMatrixWorld(true);
      const byMat = new Map();
      vis.root.traverse((o) => {
        if (!o.isMesh) return;
        const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
        if (!byMat.has(o.material)) byMat.set(o.material, []);
        byMat.get(o.material).push(g);
      });
      const parts = [];
      const cheapPaint = new THREE.MeshStandardNodeMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.3 });
      for (let [mat, list] of byMat) {
        let merged = list.length === 1 ? list[0] : mergeList(list);
        if (merged.index && merged.index.count > 600) merged = simplifyGeometry(merged, mat === vis.mats.Paint || mat === vis.mats.Glass ? 0.14 : 0.25, 0.03);
        const isPaint = mat === vis.mats.Paint;
        if (isPaint) mat = cheapPaint;
        else if (mat.isMeshPhysicalNodeMaterial) mat = new THREE.MeshStandardNodeMaterial({ color: mat.color, roughness: mat.roughness, metalness: mat.metalness });
        const im = new THREE.InstancedMesh(merged, mat, per[ti]);
        im.castShadow = false;
        im.receiveShadow = false;
        im.frustumCulled = false;
        if (isPaint) for (let i = 0; i < per[ti]; i++) im.setColorAt(i, new THREE.Color(t.paints[i % t.paints.length]));
        scene.add(im);
        parts.push(im);
      }
      return { ...t, parts, count: per[ti] };
    });
    this.types.forEach((t, ti) => {
      for (let i = 0; i < t.count; i++) this.cars.push(this.makeCar(ti, i));
    });
    this.tmpM = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(); this.one = new THREE.Vector3(1, 1, 1); this.p = new THREE.Vector3();
  }

  makeCar(ti, index) {
    return { ti, index, x: 0, z: 0, heading: 0, speed: 0, cruise: 0, axis: 'x', dir: 1, line: 0, lane: 0, s: 0,
      turn: null, knocked: 0, vx: 0, vz: 0, spin: 0, alive: false, len: TYPES[ti].len };
  }

  spawn(c, px, pz, minD = 90, maxD = 260) {
    for (let tries = 0; tries < 30; tries++) {
      const axis = Math.random() < 0.5 ? 'x' : 'z';
      const line = roadLines[Math.floor(Math.random() * roadLines.length)];
      const s = -HALF + Math.random() * HALF * 2;
      const dir = Math.random() < 0.5 ? 1 : -1;
      const lane = Math.random() < 0.5 ? 0 : 1;
      const off = LANES[lane];
      const x = axis === 'x' ? s : line + (dir > 0 ? off : -off);
      const z = axis === 'x' ? line + (dir > 0 ? -off : off) : s;
      const d = Math.hypot(x - px, z - pz);
      if (d < minD || d > maxD) continue;
      // avoid spawning inside an intersection
      const ls = ((s + HALF) % PITCH + PITCH) % PITCH;
      if (Math.min(ls, PITCH - ls) < ROAD_HW + 6) continue;
      if (this.cars.some((o) => o.alive && Math.hypot(o.x - x, o.z - z) < 12)) continue;
      Object.assign(c, { axis, line, s, dir, lane, x, z, heading: headingOf(axis, dir), cruise: 9 + Math.random() * 6, speed: 8, turn: null, knocked: 0, alive: true });
      return;
    }
  }

  lanePos(axis, dir, line, lane, s) {
    const off = LANES[lane];
    return axis === 'x' ? [s, line + (dir > 0 ? -off : off)] : [line + (dir > 0 ? off : -off), s];
  }

  update(dt, player, signalPhase, others = []) {
    const px = player.pos.x, pz = player.pos.z;
    for (const c of this.cars) {
      if (!c.alive) { this.spawn(c, px, pz, 40, 220); continue; }
      const d = Math.hypot(c.x - px, c.z - pz);
      if (d > 300) { c.alive = false; this.spawn(c, px, pz); continue; }

      if (c.knocked > 0) { // free sliding after a hit
        c.knocked -= dt;
        c.x += c.vx * dt; c.z += c.vz * dt; c.heading += c.spin * dt;
        const f = Math.exp(-dt * 1.6); c.vx *= f; c.vz *= f; c.spin *= Math.exp(-dt * 2);
        if (c.knocked <= 0) { if (d > 60) { c.alive = false; } else c.knocked = 0.5; }
        continue;
      }

      // --- desired speed: cruise, gap to leader, signals, player
      let target = c.cruise;
      const fwdX = Math.sin(c.heading), fwdZ = Math.cos(c.heading);
      const ahead = (ox, oz, minGap) => {
        const rx = ox - c.x, rz = oz - c.z;
        const along = rx * fwdX + rz * fwdZ;
        const lat = Math.abs(rx * fwdZ - rz * fwdX);
        if (along > 0 && along < 30 && lat < 2.2) target = Math.min(target, Math.max(0, (along - minGap) * 0.9));
      };
      for (const o of this.cars) if (o !== c && o.alive) ahead(o.x, o.z, 7);
      ahead(px, pz, 8);
      for (const o of others) ahead(o.pos.x, o.pos.z, 8);

      if (!c.turn) {
        // next intersection along travel direction
        const sNext = Math.ceil(((c.s + HALF) * c.dir + 0.01) / PITCH) * PITCH * c.dir - HALF * 1;
        const crossS = c.dir > 0 ? roadLines.find((v) => v > c.s + 0.01) : [...roadLines].reverse().find((v) => v < c.s - 0.01);
        if (crossS === undefined) { c.alive = false; continue; }
        const distToCross = (crossS - c.s) * c.dir;
        const stopAt = distToCross - (ROAD_HW + 6.2);
        const st = signalState(c.axis, signalPhase);
        if (stopAt > -0.5 && st !== 0 && !(st === 1 && stopAt < 4)) target = Math.min(target, Math.max(0, stopAt * 0.7));
        c.speed = lerp(c.speed, target, 1 - Math.exp(-dt * (target < c.speed ? 3.5 : 1.0)));
        c.s += c.speed * c.dir * dt;
        // entering the intersection: choose a manoeuvre
        if (distToCross <= ROAD_HW + 0.5) {
          const atEdge = (v) => Math.abs(v) > HALF - 1;
          const options = ['S', 'S', 'S', 'L', 'R'];
          let pick = options[Math.floor(Math.random() * options.length)];
          const ndir = pick === 'S' ? null : this.turnDir(c, pick);
          // validate exits that would leave the grid
          if (pick === 'S' && atEdge(crossS + c.dir * 1)) pick = Math.random() < 0.5 ? 'L' : 'R';
          const t = this.makeTurn(c, crossS, pick);
          if (t) c.turn = t;
        }
        const [x, z] = this.lanePos(c.axis, c.dir, c.line, c.lane, c.s);
        c.x = x; c.z = z; c.heading = headingOf(c.axis, c.dir);
      } else {
        const t = c.turn;
        c.speed = lerp(c.speed, Math.min(target, t.pick === 'S' ? c.cruise : 7.5), 1 - Math.exp(-dt * 2));
        t.u = Math.min(1, t.u + (c.speed * dt) / t.len);
        const u = t.u, iu = 1 - u;
        const x = iu * iu * t.p0[0] + 2 * iu * u * t.p1[0] + u * u * t.p2[0];
        const z = iu * iu * t.p0[1] + 2 * iu * u * t.p1[1] + u * u * t.p2[1];
        const dx = 2 * iu * (t.p1[0] - t.p0[0]) + 2 * u * (t.p2[0] - t.p1[0]);
        const dz = 2 * iu * (t.p1[1] - t.p0[1]) + 2 * u * (t.p2[1] - t.p1[1]);
        c.x = x; c.z = z; c.heading = Math.atan2(dx, dz);
        if (u >= 1) {
          Object.assign(c, { axis: t.axis, dir: t.dir, line: t.line, s: t.s });
          c.turn = null;
        }
      }
    }
    this.render();
  }

  makeTurn(c, crossS, pick) {
    const lane = c.lane;
    const [ex, ez] = this.lanePos(c.axis, c.dir, c.line, lane, c.s);
    let axis = c.axis, dir = c.dir, line = c.line, s;
    if (pick === 'S') {
      s = crossS + c.dir * (ROAD_HW + 0.5);
      if (Math.abs(crossS) > HALF - 1) return null;
    } else {
      // left turn in left-hand traffic: +x heading -> left is -z
      const leftOf = { 'x1': ['z', -1], 'x-1': ['z', 1], 'z1': ['x', 1], 'z-1': ['x', -1] };
      const [nAxis, nDirL] = leftOf[c.axis + c.dir];
      axis = nAxis; dir = pick === 'L' ? nDirL : -nDirL;
      line = crossS;
      s = c.line + dir * (ROAD_HW + 0.5);
      if (Math.abs(s) > HALF + 1) return null;
    }
    const [xx, zz] = this.lanePos(axis, dir, line, lane, s);
    let p1;
    if (pick === 'S') p1 = [(ex + xx) / 2, (ez + zz) / 2];
    else p1 = c.axis === 'x' ? [xx, ez] : [ex, zz];
    const len = Math.hypot(p1[0] - ex, p1[1] - ez) + Math.hypot(xx - p1[0], zz - p1[1]);
    return { p0: [ex, ez], p1, p2: [xx, zz], len: Math.max(1, len * 0.92), u: 0, axis, dir, line, s, pick };
  }
  turnDir() { return 0; }

  /** Collisions with a dynamic vehicle (player or AI). Returns impact speed for skill system. */
  collideVehicle(v, onHit) {
    let maxHit = 0;
    for (const c of this.cars) {
      if (!c.alive) continue;
      const dx = v.pos.x - c.x, dz = v.pos.z - c.z;
      if (dx * dx + dz * dz > 36) continue;
      // two circles per car vs three on the vehicle
      const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
      const vf = v.forward;
      const vh = v.visual.length / 2 - 0.85;
      for (const o of [-c.len / 2 + 0.9, c.len / 2 - 0.9]) {
        const cx = c.x + fx * o, cz = c.z + fz * o;
        for (const vo of [-vh, 0, vh]) {
          const ax = v.pos.x + vf[0] * vo, az = v.pos.z + vf[1] * vo;
          const ddx = ax - cx, ddz = az - cz, dd = Math.hypot(ddx, ddz);
          if (dd > 1.85 || dd < 1e-4) continue;
          const nx = ddx / dd, nz = ddz / dd;
          v.pos.x += nx * (1.85 - dd) * 0.7; v.pos.z += nz * (1.85 - dd) * 0.7;
          const cvx = c.knocked > 0 ? c.vx : Math.sin(c.heading) * c.speed;
          const cvz = c.knocked > 0 ? c.vz : Math.cos(c.heading) * c.speed;
          const hit = v.resolveImpulse(nx, nz, vo, 0.3, { x: cvx, y: cvz }, 0.45);
          if (hit > 0) {
            // knock the traffic car
            c.knocked = 3 + Math.random() * 2;
            c.vx = cvx - nx * hit * 1.1 + v.vel.x * 0.25; c.vz = cvz - nz * hit * 1.1 + v.vel.y * 0.25;
            c.spin = (Math.random() - 0.5) * hit * 0.25;
            c.turn = null;
            maxHit = Math.max(maxHit, hit);
          }
        }
      }
    }
    if (maxHit > 0) onHit?.(maxHit);
    return maxHit;
  }

  render() {
    const counters = this.types.map(() => 0);
    for (const c of this.cars) {
      const t = this.types[c.ti];
      const i = c.index;
      this.p.set(c.x, c.alive ? 0 : -50, c.z);
      this.q.setFromEuler(this.e.set(0, c.heading, 0));
      this.tmpM.compose(this.p, this.q, this.one);
      for (const m of t.parts) m.setMatrixAt(i, this.tmpM);
    }
    for (const t of this.types) for (const m of t.parts) m.instanceMatrix.needsUpdate = true;
  }
}

function mergeList(list) {
  // minimal merge (position + normal + index)
  let vcount = 0, icount = 0;
  for (const g of list) { vcount += g.attributes.position.count; icount += g.index ? g.index.count : g.attributes.position.count; }
  const pos = new Float32Array(vcount * 3), nor = new Float32Array(vcount * 3), idx = new Uint32Array(icount);
  let vo = 0, io = 0;
  for (const g of list) {
    pos.set(g.attributes.position.array, vo * 3);
    nor.set(g.attributes.normal.array, vo * 3);
    const n = g.attributes.position.count;
    if (g.index) { for (let k = 0; k < g.index.count; k++) idx[io + k] = g.index.array[k] + vo; io += g.index.count; }
    else { for (let k = 0; k < n; k++) idx[io + k] = k + vo; io += n; }
    vo += n;
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}
