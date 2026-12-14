// Animated pedestrians: one instanced mesh, limbs swung in the vertex shader,
// clear umbrellas opened when it rains. Peds loop around nearby blocks.
import * as THREE from 'three/webgpu';
import {
  float, vec3, attribute, instanceIndex, hash, time, sin, cos, select, positionLocal, abs, mix, step, uniform,
} from 'three/tsl';
import { env } from './env.js';
import { HALF, PITCH, ROAD_HW, SETBACK, CURB, N } from './constants.js';

function personGeometry() {
  const parts = [];
  const add = (geo, part, x, y, z) => {
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    geo.setAttribute('part', new THREE.Float32BufferAttribute(new Array(n).fill(part), 1));
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'part'].includes(k)) geo.deleteAttribute(k);
    parts.push(geo.index ? geo.toNonIndexed() : geo);
  };
  add(new THREE.BoxGeometry(0.42, 0.62, 0.24), 0, 0, 1.22, 0);           // torso
  add(new THREE.BoxGeometry(0.36, 0.2, 0.22), 7, 0, 0.88, 0);            // hips
  add(new THREE.SphereGeometry(0.12, 8, 6), 6, 0, 1.68, 0);              // head
  add(new THREE.SphereGeometry(0.13, 8, 4, 0, Math.PI * 2, 0, 1.6), 8, 0, 1.7, -0.01); // hair
  add(new THREE.BoxGeometry(0.15, 0.84, 0.16), 1, -0.1, 0.48, 0);        // legs
  add(new THREE.BoxGeometry(0.15, 0.84, 0.16), 2, 0.1, 0.48, 0);
  add(new THREE.BoxGeometry(0.11, 0.62, 0.12), 3, -0.28, 1.18, 0);       // arms
  add(new THREE.BoxGeometry(0.11, 0.62, 0.12), 4, 0.28, 1.18, 0);
  add(new THREE.ConeGeometry(0.55, 0.28, 12, 1, true), 5, 0.25, 2.1, 0.05); // umbrella canopy
  add(new THREE.CylinderGeometry(0.012, 0.012, 0.8, 4), 5, 0.25, 1.7, 0.05);
  const total = parts.reduce((a, g) => a + g.attributes.position.count, 0);
  const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), part = new Float32Array(total);
  let o = 0;
  for (const g of parts) {
    pos.set(g.attributes.position.array, o * 3); nor.set(g.attributes.normal.array, o * 3); part.set(g.attributes.part.array, o);
    o += g.attributes.position.count;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('part', new THREE.BufferAttribute(part, 1));
  return g;
}

