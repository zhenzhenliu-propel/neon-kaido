// Car models (from the Blender-built GLB) and vehicle dynamics.
import * as THREE from 'three/webgpu';
import { uniform, vec3, float, mix, uv, length, smoothstep, vec2 } from 'three/tsl';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, lerp, groundHeight, LIMIT } from './constants.js';
import { MeshoptSimplifier } from 'meshoptimizer';

/** Runtime LOD: collapse a merged car part to a fraction of its triangles. */
export function simplifyGeometry(g, ratio = 0.2, error = 0.02) {
  if (!MeshoptSimplifier.supported) return g;
  const idx = new Uint32Array(g.index.array);
  const pos = new Float32Array(g.attributes.position.array);
  const target = Math.max(3, Math.floor((idx.length * ratio) / 3) * 3);
  const [out, n] = MeshoptSimplifier.simplify(idx, pos, 3, target, error, ['Permissive']);
  const r = g.clone();
  r.setIndex(new THREE.BufferAttribute(out.slice(0, n), 1));
  return r;
}

// ---------------------------------------------------------------- specs
export const CARS = {
  kaze: {
    node: 'car_kaze', wheel: 'wheel_sport', name: 'KAZE GT-R34X', tag: 'Front-engine twin-turbo GT',
    mass: 1360, torque: 470, peakRpm: 5600, redline: 8000, idle: 900,
    gears: [3.4, 2.15, 1.55, 1.2, 0.97, 0.8], final: 3.9, a: 1.24, b: 1.38, h: 0.48,
    grip: 1.18, drag: 0.36, cyl: 6, turbo: true, color: 0x1d4fff, stats: [8, 7, 7],
  },
  raiden: {
    node: 'car_raiden', wheel: 'wheel_sport', name: 'RAIDEN RS-V', tag: 'Mid-engine V10 hypercar',
    mass: 1320, torque: 560, peakRpm: 6800, redline: 9000, idle: 1100,
    gears: [3.2, 2.15, 1.6, 1.26, 1.03, 0.86], final: 3.6, a: 1.48, b: 1.24, h: 0.42,
    grip: 1.26, drag: 0.32, cyl: 10, turbo: false, color: 0xff3b1f, stats: [10, 8, 5],
  },
  hoshi: {
    node: 'car_hoshi', wheel: 'wheel_sport', name: 'HOSHI 86 TRUENO', tag: 'Light rear-drive drift coupe',
    mass: 1180, torque: 330, peakRpm: 6900, redline: 8200, idle: 950,
    gears: [3.6, 2.2, 1.6, 1.25, 1.0, 0.84], final: 4.3, a: 1.25, b: 1.32, h: 0.46,
    grip: 1.12, drag: 0.34, cyl: 4, turbo: false, color: 0xf2f2f0, stats: [6, 9, 10],
  },
};
export const PAINTS = [0x1d4fff, 0xff3b1f, 0xf2f2f0, 0x111114, 0xffc21a, 0x19c46b, 0x9b30ff, 0xff4fa6, 0x6b7b88, 0x0fd6ff];

