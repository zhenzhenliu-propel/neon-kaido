// Pooled billboard particles: tyre smoke, rain spray, sparks, nitro flames.
import * as THREE from 'three/webgpu';
import { instancedBufferAttribute, uv, length, smoothstep, float, vec3, attribute } from 'three/tsl';

class Pool {
  constructor(scene, count, additive, soft = true) {
    this.count = count;
    this.alpha = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    this.alpha.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.PlaneGeometry(1, 1);
    g.setAttribute('alpha', this.alpha);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
    const d = length(uv().sub(0.5)).mul(2.0);
    const shape = soft ? smoothstep(1.0, 0.0, d).pow(1.5) : smoothstep(1.0, 0.6, d);
    m.opacityNode = shape.mul(instancedBufferAttribute(this.alpha));
    this.mesh = new THREE.InstancedMesh(g, m, count);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
    this.p = [];
    for (let i = 0; i < count; i++) this.p.push({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 1, grow: 1, a: 1, r: 1, g: 1, b: 1, drag: 1, grav: 0 });
    this.next = 0;
    this.m = new THREE.Matrix4(); this.v = new THREE.Vector3(); this.s = new THREE.Vector3();
  }
  emit(o) {
    const p = this.p[this.next]; this.next = (this.next + 1) % this.count;
    Object.assign(p, { life: o.life, max: o.life, x: o.x, y: o.y, z: o.z, vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0,
      size: o.size || 1, grow: o.grow || 0, a: o.a ?? 1, r: o.r ?? 1, g: o.g ?? 1, b: o.b ?? 1, drag: o.drag ?? 1, grav: o.grav || 0 });
  }
  update(dt, camera) {
    const q = camera.quaternion;
    for (let i = 0; i < this.count; i++) {
      const p = this.p[i];
      if (p.life <= 0) { this.alpha.array[i] = 0; this.s.set(0, 0, 0); this.m.compose(this.v.set(0, -100, 0), q, this.s); this.mesh.setMatrixAt(i, this.m); continue; }
      p.life -= dt;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k; p.vy = p.vy * k - p.grav * dt; p.vz *= k;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.y < 0.05) { p.y = 0.05; p.vy *= -0.3; }
      const t = 1 - p.life / p.max;
      const size = p.size + p.grow * t;
      this.alpha.array[i] = p.a * (1 - t) * Math.min(1, t * 8);
      this.s.set(size, size, size);
      this.m.compose(this.v.set(p.x, p.y, p.z), q, this.s);
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.instanceColor.setXYZ(i, p.r, p.g, p.b);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }
}

export class FX {
  constructor(scene) {
    this.smoke = new Pool(scene, 260, false);
    this.glow = new Pool(scene, 220, true);
  }
  carEffects(dt, car, wet, night) {
    const [fx, fz] = car.forward;
    const lx = Math.cos(car.heading), lz = -Math.sin(car.heading);
    const rear = car.visual.length / 2 - 0.9;
    const slide = Math.max(0, (car.slipRear - 0.14) * 3) + car.wheelspin + (car.drift || 0) * 0.8;
    const amb = 0.25 + (1 - night) * 0.6;
    for (const side of [-1, 1]) {
      const x = car.pos.x - fx * rear + lx * side * 0.8, z = car.pos.z - fz * rear + lz * side * 0.8;
      if (slide > 0.3 && car.speed > 2 && Math.random() < Math.min(1, slide) * dt * 60 * 0.6) {
        const wetK = wet > 0.4;
        this.smoke.emit({ x, y: 0.3, z, vx: car.vel.x * 0.3 + (Math.random() - 0.5) * 2, vy: 0.8 + Math.random(), vz: car.vel.y * 0.3 + (Math.random() - 0.5) * 2,
          life: wetK ? 0.8 : 1.6 + Math.random(), size: 0.8, grow: wetK ? 3 : 6, a: wetK ? 0.25 : 0.45, r: amb, g: amb, b: amb * 1.05, drag: 1.4 });
      }
      // rain spray behind wheels
      if (wet > 0.3 && car.speed > 8 && Math.random() < dt * 60 * Math.min(1, car.speed / 40) * wet) {
        this.smoke.emit({ x, y: 0.25, z, vx: -fx * car.speed * 0.15 + car.vel.x * 0.5 + (Math.random() - 0.5) * 2, vy: 1 + Math.random() * 1.5,
          vz: -fz * car.speed * 0.15 + car.vel.y * 0.5 + (Math.random() - 0.5) * 2, life: 0.6, size: 0.6, grow: 2.5, a: 0.18, r: 0.55, g: 0.6, b: 0.7, drag: 2.5, grav: 4 });
      }
    }
    if (car.nitro) {
      for (const side of [-0.35, 0.35]) {
        const x = car.pos.x - fx * (car.visual.length / 2 + 0.1) + lx * side, z = car.pos.z - fz * (car.visual.length / 2 + 0.1) + lz * side;
        this.glow.emit({ x, y: 0.4, z, vx: car.vel.x - fx * 8, vy: 0, vz: car.vel.y - fz * 8, life: 0.12, size: 0.5, grow: -0.3, a: 1, r: 0.4, g: 0.6, b: 1.5, drag: 0 });
      }
    }
  }
  sparks(x, z, strength, vx = 0, vz = 0) {
    const n = Math.min(40, 6 + strength * 2);
    for (let i = 0; i < n; i++) {
      this.glow.emit({ x, y: 0.4 + Math.random() * 0.6, z, vx: vx * 0.3 + (Math.random() - 0.5) * 12, vy: Math.random() * 6, vz: vz * 0.3 + (Math.random() - 0.5) * 12,
        life: 0.3 + Math.random() * 0.4, size: 0.12, grow: 0, a: 1, r: 2.5, g: 1.4, b: 0.4, drag: 1.5, grav: 14 });
    }
  }
  update(dt, camera) { this.smoke.update(dt, camera); this.glow.update(dt, camera); }
}