export class Crowd {
  constructor(scene, count) {
    this.count = count;
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.8, side: THREE.DoubleSide });
    const part = attribute('part', 'float');
    const s = hash(float(instanceIndex).mul(1.37));
    const ph = s.mul(6.283).add(time.mul(mix(6.5, 8.0, hash(float(instanceIndex).mul(2.1)))));
    const sw = sin(ph);
    const is = (k) => abs(part.sub(k)).lessThan(0.5);
    const ang = select(is(1), sw.mul(0.55), select(is(2), sw.mul(-0.55), select(is(3), sw.mul(-0.45), select(is(4), sw.mul(0.45), float(0)))));
    const pivot = select(part.lessThan(2.5), float(0.9), float(1.48));
    const p = positionLocal;
    const y = p.y.sub(pivot);
    const ca = cos(ang), sa = sin(ang);
    let np = vec3(p.x, y.mul(ca).sub(p.z.mul(sa)).add(pivot), y.mul(sa).add(p.z.mul(ca)));
    // umbrella opens with rain; the umbrella arm raises
    const umb = step(0.15, env.rain);
    np = select(is(5), np.mul(umb), np);
    const bob = abs(sw).mul(0.035);
    m.positionNode = np.add(vec3(0, bob, 0));
    const pal = [vec3(0.08, 0.08, 0.09), vec3(0.6, 0.6, 0.62), vec3(0.12, 0.16, 0.3), vec3(0.45, 0.12, 0.1), vec3(0.75, 0.7, 0.6), vec3(0.2, 0.3, 0.22), vec3(0.85, 0.85, 0.85)];
    const k = hash(float(instanceIndex).mul(4.7)).mul(7.0).floor();
    let top = pal[0];
    pal.forEach((c, i) => { top = select(k.equal(float(i)), c, top); });
    const pants = mix(vec3(0.05, 0.05, 0.07), vec3(0.2, 0.22, 0.3), hash(float(instanceIndex).mul(8.1)));
    const skin = mix(vec3(0.85, 0.65, 0.5), vec3(0.55, 0.38, 0.28), hash(float(instanceIndex).mul(5.3)));
    const col = select(is(6), skin, select(is(8), vec3(0.03, 0.025, 0.02), select(is(5), vec3(0.85, 0.9, 0.95),
      select(part.greaterThan(0.5).and(part.lessThan(2.5)).or(is(7)), pants, top))));
    m.colorNode = col;
    m.emissiveNode = select(is(5), vec3(0.25, 0.28, 0.35).mul(env.night), vec3(0));
    this.mesh = new THREE.InstancedMesh(personGeometry(), m, count);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    scene.add(this.mesh);
    this.peds = [];
    for (let i = 0; i < count; i++) this.peds.push({ bi: 0, bj: 0, u: Math.random(), speed: 0, inset: 0, dx: 0, dz: 0, x: 0, z: 0 });
    this.mat = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(); this.v = new THREE.Vector3(); this.one = new THREE.Vector3(1, 1, 1);
    this.initialised = false;
  }

  assign(p, cbi, cbj) {
    // denser around the scramble crossing
    const r = Math.random() < 0.35 ? 1 : 2;
    p.bi = Math.max(0, Math.min(N - 1, cbi + Math.floor(Math.random() * (2 * r + 1)) - r));
    p.bj = Math.max(0, Math.min(N - 1, cbj + Math.floor(Math.random() * (2 * r + 1)) - r));
    p.u = Math.random();
    p.speed = (Math.random() < 0.5 ? 1 : -1) * (1.1 + Math.random() * 0.6) / ((PITCH - 2 * ROAD_HW) * 4);
    p.inset = ROAD_HW + 1.6 + Math.random() * (SETBACK - ROAD_HW - 2.4);
  }

  update(dt, car) {
    const cbi = Math.floor((car.pos.x + HALF) / PITCH), cbj = Math.floor((car.pos.z + HALF) / PITCH);
    for (let i = 0; i < this.count; i++) {
      const p = this.peds[i];
      if (!this.initialised || Math.abs(p.bi - cbi) > 2 || Math.abs(p.bj - cbj) > 2) this.assign(p, cbi, cbj);
      p.u = (p.u + p.speed * dt + 1) % 1;
      const x0 = -HALF + p.bi * PITCH + p.inset, z0 = -HALF + p.bj * PITCH + p.inset;
      const L = PITCH - 2 * p.inset;
      const t = p.u * 4, seg = Math.floor(t), f = t - seg;
      let x, z, hx, hz;
      if (seg === 0) { x = x0 + f * L; z = z0; hx = 1; hz = 0; }
      else if (seg === 1) { x = x0 + L; z = z0 + f * L; hx = 0; hz = 1; }
      else if (seg === 2) { x = x0 + L - f * L; z = z0 + L; hx = -1; hz = 0; }
      else { x = x0; z = z0 + L - f * L; hx = 0; hz = -1; }
      if (p.speed < 0) { hx = -hx; hz = -hz; }
      // dodge the player's car
      const ddx = x + p.dx - car.pos.x, ddz = z + p.dz - car.pos.z;
      const dd = Math.hypot(ddx, ddz);
      if (dd < 4.5 && car.speed > 2) { p.dx += (ddx / dd) * dt * 9; p.dz += (ddz / dd) * dt * 9; }
      p.dx *= Math.exp(-dt * 0.6); p.dz *= Math.exp(-dt * 0.6);
      p.x = x + p.dx; p.z = z + p.dz;
      this.v.set(p.x, CURB, p.z);
      this.q.setFromEuler(this.e.set(0, Math.atan2(hx, hz), 0));
      const sc = 0.92 + ((i * 7919) % 100) / 100 * 0.18;
      this.one.setScalar(sc);
      this.mesh.setMatrixAt(i, this.mat.compose(this.v, this.q, this.one));
    }
    this.initialised = true;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