// ---------------------------------------------------------------- materials
function makeMaterials(paintColor) {
  const brake = uniform(0);
  const reverse = uniform(0);
  const head = uniform(1);
  const paint = new THREE.MeshPhysicalNodeMaterial({
    color: paintColor, metalness: 0.55, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.03,
  });
  const tail = new THREE.MeshStandardNodeMaterial({ color: 0x300000, roughness: 0.2 });
  tail.emissiveNode = vec3(1.0, 0.02, 0.01).mul(mix(float(1.6), float(9.0), brake));
  const headM = new THREE.MeshStandardNodeMaterial({ color: 0xffffff, roughness: 0.1 });
  headM.emissiveNode = vec3(1.0, 0.96, 0.88).mul(head.mul(9.0).add(0.4));
  const ind = new THREE.MeshStandardNodeMaterial({ color: 0x664400, roughness: 0.2 });
  ind.emissiveNode = vec3(1.0, 0.45, 0.0).mul(0.6);
  const sign = new THREE.MeshStandardNodeMaterial({ color: 0xffd060, roughness: 0.3 });
  sign.emissiveNode = vec3(1.0, 0.7, 0.2).mul(2.0);
  const mats = {
    Paint: paint,
    Glass: new THREE.MeshPhysicalNodeMaterial({ color: 0x05070a, metalness: 0.0, roughness: 0.02, clearcoat: 1 }),
    Trim: new THREE.MeshStandardNodeMaterial({ color: 0x0b0b0c, roughness: 0.55 }),
    Chrome: new THREE.MeshStandardNodeMaterial({ color: 0xeeeeee, metalness: 1, roughness: 0.08 }),
    HeadLight: headM, TailLight: tail, Indicator: ind,
    Rubber: new THREE.MeshStandardNodeMaterial({ color: 0x111111, roughness: 0.9 }),
    Rim: new THREE.MeshStandardNodeMaterial({ color: 0xa8acb2, metalness: 1, roughness: 0.22 }),
    Disc: new THREE.MeshStandardNodeMaterial({ color: 0x555555, metalness: 1, roughness: 0.4 }),
    Caliper: new THREE.MeshStandardNodeMaterial({ color: 0xd8180c, roughness: 0.35 }),
    Carbon: new THREE.MeshStandardNodeMaterial({ color: 0x0c0c0e, metalness: 0.4, roughness: 0.28 }),
    Plate: new THREE.MeshStandardNodeMaterial({ color: 0xe8e8dc, roughness: 0.4 }),
    TaxiSign: sign,
  };
  return { mats, brake, reverse, head };
}

// ---------------------------------------------------------------- model library
let library = null;
export async function loadCarLibrary(url) {
  await MeshoptSimplifier.ready;
  const gltf = await new GLTFLoader().loadAsync(url);
  gltf.scene.updateMatrixWorld(true);
  const lib = {};
  for (const root of gltf.scene.children) {
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const byMat = {};
    const anchors = {};
    root.traverse((o) => {
      if (o.name.startsWith('wheel_') && !o.isMesh && o !== root) {
        anchors[o.name.slice(6)] = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(inv);
      }
      if (!o.isMesh) return;
      let n = o; let skip = false;
      while (n && n !== root) { if (/^skirt/.test(n.name)) skip = true; n = n.parent; }
      if (skip) return;
      const name = o.material.name || 'Trim';
      const g = o.geometry.clone();
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
      g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld));
      (byMat[name] ||= []).push(g);
    });
    const parts = {};
    for (const [k, list] of Object.entries(byMat)) parts[k] = mergeGeometries(list, false);
    const box = new THREE.Box3();
    for (const g of Object.values(parts)) { g.computeBoundingBox(); box.union(g.boundingBox); }
    lib[root.name] = { parts, anchors, radius: root.userData.wheel_radius || 0.33, box };
  }
  library = lib;
  return lib;
}

/** Builds a visual car. Returns object with root group and handles for animation. */
export function createCarVisual(specKey, paint, { traffic = null } = {}) {
  const spec = CARS[specKey] || null;
  const nodeName = spec ? spec.node : traffic;
  const def = library[nodeName];
  const wheelDef = library[spec ? spec.wheel : 'wheel_basic'];
  const { mats, brake, head } = makeMaterials(paint);
  const root = new THREE.Group();
  const model = new THREE.Group();
  model.rotation.y = -Math.PI / 2;     // model +X forward -> world +Z forward
  root.add(model);
  const body = new THREE.Group();
  model.add(body);
  for (const [k, g] of Object.entries(def.parts)) {
    const m = new THREE.Mesh(g, mats[k] || mats.Trim);
    m.castShadow = k === 'Paint' || k === 'Glass';
    m.receiveShadow = false;
    body.add(m);
  }
  // soft contact shadow so the car sits on the road
  const shGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const shMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, color: 0x000000 });
  const q = uv().sub(0.5).mul(vec2(2.0, 2.0));
  shMat.opacityNode = smoothstep(1.0, 0.35, length(q.mul(vec2(1.0, 1.0)))).mul(0.75);
  const shadow = new THREE.Mesh(shGeo, shMat);
  shadow.scale.set((def.box.max.x - def.box.min.x) * 1.12, 1, (def.box.max.z - def.box.min.z) * 1.25);
  shadow.position.y = 0.02;
  shadow.renderOrder = 1;
  model.add(shadow);
  const wheels = [];
  for (const tag of ['FL', 'FR', 'RL', 'RR']) {
    const a = def.anchors[tag];
    if (!a) continue;
    const pivot = new THREE.Group();
    pivot.position.copy(a);
    const spin = new THREE.Group();
    const right = tag[1] === 'R';
    spin.rotation.y = right ? Math.PI : 0;
    spin.scale.setScalar(def.radius);
    for (const [k, g] of Object.entries(wheelDef.parts)) {
      const m = new THREE.Mesh(g, mats[k] || mats.Trim);
      m.castShadow = k === 'Rubber';
      spin.add(m);
    }
    pivot.add(spin);
    model.add(pivot);
    wheels.push({ pivot, spin, right, front: tag[0] === 'F', baseY: a.y });
  }
  return { root, model, body, wheels, brake, head, mats, def, length: def.box.max.x - def.box.min.x, width: def.box.max.z - def.box.min.z };
}

// ---------------------------------------------------------------- physics
const pac = (a, B = 9.0, C = 1.32) => Math.sin(C * Math.atan(B * a));

export class Vehicle {
  constructor(specKey, paint, colliders) {
    this.key = specKey;
    this.spec = CARS[specKey];
    this.visual = createCarVisual(specKey, paint);
    this.root = this.visual.root;
    this.colliders = colliders;
    const s = this.spec;
    this.L = s.a + s.b;
    this.Iz = s.mass * (4.4 * 4.4 + 1.85 * 1.85) / 12 * 1.1;
    this.r = this.visual.def.radius;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector2(); // x, z world
    this.heading = 0; this.yawRate = 0;
    this.steer = 0; this.gear = 1; this.rpm = s.idle; this.shiftT = 0;
    this.throttle = 0; this.brake = 0; this.handbrake = 0; this.nitro = 0; this.nitroFuel = 1;
    this.ax = 0; this.ay = 0; this.pitch = 0; this.roll = 0; this.pitchV = 0; this.rollV = 0; this.heave = 0; this.heaveV = 0;
    this.wheelSpin = 0; this.slipRear = 0; this.slipFront = 0; this.drift = 0; this.wheelspin = 0;
    this.speed = 0; this.vLong = 0; this.vLat = 0; this.beta = 0;
    this.impact = 0; this.lastImpact = 0; this.onImpact = null;
    this.surfaceGrip = 1; this.reverse = false; this.grounded = true;
    this.tmp = [];
    this.radius = 0.95;
  }

  place(x, z, heading) {
    this.pos.set(x, groundHeight(x, z), z);
    this.heading = heading; this.vel.set(0, 0); this.yawRate = 0; this.steer = 0; this.gear = 1; this.rpm = this.spec.idle;
    this.sync(0);
  }

  get forward() { return [Math.sin(this.heading), Math.cos(this.heading)]; }

  torqueAt(rpm) {
    const s = this.spec;
    const x = rpm / s.peakRpm;
    let k;
    if (x < 1) k = 0.5 + 0.5 * Math.sin(Math.min(1, x) * Math.PI / 2) ** 0.8;
    else k = 1 - 0.55 * ((rpm - s.peakRpm) / (s.redline - s.peakRpm)) ** 2;
    if (s.turbo) k *= clamp((rpm - 2200) / 1800, 0.55, 1);
    return s.torque * Math.max(0.2, k);
  }

  /** input: {throttle, brake, steer(-1..1, +left), handbrake, nitro} */
  update(dt, input, wetGrip = 1) {
    const s = this.spec;
    const [fx, fz] = this.forward;
    const lx = Math.cos(this.heading), lz = -Math.sin(this.heading); // local +X (left)
    let vL = this.vel.x * fx + this.vel.y * fz;
    let vT = this.vel.x * lx + this.vel.y * lz;
    const speed = Math.hypot(vL, vT);
    this.speed = speed;

    // --- inputs, reverse logic
    let thr = input.throttle, brk = input.brake;
    if (this.reverse) {
      if (input.throttle > 0.1 && vL > -1) this.reverse = false;
      else { thr = input.brake; brk = input.throttle; }
    } else if (input.brake > 0.1 && Math.abs(vL) < 1.2 && input.throttle < 0.1) this.reverse = true;
    this.throttle = lerp(this.throttle, thr, 1 - Math.exp(-dt * 12));
    this.brake = brk;
    this.handbrake = input.handbrake;
    this.nitro = input.nitro && this.nitroFuel > 0.01 && thr > 0.3 && !this.reverse ? 1 : 0;
    this.nitroFuel = clamp(this.nitroFuel - this.nitro * dt * 0.22, 0, 1);

    // --- steering: speed-sensitive with counter-steer assist
    const beta = speed > 2 ? Math.atan2(vT, Math.abs(vL)) : 0;
    this.beta = beta;
    const maxSteer = lerp(0.62, 0.13, clamp(speed / 55, 0, 1));
    let target = input.steer * maxSteer;
    const assist = clamp(speed / 12, 0, 1) * (input.handbrake ? 0.25 : 0.55);
    target += beta * assist * (vL >= 0 ? 1 : -1);
    target = clamp(target, -0.7, 0.7);
    const rate = Math.abs(input.steer) > 0.05 ? 4.2 : 6.5;
    this.steer += clamp(target - this.steer, -rate * dt, rate * dt);
    const delta = this.steer;

    // --- engine & gearbox
    const ratio = s.gears[this.gear - 1] * s.final;
    const wheelRpm = Math.abs(vL) / this.r * 60 / (2 * Math.PI);
    let rpmTarget = Math.max(s.idle, wheelRpm * ratio);
    if (this.shiftT > 0) this.shiftT -= dt;
    // rear wheelspin raises revs above road speed
    rpmTarget = Math.max(rpmTarget, s.idle + this.wheelspin * (s.redline - s.idle) * 0.9);
    if (speed < 3 && thr > 0.1) rpmTarget = Math.max(rpmTarget, lerp(s.idle, s.peakRpm * 0.85, thr));
    this.rpm = lerp(this.rpm, Math.min(rpmTarget, s.redline + 150), 1 - Math.exp(-dt * 14));
    if (!this.reverse && this.shiftT <= 0) {
      if (this.rpm > s.redline * 0.95 && this.gear < s.gears.length && thr > 0.2) { this.gear++; this.shiftT = 0.18; this.onShift?.(1); }
      else if (this.rpm < s.peakRpm * 0.52 && this.gear > 1) { this.gear--; this.shiftT = 0.12; this.onShift?.(-1); }
    }
    if (this.reverse) this.gear = 1;
    const limiter = this.rpm > s.redline ? 0 : 1;
    let engineF = this.torqueAt(this.rpm) * ratio * 0.88 / this.r * this.throttle * limiter * (this.shiftT > 0 ? 0.15 : 1);
    if (this.reverse) engineF = vL < -9 ? 0 : -Math.min(engineF, 5000);
    engineF *= 1 + this.nitro * 0.6;

    // --- loads with longitudinal transfer
    const g = 9.81, m = s.mass;
    const Nf = Math.max(200, m * g * s.b / this.L - s.h / this.L * m * this.ax);
    const Nr = Math.max(200, m * g * s.a / this.L + s.h / this.L * m * this.ax);
    const mu = s.grip * wetGrip * this.surfaceGrip;

    // --- longitudinal forces
    const dir = Math.sign(vL) || 1;
    const brakeF = brk * mu * (Nf + Nr) * 0.95;
    const hbF = input.handbrake ? mu * Nr * 0.9 : 0;
    let Fdrive = engineF;
    const tractionMax = mu * Nr * 1.05;
    this.wheelspin = lerp(this.wheelspin, clamp((Math.abs(Fdrive) - tractionMax) / tractionMax, 0, 1) * (speed < 25 ? 1 : 0.4), 1 - Math.exp(-dt * 6));
    Fdrive = clamp(Fdrive, -tractionMax, tractionMax);
    const Fx_r = Fdrive - (hbF + brakeF * 0.4) * dir * (Math.abs(vL) > 0.3 ? 1 : Math.abs(vL) / 0.3);
    const Fx_f = -brakeF * 0.6 * dir * (Math.abs(vL) > 0.3 ? 1 : Math.abs(vL) / 0.3);

    // --- lateral tyre forces
    const vLabs = Math.max(Math.abs(vL), 1.5);
    const aF = Math.atan2(vT + s.a * this.yawRate, vLabs) - delta * dir;
    const aR = Math.atan2(vT - s.b * this.yawRate, vLabs);
    let muR = mu * (input.handbrake ? 0.42 : 1);
    // friction circle: drive/brake force eats rear lateral grip
    const usedR = Math.min(0.95, Math.abs(Fx_r) / (mu * Nr));
    let Fyr = -muR * Nr * pac(aR) * Math.sqrt(1 - (usedR * 0.72) ** 2);
    const usedF = Math.min(0.9, Math.abs(Fx_f) / (mu * Nf));
    let Fyf = -mu * Nf * pac(aF) * Math.sqrt(1 - usedF * usedF);
    this.slipFront = Math.abs(aF); this.slipRear = Math.abs(aR);

    // --- body forces
    const drag = s.drag * 1.2 * 0.5 * 2.0 * speed;
    const roll = 12 * dir + 0.015 * m * (vL / 30);
    let Flong = Fx_r + Fx_f * Math.cos(delta) - Fyf * Math.sin(delta) - drag * vL - (Math.abs(vL) > 0.2 ? roll : vL * 40);
    let Flat = Fyr + Fyf * Math.cos(delta) + Fx_f * Math.sin(delta) - drag * vT;
    // drift sustain: while sliding with throttle, convert some lateral energy to forward drive
    this.drift = speed > 9 && Math.abs(beta) > 0.2 && !this.reverse ? Math.min(1, (Math.abs(beta) - 0.2) * 3) : 0;
    if (this.drift > 0 && Math.abs(beta) < 0.9) Flong += this.drift * this.throttle * m * 1.3;

    const torque = s.a * (Fyf * Math.cos(delta) + Fx_f * Math.sin(delta)) - s.b * Fyr;
    this.yawRate += (torque / this.Iz) * dt;
    // low-speed kinematic blend keeps parking manoeuvres sane
    const kin = clamp(speed / 5, 0, 1);
    const yawKin = vL * Math.tan(delta) / this.L;
    this.yawRate = lerp(yawKin, this.yawRate, kin);
    this.yawRate *= Math.exp(-dt * (input.handbrake ? 0.25 : 0.9));

    const ax = Flong / m, ay = Flat / m;
    vL += ax * dt; vT += ay * dt;
    if (kin < 1) vT *= Math.exp(-dt * 8 * (1 - kin));
    this.ax = lerp(this.ax, ax, 1 - Math.exp(-dt * 8));
    this.ay = lerp(this.ay, ay + vL * this.yawRate, 1 - Math.exp(-dt * 8));
    this.vel.set(vL * fx + vT * lx, vL * fz + vT * lz);
    this.heading += this.yawRate * dt;
    this.vLong = vL; this.vLat = vT;

    // --- integrate & collide
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.y * dt;
    this.collide();
    const gh = groundHeight(this.pos.x, this.pos.z);
    this.pos.y = lerp(this.pos.y, gh, 1 - Math.exp(-dt * 25));
    if (Math.abs(gh - this.pos.y) > 0.05) this.heaveV += (gh > this.pos.y ? 1.2 : -0.6);

    // --- visual suspension
    const kS = 60, cS = 9;
    this.pitchV += (-this.ax * 0.0045 - this.pitch * kS - this.pitchV * cS) * dt;
    this.pitch += this.pitchV * dt;
    this.rollV += (this.ay * 0.0055 - this.roll * kS - this.rollV * cS) * dt;
    this.roll += this.rollV * dt;
    this.heaveV += (-this.heave * 120 - this.heaveV * 10) * dt;
    this.heave += this.heaveV * dt;
    this.wheelSpin += (vL / this.r + this.wheelspin * 40 * dir) * dt;
    this.impact = Math.max(0, this.impact - dt * 2);
  }

  collide() {
    const [fx, fz] = this.forward;
    const half = this.visual.length / 2 - 0.85;
    const offs = [-half, 0, half];
    this.colliders.query(this.pos.x, this.pos.z, 4, this.tmp);
    for (const o of offs) {
      const cx = this.pos.x + fx * o, cz = this.pos.z + fz * o;
      for (const b of this.tmp) {
        const px = clamp(cx, b.x0, b.x1), pz = clamp(cz, b.z0, b.z1);
        let dx = cx - px, dz = cz - pz;
        let d2 = dx * dx + dz * dz;
        const r = this.radius;
        if (d2 >= r * r) continue;
        let d = Math.sqrt(d2), nx, nz;
        if (d < 1e-4) { // centre inside: push out along least penetration
          const pen = [cx - b.x0, b.x1 - cx, cz - b.z0, b.z1 - cz];
          const k = pen.indexOf(Math.min(...pen));
          nx = [-1, 1, 0, 0][k]; nz = [0, 0, -1, 1][k]; d = -pen[k];
        } else { nx = dx / d; nz = dz / d; }
        const push = r - d;
        this.pos.x += nx * push; this.pos.z += nz * push;
        this.resolveImpulse(nx, nz, o, 0.25);
      }
    }
    this.pos.x = clamp(this.pos.x, -LIMIT, LIMIT);
    this.pos.z = clamp(this.pos.z, -LIMIT, LIMIT);
  }

  resolveImpulse(nx, nz, offset, restitution, otherVel = null, massRatio = 1) {
    const [fx, fz] = this.forward;
    // velocity of the contact point
    const rx = fx * offset, rz = fz * offset;
    const cvx = this.vel.x + this.yawRate * rz;
    const cvz = this.vel.y - this.yawRate * rx;
    let rvx = cvx, rvz = cvz;
    if (otherVel) { rvx -= otherVel.x; rvz -= otherVel.y; }
    const vn = rvx * nx + rvz * nz;
    if (vn >= 0) return 0;
    const j = -(1 + restitution) * vn * massRatio;
    this.vel.x += j * nx; this.vel.y += j * nz;
    // scrape friction along the wall
    const tx = -nz, tz = nx;
    const vt = this.vel.x * tx + this.vel.y * tz;
    this.vel.x -= tx * vt * 0.08; this.vel.y -= tz * vt * 0.08;
    // spin from off-centre hits
    const cross = rz * nx - rx * nz;
    this.yawRate += cross * j * this.spec.mass / this.Iz * 0.5;
    const hit = Math.abs(vn);
    if (hit > 2) {
      this.impact = Math.min(1, this.impact + hit / 25);
      this.onImpact?.(hit, this.pos.x - nx * this.radius, this.pos.z - nz * this.radius);
    }
    return hit;
  }

  sync(dt) {
    const v = this.visual;
    this.root.position.copy(this.pos);
    this.root.rotation.y = this.heading;
    v.body.rotation.x = clamp(-this.roll, -0.09, 0.09);       // model space: X is forward -> roll
    v.body.rotation.z = clamp(this.pitch, -0.06, 0.06);
    v.body.position.y = this.heave * 0.4;
    for (const w of v.wheels) {
      w.pivot.rotation.y = w.front ? this.steer : 0;
      w.spin.rotation.z = (w.right ? 1 : -1) * this.wheelSpin;
      w.pivot.position.y = w.baseY + clamp((w.front ? 1 : -1) * this.pitch * 2.5 + (w.right ? -1 : 1) * this.roll * 3, -0.05, 0.05);
    }
    v.brake.value = this.brake > 0.05 || this.handbrake ? 1 : 0;
  }
}
