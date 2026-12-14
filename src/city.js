// Procedural Tokyo: roads, buildings, storefronts, neon, street furniture,
// elevated expressway and the collision grid. All instanced for speed.
import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, uniform, positionWorld, positionLocal, normalLocal, instanceIndex, hash,
  mix, step, smoothstep, fract, floor, abs, min, max, select, sin, cos, exp, pow, dot, normalize, length,
  cameraPosition, texture, uv, time, mod, instancedBufferAttribute, reflector, clamp, mx_noise_float,
  mx_fractal_noise_float, sign, attribute,
} from 'three/tsl';
import { env } from './env.js';
import {
  N, PITCH, HALF, ROAD_HW, WALK, SETBACK, CURB, rng, EXPRESSWAY_Z, EXPRESSWAY_H, roadLines,
} from './constants.js';
import { makeVerticalSigns, makeHorizontalSigns, makeStorefronts, makeAds } from './textures.js';

const R = rng(20491);
const pick = (a) => a[Math.floor(R() * a.length)];

// ------------------------------------------------------------------ layout
function district(cx, cz) {
  const d = Math.hypot(cx, cz);
  if (d < 170) return 'center';
  if (cx > 140) return 'east';
  if (cx < -140) return 'west';
  return 'mixed';
}

function splitLots(x0, z0, x1, z1, maxLot, out) {
  const w = x1 - x0, d = z1 - z0;
  if (w <= maxLot && d <= maxLot) { out.push([x0, z0, x1, z1]); return; }
  const t = 0.35 + R() * 0.3;
  if (w > d) { const xm = x0 + w * t; splitLots(x0, z0, xm, z1, maxLot, out); splitLots(xm, z0, x1, z1, maxLot, out); }
  else { const zm = z0 + d * t; splitLots(x0, z0, x1, zm, maxLot, out); splitLots(x0, zm, x1, z1, maxLot, out); }
}

export function generateLayout() {
  const buildings = [];
  const blocks = [];
  for (let bi = -1; bi <= N; bi++) for (let bj = -1; bj <= N; bj++) {
    const bx0 = -HALF + bi * PITCH, bz0 = -HALF + bj * PITCH;
    const x0 = bx0 + SETBACK, z0 = bz0 + SETBACK, x1 = bx0 + PITCH - SETBACK, z1 = bz0 + PITCH - SETBACK;
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const outer = bi < 0 || bi >= N || bj < 0 || bj >= N;
    const dist = outer ? 'outer' : district(cx, cz);
    blocks.push({ x0: bx0 + ROAD_HW, z0: bz0 + ROAD_HW, x1: bx0 + PITCH - ROAD_HW, z1: bz0 + PITCH - ROAD_HW, dist, outer });
    const lots = [];
    splitLots(x0, z0, x1, z1, outer ? 40 : dist === 'west' ? 20 : dist === 'east' ? 38 : 28, lots);
    for (const [lx0, lz0, lx1, lz1] of lots) {
      let h;
      if (outer) h = 35 + R() * 70;
      else if (dist === 'center') h = R() < 0.18 ? 110 + R() * 70 : 22 + R() * 60;
      else if (dist === 'east') h = R() < 0.3 ? 120 + R() * 90 : 40 + R() * 70;
      else if (dist === 'west') h = 9 + R() * 22;
      else h = 14 + R() * 46;
      if (Math.hypot((lx0 + lx1) / 2, (lz0 + lz1) / 2) < 60) h = Math.max(h, 50);
      const g = 0.25;
      buildings.push({
        x0: lx0 + g, z0: lz0 + g, x1: lx1 - g, z1: lz1 - g, h, dist,
        street: { w: Math.abs(lx0 - x0) < 0.5, e: Math.abs(lx1 - x1) < 0.5, n: Math.abs(lz0 - z0) < 0.5, s: Math.abs(lz1 - z1) < 0.5 },
        outer,
      });
    }
  }
  return { buildings, blocks };
}

// ------------------------------------------------------------------ collision grid
export class Colliders {
  constructor(cell = 48) { this.cell = cell; this.map = new Map(); this.list = []; }
  key(i, j) { return i * 73856093 ^ j * 19349663; }
  add(x0, z0, x1, z1, tag = 'wall') {
    const b = { x0, z0, x1, z1, tag };
    this.list.push(b);
    const c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++)
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) {
        const k = this.key(i, j);
        if (!this.map.has(k)) this.map.set(k, []);
        this.map.get(k).push(b);
      }
  }
  query(x, z, r, out) {
    out.length = 0;
    const c = this.cell;
    for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++)
      for (let j = Math.floor((z - r) / c); j <= Math.floor((z + r) / c); j++) {
        const arr = this.map.get(this.key(i, j));
        if (arr) for (const b of arr) if (!out.includes(b)) out.push(b);
      }
    return out;
  }
  /** Segment-vs-boxes test used by the camera. Returns fraction t (0..1) of first hit, or 1. */
  raycast(ax, az, bx, bz, ay = 0, by = 0) {
    let best = 1;
    const tmp = [];
    const mx = (ax + bx) / 2, mz = (az + bz) / 2, r = Math.hypot(bx - ax, bz - az) / 2 + 2;
    this.query(mx, mz, r, tmp);
    for (const b of tmp) {
      if (b.h !== undefined && Math.min(ay, by) > b.h) continue;
      let t0 = 0, t1 = 1;
      const dx = bx - ax, dz = bz - az;
      for (const [p, d, lo, hi] of [[ax, dx, b.x0 - 0.4, b.x1 + 0.4], [az, dz, b.z0 - 0.4, b.z1 + 0.4]]) {
        if (Math.abs(d) < 1e-6) { if (p < lo || p > hi) { t0 = 2; break; } continue; }
        let ta = (lo - p) / d, tb = (hi - p) / d;
        if (ta > tb) [ta, tb] = [tb, ta];
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        if (t0 > t1) break;
      }
      if (t0 <= t1 && t0 < best) best = t0;
    }
    return best;
  }
}

// ------------------------------------------------------------------ helpers
function instanced(geo, mat, count, { cast = false, receive = true } = {}) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, count));
  m.count = count;
  m.castShadow = cast; m.receiveShadow = receive;
  m.frustumCulled = false;
  return m;
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _e = new THREE.Euler();
function setM(mesh, i, x, y, z, sx, sy, sz, ry = 0) {
  _p.set(x, y, z); _s.set(sx, sy, sz); _q.setFromEuler(_e.set(0, ry, 0));
  mesh.setMatrixAt(i, _m.compose(_p, _q, _s));
}
const night = env.night;

// cheap value hash for 2D cells in TSL
const h2 = (a, b) => fract(sin(a.mul(127.1).add(b.mul(311.7))).mul(43758.5453));

// ------------------------------------------------------------------ materials
function buildingMaterial() {
  const m = new THREE.MeshStandardNodeMaterial();
  const seed = hash(float(instanceIndex).mul(1.731).add(3.17));
  const p = positionWorld;
  const nL = normalLocal;
  const sideX = abs(nL.x).greaterThan(0.5);
  const roof = abs(nL.y).greaterThan(0.5);
  const u = select(sideX, p.z, p.x);
  const style = floor(fract(seed.mul(3.31)).mul(3.0));
  const isGlass = style.equal(1);
  const isRibbon = style.equal(2);
  const colW = select(isGlass, float(1.6), mix(2.3, 3.6, fract(seed.mul(7.3))));
  const floorH = mix(3.2, 3.9, fract(seed.mul(13.7)));
  const cu = u.div(colW), cv = p.y.div(floorH);
  const fu = fract(cu), fv = fract(cv);
  const iu = floor(cu), iv = floor(cv);
  const mx = select(isGlass, float(0.05), select(isRibbon, float(0.0), float(0.2)));
  const lo = select(isGlass, float(0.06), float(0.3));
  const hi = select(isGlass, float(0.96), float(0.82));
  const face = nL.x.mul(1.3).add(nL.z.mul(2.7));
  const win = step(mx, fu).mul(step(fu, float(1).sub(mx))).mul(step(lo, fv)).mul(step(fv, hi))
    .mul(select(roof, float(0), float(1))).mul(step(4.6, p.y)).mul(step(attribute('position', 'vec3').y, 0.975));
  const r = h2(iu.add(face.mul(17.0)).add(seed.mul(911.0)), iv.add(seed.mul(331.0)));
  const litFrac = mix(0.2, 0.75, fract(seed.mul(5.1))).mul(env.windows);
  const lit = step(float(1).sub(litFrac), r);
  const warm = vec3(1.0, 0.6, 0.28), cool = vec3(0.62, 0.8, 1.0), tv = vec3(0.35, 0.45, 1.0);
  const wr = h2(r.mul(91.0), seed);
  const wc = select(wr.greaterThan(0.85), tv, select(wr.greaterThan(0.45), cool, warm));
  // curtain / interior depth variation inside each window
  const inner = mix(0.55, 1.0, smoothstep(0.0, 0.6, fv.sub(lo).div(hi.sub(lo))).mul(h2(r, iv)).add(0.4));
  const glow = wc.mul(lit).mul(win).mul(inner).mul(mix(0.08, 0.85, night));
  const palette = [vec3(0.32, 0.31, 0.3), vec3(0.42, 0.38, 0.32), vec3(0.18, 0.17, 0.17), vec3(0.55, 0.54, 0.5), vec3(0.24, 0.26, 0.3)];
  const pi = floor(fract(seed.mul(17.9)).mul(5.0));
  let facade = palette[0];
  for (let i = 1; i < palette.length; i++) facade = select(pi.equal(float(i)), palette[i], facade);
  facade = select(isGlass, vec3(0.06, 0.08, 0.11), facade);
  const glassC = vec3(0.025, 0.03, 0.04);
  const roofC = vec3(0.12, 0.12, 0.12);
  // subtle panel / floor-line detail on solid facade
  const floorLine = step(0.96, fv).mul(0.25);
  const base = select(roof, roofC, mix(facade.mul(float(1).sub(floorLine)), glassC, win));
  m.colorNode = base.mul(float(1).sub(env.wet.mul(0.35)));
  m.roughnessNode = select(roof, float(0.9), mix(select(isGlass, float(0.25), float(0.85)), float(0.08), win));
  m.metalnessNode = mix(select(isGlass, float(0.6), float(0.0)), float(0.75), win);
  m.emissiveNode = glow.add(vec3(1.0, 0.25, 0.5).mul(env.flash).mul(0.02));
  return m;
}

function roadMaterial(useReflector) {
  const m = new THREE.MeshStandardNodeMaterial();
  const p = positionWorld.xz;
  const lx = mod(p.x.add(HALF), PITCH), lz = mod(p.y.add(HALF), PITCH);
  const dx = min(lx, float(PITCH).sub(lx)), dz = min(lz, float(PITCH).sub(lz));
  const inX = dx.lessThan(ROAD_HW), inZ = dz.lessThan(ROAD_HW);
  const inter = inX.and(inZ);

  // asphalt
  const n1 = mx_noise_float(vec3(p.x.mul(0.9), p.y.mul(0.9), 0.0)).mul(0.5).add(0.5);
  const n2 = mx_noise_float(vec3(p.x.mul(0.07), p.y.mul(0.07), 3.0)).mul(0.5).add(0.5);
  const grit = h2(floor(p.x.mul(40.0)), floor(p.y.mul(40.0)));
  let asphalt = vec3(0.055, 0.056, 0.06).mul(mix(0.75, 1.2, n1.mul(0.6).add(n2.mul(0.4)))).mul(mix(0.9, 1.1, grit));
  // tyre wear in lanes
  const laneWear = (d) => exp(pow(d.sub(3.8).abs().sub(1.0), 2.0).mul(-3.0)).mul(0.25);

  // markings for roads running along z (inX) and along x (inZ)
  const markings = (d, along, cross) => {
    const center = step(0.1, d).mul(step(d, 0.25)).add(step(0.33, d).mul(step(d, 0.48)));
    const dash = step(3.62, d).mul(step(d, 3.78)).mul(step(fract(along.div(9.0)), 0.5));
    const edge = step(7.2, d).mul(step(d, 7.35));
    const cw = step(ROAD_HW + 0.6, cross).mul(step(cross, ROAD_HW + 4.6)).mul(step(fract(d.div(1.1)), 0.5)).mul(step(d, 7.4));
    const stop = step(ROAD_HW + 5.2, cross).mul(step(cross, ROAD_HW + 5.65)).mul(step(d, 7.35));
    return { line: max(max(edge, dash), max(cw, stop)), yellow: center.mul(step(ROAD_HW, cross)) };
  };
  const mA = markings(dx, p.y, dz);
  const mB = markings(dz, p.x, dx);
  const white = select(inter, float(0), select(inX, mA.line, mB.line)).mul(select(inX.or(inZ), float(1), float(0)));
  const yellow = select(inter, float(0), select(inX, mA.yellow, mB.yellow));
  // scramble crossing at the centre intersection
  const nearC = step(abs(p.x), 7.4).mul(step(abs(p.y), 7.4));
  const diag1 = step(abs(p.x.sub(p.y)), 2.2).mul(step(fract(p.x.add(p.y).div(1.6)), 0.5));
  const diag2 = step(abs(p.x.add(p.y)), 2.2).mul(step(fract(p.x.sub(p.y).div(1.6)), 0.5));
  const scramble = nearC.mul(max(diag1, diag2));
  const paintWear = mix(0.55, 1.0, n1);
  const paint = max(white, scramble).mul(paintWear);
  const wearAmt = select(inX, laneWear(dx), laneWear(dz));
  const base = mix(asphalt.mul(float(1).add(wearAmt.mul(-0.3))), vec3(0.75, 0.75, 0.72), paint);
  const col = mix(base, vec3(0.8, 0.55, 0.12), yellow.mul(paintWear));

  // puddles and wetness
  const pud = smoothstep(0.52, 0.62, mx_fractal_noise_float(vec3(p.x.mul(0.06), p.y.mul(0.06), 1.0), 3, 2.0, 0.5).mul(0.5).add(0.5));
  const wet = env.wet;
  const water = clamp(wet.mul(0.6).add(pud.mul(wet).mul(1.2)), 0.0, 1.0);
  m.colorNode = col.mul(mix(1.0, 0.45, water));
  m.roughnessNode = mix(mix(0.82, 0.55, paint), mix(0.18, 0.02, pud), water);
  m.metalnessNode = float(0);

  // street lamp pools (lamps every 24 m on both kerbs)
  const pool = (d, along) => exp(pow(d.sub(ROAD_HW + 0.7), 2.0).add(pow(mod(along, 24.0).sub(12.0), 2.0)).mul(-1 / 42));
  const lamps = max(select(inX, pool(dx, p.y), float(0)), select(inZ, pool(dz, p.x), float(0)));
  let emissive = vec3(1.0, 0.72, 0.45).mul(lamps).mul(col.add(0.04)).mul(night).mul(2.6);

  if (useReflector) {
    const refl = reflector({ resolutionScale: useReflector, bounces: false });
    const ripple = vec2(
      mx_noise_float(vec3(p.x.mul(2.0), p.y.mul(2.0), time.mul(2.5))),
      mx_noise_float(vec3(p.x.mul(2.0).add(5.0), p.y.mul(2.0), time.mul(2.5)))
    ).mul(mix(0.008, 0.0015, pud)).mul(float(0.4).add(env.rain.mul(0.6)));
    refl.uvNode = refl.uvNode.add(ripple);
    const V = normalize(cameraPosition.sub(positionWorld));
    const fres = float(0.04).add(pow(float(1).sub(clamp(V.y, 0.0, 1.0)), 5.0).mul(0.96));
    const strength = water.mul(mix(0.35, 1.0, pud)).mul(fres.mul(0.85).add(0.15));
    emissive = emissive.add(refl.rgb.mul(strength));
    m.userData.reflector = refl;
  }
  m.emissiveNode = emissive;
  return m;
}

function sidewalkMaterial() {
  const m = new THREE.MeshStandardNodeMaterial();
  const p = positionWorld.xz;
  const lx = mod(p.x.add(HALF), PITCH), lz = mod(p.y.add(HALF), PITCH);
  const dx = min(lx, float(PITCH).sub(lx)), dz = min(lz, float(PITCH).sub(lz));
  const d = min(dx, dz); // distance to nearest road centre
  const along = select(dx.lessThan(dz), p.y, p.x);
  const tile = step(0.04, fract(p.x.div(0.6))).mul(step(0.04, fract(p.y.div(0.6))));
  const tr = h2(floor(p.x.div(0.6)), floor(p.y.div(0.6)));
  let c = mix(vec3(0.2, 0.2, 0.21), vec3(0.3, 0.29, 0.28), tr).mul(mix(0.7, 1.0, tile));
  const tactile = step(ROAD_HW + 0.9, d).mul(step(d, ROAD_HW + 1.2));
  c = mix(c, vec3(0.75, 0.6, 0.1), tactile);
  const curb = step(d, ROAD_HW + 0.25);
  c = mix(c, vec3(0.45, 0.45, 0.43), curb);
  // storefront spill light near the building line
  const shop = floor(along.div(6.0));
  const hue = h2(shop, floor(d.div(40.0)).add(3.0));
  const spillC = mix(vec3(1.0, 0.75, 0.5), mix(vec3(0.5, 0.8, 1.0), vec3(1.0, 0.3, 0.7), step(0.7, hue)), step(0.5, hue));
  const spill = smoothstep(ROAD_HW + 1.5, SETBACK, d).mul(step(d, SETBACK + 0.5)).mul(night).mul(0.9);
  const lamp = exp(pow(d.sub(ROAD_HW + 0.7), 2.0).add(pow(mod(along, 24.0).sub(12.0), 2.0)).mul(-1 / 30)).mul(night).mul(1.6);
  m.colorNode = c.mul(mix(1.0, 0.55, env.wet));
  m.roughnessNode = mix(0.8, 0.25, env.wet);
  m.emissiveNode = spillC.mul(spill).mul(c.add(0.05)).add(vec3(1.0, 0.75, 0.5).mul(lamp).mul(c));
  return m;
}

function atlasMaterial(tex, cols, rows, attr, { intensity = 2.0, flicker = false, day = 0.35, double = false } = {}) {
  const m = new THREE.MeshStandardNodeMaterial({ side: double ? THREE.DoubleSide : THREE.FrontSide });
  const cell = instancedBufferAttribute(attr);
  const col = mod(cell, cols), row = floor(cell.div(cols));
  const t = texture(tex, vec2(col.add(uv().x).div(cols), float(rows - 1).sub(row).add(uv().y).div(rows)));
  let k = mix(float(day), float(1), night).mul(env.neon).mul(intensity);
  if (flicker) {
    const s = hash(float(instanceIndex).mul(3.3));
    const fl = step(0.93, s).mul(step(0.5, fract(sin(time.mul(23.0).add(s.mul(100.0))).mul(43758.5))));
    k = k.mul(float(1).sub(fl.mul(0.85)));
  }
  m.colorNode = t.rgb.mul(0.25);
  m.emissiveNode = t.rgb.mul(k);
  m.roughnessNode = float(0.35);
  return m;
}

// ------------------------------------------------------------------ build
export function buildCity(scene, quality) {
  const layout = generateLayout();
  const { buildings, blocks } = layout;
  const colliders = new Colliders();
  const group = new THREE.Group();
  scene.add(group);

  for (const b of buildings) {
    const c = { x0: b.x0, z0: b.z0, x1: b.x1, z1: b.z1, h: b.h };
    colliders.add(b.x0, b.z0, b.x1, b.z1, 'building');
    colliders.list[colliders.list.length - 1].h = b.h;
  }
  // world boundary
  const E = HALF + SETBACK;
  colliders.add(-E - 40, -E - 40, E + 40, -E, 'bound');
  colliders.add(-E - 40, E, E + 40, E + 40, 'bound');
  colliders.add(-E - 40, -E, -E, E, 'bound');
  colliders.add(E, -E, E + 40, E, 'bound');

  // --- ground with roads
  const groundGeo = new THREE.PlaneGeometry(4000, 4000);
  groundGeo.rotateX(-Math.PI / 2);
  const roadMat = roadMaterial(quality.reflections);
  const roadMatCheap = quality.reflections ? roadMaterial(0) : roadMat;
  const ground = new THREE.Mesh(groundGeo, roadMat);
  ground.receiveShadow = true;
  group.add(ground);
  if (roadMat.userData.reflector) {
    const t = roadMat.userData.reflector.target;
    t.rotateX(-Math.PI / 2);
    t.position.y = 0.0;
    scene.add(t);
  }

  // --- sidewalk slabs
  const swGeo = new THREE.BoxGeometry(1, 1, 1); swGeo.translate(0, 0.5, 0);
  const sw = instanced(swGeo, sidewalkMaterial(), blocks.length);
  blocks.forEach((bk, i) => setM(sw, i, (bk.x0 + bk.x1) / 2, 0, (bk.z0 + bk.z1) / 2, bk.x1 - bk.x0, CURB, bk.z1 - bk.z0));
  group.add(sw);

  // --- buildings (+ crowns + distant skyline)
  const boxes = [];
  for (const b of buildings) {
    boxes.push([b.x0, b.z0, b.x1, b.z1, 0, b.h]);
    if (b.h > 45 && R() < 0.65) {
      const w = b.x1 - b.x0, d = b.z1 - b.z0, k = 0.18 + R() * 0.15;
      const ch = 6 + R() * Math.min(30, b.h * 0.25);
      boxes.push([b.x0 + w * k, b.z0 + d * k, b.x1 - w * k, b.z1 - d * k, b.h, ch]);
    }
  }
  for (let i = 0; i < 220; i++) {
    const a = R() * Math.PI * 2, r = 560 + R() * 700;
    const x = Math.cos(a) * r, z = Math.sin(a) * r, w = 20 + R() * 50, d = 20 + R() * 50;
    boxes.push([x - w / 2, z - d / 2, x + w / 2, z + d / 2, 0, 30 + R() * 200 * (1 - (r - 560) / 900)]);
  }
  const bGeo = new THREE.BoxGeometry(1, 1, 1); bGeo.translate(0, 0.5, 0);
  const bMesh = instanced(bGeo, buildingMaterial(), boxes.length, { cast: true, receive: true });
  boxes.forEach(([x0, z0, x1, z1, y, h], i) => setM(bMesh, i, (x0 + x1) / 2, y, (z0 + z1) / 2, x1 - x0, h, z1 - z0));
  group.add(bMesh);

  // --- street-facing details: storefronts, vertical signs, flush signs, rooftop boards, vending machines, AC units
  const shops = [], vsigns = [], hsigns = [], boards = [], vend = [], acs = [], tanks = [], beacons = [];
  for (const b of buildings) {
    if (b.outer) continue;
    const faces = [];
    if (b.street.w) faces.push({ nx: -1, nz: 0, x: b.x0, z0: b.z0, z1: b.z1 });
    if (b.street.e) faces.push({ nx: 1, nz: 0, x: b.x1, z0: b.z0, z1: b.z1 });
    if (b.street.n) faces.push({ nx: 0, nz: -1, z: b.z0, x0: b.x0, x1: b.x1 });
    if (b.street.s) faces.push({ nx: 0, nz: 1, z: b.z1, x0: b.x0, x1: b.x1 });
    const neonRate = b.dist === 'center' ? 1 : b.dist === 'west' ? 0.9 : b.dist === 'east' ? 0.25 : 0.55;
    for (const f of faces) {
      const along = f.nx !== 0 ? [f.z0, f.z1] : [f.x0, f.x1];
      const len = along[1] - along[0];
      const units = Math.max(1, Math.round(len / 6));
      const uw = len / units;
      const ry = f.nx === 1 ? Math.PI / 2 : f.nx === -1 ? -Math.PI / 2 : f.nz === 1 ? 0 : Math.PI;
      const at = (s, off) => f.nx !== 0 ? [f.x + f.nx * off, s] : [s, f.z + f.nz * off];
      if (b.dist !== 'east' || R() < 0.5) for (let u = 0; u < units; u++) {
        const s = along[0] + uw * (u + 0.5);
        const [x, z] = at(s, 0.06);
        shops.push([x, z, ry, uw - 0.15, Math.floor(R() * 32)]);
        if (R() < 0.12 * neonRate + 0.04) { const [vx, vz] = at(s + uw * 0.35, 0.5); vend.push([vx, vz, ry]); }
      }
      // vertical signs
      if (b.h > 12) {
        const n = Math.floor(len / 9 * neonRate + R());
        for (let k = 0; k < n; k++) {
          const s = along[0] + 1.5 + R() * (len - 3);
          const h = Math.min(4 + R() * 7, b.h - 7);
          if (h < 3) continue;
          const [x, z] = at(s, 0.8);
          vsigns.push([x, z, ry + Math.PI / 2, h, 5 + R() * Math.max(0.1, b.h - h - 7) * 0.4, Math.floor(R() * 16)]);
        }
      }
      // flush signs
      if (R() < 0.7 * neonRate && b.h > 10) {
        const n = 1 + Math.floor(R() * Math.min(4, b.h / 12));
        for (let k = 0; k < n; k++) {
          const w = Math.min(len - 1, 6 + R() * 6);
          if (w < 3) continue;
          const s = along[0] + w / 2 + 0.5 + R() * Math.max(0, len - w - 1);
          const [x, z] = at(s, 0.12);
          hsigns.push([x, z, ry, w, 5.5 + k * 4.2 + R() * 1.5, Math.floor(R() * 32)]);
        }
      }
      // rooftop billboard
      if (b.h < 45 && R() < 0.45 * neonRate) {
        const w = Math.min(len - 2, 10 + R() * 8);
        if (w > 5) { const [x, z] = at((along[0] + along[1]) / 2, -1.5); boards.push([x, z, ry, w, b.h, Math.floor(R() * 32)]); }
      }
    }
    // rooftop clutter
    const w = b.x1 - b.x0, d = b.z1 - b.z0;
    const nAc = Math.floor(R() * 4);
    for (let k = 0; k < nAc; k++) acs.push([b.x0 + 2 + R() * (w - 4), b.h, b.z0 + 2 + R() * (d - 4)]);
    if (b.h < 50 && R() < 0.35) tanks.push([b.x0 + 3 + R() * (w - 6), b.h, b.z0 + 3 + R() * (d - 6)]);
    if (b.h > 70) for (const [cx, cz] of [[b.x0 + 1, b.z0 + 1], [b.x1 - 1, b.z1 - 1]]) beacons.push([cx, b.h + 0.6, cz]);
  }

  const plane = new THREE.PlaneGeometry(1, 1);
  const planeBottom = plane.clone().translate(0, 0.5, 0);

  {
    const cell = new THREE.InstancedBufferAttribute(new Float32Array(shops.length), 1);
    const g = planeBottom.clone(); g.setAttribute('cell', cell);
    const mesh = instanced(g, atlasMaterial(makeStorefronts(), 8, 4, cell, { intensity: 0.75, day: 0.45 }), shops.length);
    shops.forEach(([x, z, ry, w, c], i) => { setM(mesh, i, x, 0.15, z, w, 4.4, 1, ry); cell.array[i] = c; });
    group.add(mesh);
  }
  {
    const cell = new THREE.InstancedBufferAttribute(new Float32Array(vsigns.length), 1);
    const g = planeBottom.clone(); g.setAttribute('cell', cell);
    const mesh = instanced(g, atlasMaterial(makeVerticalSigns(), 16, 1, cell, { intensity: 2.6, flicker: true, double: true }), vsigns.length);
    vsigns.forEach(([x, z, ry, h, y, c], i) => { setM(mesh, i, x, y, z, 1.15, h, 1, ry); cell.array[i] = c; });
    group.add(mesh);
  }
  const hTex = makeHorizontalSigns();
  {
    const cell = new THREE.InstancedBufferAttribute(new Float32Array(hsigns.length), 1);
    const g = planeBottom.clone(); g.setAttribute('cell', cell);
    const mesh = instanced(g, atlasMaterial(hTex, 4, 8, cell, { intensity: 2.2, flicker: true }), hsigns.length);
    hsigns.forEach(([x, z, ry, w, y, c], i) => { setM(mesh, i, x, y, z, w, w / 4, 1, ry); cell.array[i] = c; });
    group.add(mesh);
  }
  {
    const cell = new THREE.InstancedBufferAttribute(new Float32Array(boards.length), 1);
    const g = planeBottom.clone(); g.setAttribute('cell', cell);
    const mesh = instanced(g, atlasMaterial(hTex, 4, 8, cell, { intensity: 2.0, double: true }), boards.length);
    const frame = instanced(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardNodeMaterial({ color: 0x1a1a1e, roughness: 0.6, metalness: 0.5 }), boards.length * 3);
    boards.forEach(([x, z, ry, w, h, c], i) => {
      setM(mesh, i, x, h + 3, z, w, w / 4, 1, ry); cell.array[i] = c;
      const dx = Math.cos(ry) * w * 0.35, dz = -Math.sin(ry) * w * 0.35;
      setM(frame, i * 3, x + dx, h, z + dz, 0.3, 3, 0.3, ry);
      setM(frame, i * 3 + 1, x - dx, h, z - dz, 0.3, 3, 0.3, ry);
      setM(frame, i * 3 + 2, x - Math.sin(ry) * 0.2, h + 2.9, z - Math.cos(ry) * 0.2, w + 0.4, w / 4 + 0.3, 0.25, ry);
    });
    group.add(mesh, frame);
  }
  {
    const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.4 });
    const front = normalLocal.z.greaterThan(0.5);
    const s = hash(float(instanceIndex).mul(7.1));
    const body = select(s.greaterThan(0.66), vec3(0.75, 0.05, 0.05), select(s.greaterThan(0.33), vec3(0.05, 0.2, 0.7), vec3(0.85, 0.85, 0.85)));
    const u = uv();
    const slots = step(0.15, fract(u.x.mul(6.0))).mul(step(0.5, u.y)).mul(step(fract(u.y.mul(8.0)), 0.6)).mul(step(u.y, 0.92));
    const drink = h2(floor(u.x.mul(6.0)), floor(u.y.mul(8.0)));
    const dc = mix(vec3(0.9, 0.3, 0.1), vec3(0.2, 0.6, 1.0), drink);
    const panel = select(front, mix(vec3(0.95, 0.97, 1.0), dc, slots), vec3(0));
    m.colorNode = select(front, panel.mul(0.5), body);
    m.emissiveNode = panel.mul(mix(0.6, 1.8, night));
    const geo = new THREE.BoxGeometry(0.95, 1.85, 0.75).translate(0, 0.925, 0);
    const mesh = instanced(geo, m, vend.length, { cast: false });
    vend.forEach(([x, z, ry], i) => setM(mesh, i, x, CURB, z, 1, 1, 1, ry));
    group.add(mesh);
  }
  {
    const mat = new THREE.MeshStandardNodeMaterial({ color: 0x8a8d90, roughness: 0.7, metalness: 0.3 });
    const ac = instanced(new THREE.BoxGeometry(2.2, 1.4, 1.6).translate(0, 0.7, 0), mat, acs.length);
    acs.forEach(([x, y, z], i) => setM(ac, i, x, y, z, 1, 1, 1, R() * 3));
    const tk = instanced(new THREE.CylinderGeometry(1.4, 1.4, 2.6, 14).translate(0, 3.0, 0), new THREE.MeshStandardNodeMaterial({ color: 0xb8b2a0, roughness: 0.6 }), tanks.length);
    tanks.forEach(([x, y, z], i) => setM(tk, i, x, y, z, 1, 1, 1));
    const bm = new THREE.MeshBasicNodeMaterial();
    bm.colorNode = vec3(1, 0.05, 0.02).mul(step(0.5, fract(time.mul(0.7).add(hash(float(instanceIndex))))).mul(4.0).add(0.3));
    const bc = instanced(new THREE.SphereGeometry(0.45, 8, 6), bm, beacons.length, { receive: false });
    beacons.forEach(([x, y, z], i) => setM(bc, i, x, y, z, 1, 1, 1));
    group.add(ac, tk, bc);
  }

  // --- street lamps
  const lampPos = [];
  for (const L of roadLines) for (let s = -HALF; s < HALF; s += 24) {
    const t = s + 12;
    const near = Math.abs(((t + HALF) % PITCH + PITCH) % PITCH - PITCH / 2) > PITCH / 2 - 14;
    if (near) continue;
    for (const side of [-1, 1]) {
      lampPos.push([L + side * (ROAD_HW + 0.7), t, side > 0 ? Math.PI : 0, 'v']);  // road along z
      lampPos.push([t, L + side * (ROAD_HW + 0.7), side > 0 ? -Math.PI / 2 : Math.PI / 2, 'h']); // road along x
    }
  }
  {
    const pole = instanced(new THREE.CylinderGeometry(0.09, 0.13, 8, 6).translate(0, 4, 0),
      new THREE.MeshStandardNodeMaterial({ color: 0x55585c, roughness: 0.5, metalness: 0.6 }), lampPos.length);
    const arm = instanced(new THREE.BoxGeometry(2.2, 0.12, 0.12).translate(1.1, 0, 0),
      new THREE.MeshStandardNodeMaterial({ color: 0x55585c, roughness: 0.5, metalness: 0.6 }), lampPos.length);
    const headMat = new THREE.MeshBasicNodeMaterial();
    headMat.colorNode = vec3(1.0, 0.8, 0.55).mul(mix(0.3, 6.0, night));
    const head = instanced(new THREE.BoxGeometry(0.9, 0.12, 0.35), headMat, lampPos.length, { receive: false });
    lampPos.forEach(([x, z, ry, dir], i) => {
      // arms point toward the road centre
      const toRoad = dir === 'v' ? (x > Math.round((x + HALF) / PITCH) * PITCH - HALF ? Math.PI : 0) : (z > Math.round((z + HALF) / PITCH) * PITCH - HALF ? Math.PI / 2 : -Math.PI / 2);
      setM(pole, i, x, CURB, z, 1, 1, 1);
      setM(arm, i, x, 8.0, z, 1, 1, 1, toRoad);
      setM(head, i, x + Math.cos(toRoad) * 1.9, 7.9, z - Math.sin(toRoad) * 1.9, 1, 1, 1, toRoad);
    });
    group.add(pole, arm, head);
  }

  // --- traffic signals at every intersection
  {
    const sig = [];
    for (const X of roadLines) for (const Z of roadLines) {
      if (Math.abs(X) > HALF - 1 && Math.abs(Z) > HALF - 1) continue;
      // [x, z, facing ry, axis]  axis 0 = traffic moving along x sees this head
      const o = ROAD_HW + 1.0;
      sig.push([X - o, Z - o, Math.PI, 1], [X + o, Z + o, 0, 1], [X + o, Z - o, -Math.PI / 2, 0], [X - o, Z + o, Math.PI / 2, 0]);
    }
    const poleM = new THREE.MeshStandardNodeMaterial({ color: 0x6a6d70, roughness: 0.5, metalness: 0.5 });
    const pole = instanced(new THREE.CylinderGeometry(0.11, 0.11, 6.2, 6).translate(0, 3.1, 0), poleM, sig.length);
    const arm = instanced(new THREE.BoxGeometry(0.14, 0.14, 4.5).translate(0, 0, 2.25), poleM, sig.length);
    const housing = instanced(new THREE.BoxGeometry(1.5, 0.5, 0.35), new THREE.MeshStandardNodeMaterial({ color: 0x202224, roughness: 0.5 }), sig.length);
    const axisAttr = new THREE.InstancedBufferAttribute(new Float32Array(sig.length * 3), 1);
    const slotAttr = new THREE.InstancedBufferAttribute(new Float32Array(sig.length * 3), 1);
    const lg = new THREE.CircleGeometry(0.17, 12);
    lg.setAttribute('axis', axisAttr); lg.setAttribute('slot', slotAttr);
    const lm = new THREE.MeshBasicNodeMaterial();
    const axis = instancedBufferAttribute(axisAttr), slot = instancedBufferAttribute(slotAttr);
    const ph = env.signal;
    // state per axis: 0 green 1 amber 2 red
    const stX = select(ph.lessThan(0.42), float(0), select(ph.lessThan(0.5), float(1), float(2)));
    const stZ = select(ph.lessThan(0.5), float(2), select(ph.lessThan(0.92), float(0), float(1)));
    const st = select(axis.lessThan(0.5), stX, stZ);
    const on = select(abs(st.sub(slot)).lessThan(0.5), float(1), float(0.06));
    const c = select(slot.lessThan(0.5), vec3(0.1, 1.0, 0.75), select(slot.lessThan(1.5), vec3(1.0, 0.6, 0.0), vec3(1.0, 0.08, 0.05)));
    lm.colorNode = c.mul(on).mul(5.0);
    const lamps = instanced(lg, lm, sig.length * 3, { receive: false });
    sig.forEach(([x, z, ry, ax], i) => {
      setM(pole, i, x, CURB, z, 1, 1, 1, ry);
      setM(arm, i, x, 6.0, z, 1, 1, 1, ry);
      const hx = x + Math.sin(ry) * 3.8, hz = z + Math.cos(ry) * 3.8;
      // housing faces approaching traffic: perpendicular to the arm
      const face = ry + Math.PI / 2;
      setM(housing, i, hx, 6.0, hz, 1, 1, 1, ry);
      for (let k = 0; k < 3; k++) {
        const off = (k - 1) * 0.45;
        // slot order: green (k=0) at left... japanese: green, amber, red left-to-right from driver
        const lx = hx + Math.cos(ry) * off, lz = hz - Math.sin(ry) * off;
        const fx = Math.sin(face) * 0.19, fz = Math.cos(face) * 0.19;
        setM(lamps, i * 3 + k, lx + fx, 6.0, lz + fz, 1, 1, 1, face);
        axisAttr.array[i * 3 + k] = ax; slotAttr.array[i * 3 + k] = k;
      }
    });
    // second face (other side) so both directions see a lamp
    group.add(pole, arm, housing, lamps);
  }

  // --- utility poles and overhead wires (older districts)
  {
    const poles = [];
    const segs = [];
    for (const L of roadLines) {
      for (const dir of ['v', 'h']) {
        let prev = null;
        for (let s = -HALF + 6; s < HALF; s += 30) {
          const near = Math.abs(((s + HALF) % PITCH + PITCH) % PITCH - PITCH / 2) > PITCH / 2 - 12;
          const x = dir === 'v' ? L - (ROAD_HW + 3.6) : s, z = dir === 'v' ? s : L - (ROAD_HW + 3.6);
          const dd = district(x, z);
          if (near || dd === 'east' || Math.abs(L) >= HALF) { prev = null; continue; }
          poles.push([x, z]);
          if (prev) for (let k = 0; k < 3; k++) segs.push([prev, [x, z], 9.2 - k * 0.55 + (dir === 'v' ? 0 : 0.2)]);
          prev = [x, z];
        }
      }
    }
    const pm = new THREE.MeshStandardNodeMaterial({ color: 0x77736c, roughness: 0.9 });
    const pole = instanced(new THREE.CylinderGeometry(0.14, 0.2, 10, 6).translate(0, 5, 0), pm, poles.length);
    const cross = instanced(new THREE.BoxGeometry(1.8, 0.1, 0.1), pm, poles.length * 2);
    const trans = instanced(new THREE.CylinderGeometry(0.3, 0.3, 0.9, 8), new THREE.MeshStandardNodeMaterial({ color: 0x8b9094, roughness: 0.5 }), poles.length);
    poles.forEach(([x, z], i) => {
      setM(pole, i, x, CURB, z, 1, 1, 1);
      setM(cross, i * 2, x, 9.3, z, 1, 1, 1, i % 2 ? 0 : Math.PI / 2);
      setM(cross, i * 2 + 1, x, 8.6, z, 1, 1, 1, i % 2 ? 0 : Math.PI / 2);
      setM(trans, i, x + 0.4, 7.4, z, 1, 1, 1);
    });
    const pts = [];
    for (const [[ax, az], [bx, bz], y] of segs) {
      const n = 8;
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n;
        const sag = (t) => y - Math.sin(t * Math.PI) * 0.9;
        pts.push(ax + (bx - ax) * t0, sag(t0), az + (bz - az) * t0, ax + (bx - ax) * t1, sag(t1), az + (bz - az) * t1);
      }
    }
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const wires = new THREE.LineSegments(wg, new THREE.LineBasicNodeMaterial({ color: 0x050505 }));
    wires.frustumCulled = false;
    group.add(pole, cross, trans, wires);
  }

  // --- elevated expressway with flowing light traffic
  const expressway = new THREE.Group();
  {
    const z = EXPRESSWAY_Z, y = EXPRESSWAY_H, x0 = -HALF - 30, x1 = HALF + 30, len = x1 - x0;
    const conc = new THREE.MeshStandardNodeMaterial({ color: 0x6d6c68, roughness: 0.85 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(len, 1.6, 15), conc);
    deck.position.set((x0 + x1) / 2, y, z); deck.castShadow = true; deck.receiveShadow = true;
    const wallGeo = new THREE.BoxGeometry(len, 1.4, 0.35);
    for (const s of [-1, 1]) { const w = new THREE.Mesh(wallGeo, conc); w.position.set((x0 + x1) / 2, y + 1.5, z + s * 7.3); expressway.add(w); }
    const sound = new THREE.MeshStandardNodeMaterial({ color: 0x9fb4bf, roughness: 0.2, metalness: 0.2, transparent: true, opacity: 0.55 });
    for (const s of [-1, 1]) { const w = new THREE.Mesh(new THREE.BoxGeometry(len, 2.4, 0.08), sound); w.position.set((x0 + x1) / 2, y + 3.4, z + s * 7.3); expressway.add(w); }
    expressway.add(deck);
    const piers = [];
    for (let x = -HALF + 16; x < HALF; x += 32) {
      const lx = ((x + HALF) % PITCH + PITCH) % PITCH;
      if (Math.min(lx, PITCH - lx) < ROAD_HW + 3) continue;
      piers.push(x);
      colliders.add(x - 1.0, z - 1.0, x + 1.0, z + 1.0, 'pier');
    }
    const col = instanced(new THREE.BoxGeometry(1.8, y - 0.8, 1.8).translate(0, (y - 0.8) / 2, 0), conc, piers.length, { cast: true });
    const cap = instanced(new THREE.BoxGeometry(2.6, 1.4, 13), conc, piers.length, { cast: true });
    piers.forEach((x, i) => { setM(col, i, x, 0, z, 1, 1, 1); setM(cap, i, x, y - 1.3, z, 1, 1, 1); });
    expressway.add(col, cap);
    // deck lamps
    const lampsN = Math.floor(len / 28);
    const lm = new THREE.MeshBasicNodeMaterial(); lm.colorNode = vec3(1.0, 0.55, 0.15).mul(mix(0.4, 5.0, night));
    const lamp = instanced(new THREE.BoxGeometry(1.0, 0.15, 0.4), lm, lampsN * 2, { receive: false });
    const lpost = instanced(new THREE.CylinderGeometry(0.08, 0.08, 6, 6).translate(0, 3, 0), conc, lampsN * 2);
    for (let i = 0; i < lampsN; i++) for (const s of [0, 1]) {
      const x = x0 + 14 + i * 28, zz = z + (s ? 7.0 : -7.0);
      setM(lpost, i * 2 + s, x, y + 0.8, zz, 1, 1, 1);
      setM(lamp, i * 2 + s, x, y + 6.8, zz + (s ? -1 : 1), 1, 1, 1);
    }
    expressway.add(lamp, lpost);
    // light-streak traffic (shader animated)
    const cars = 160;
    const g = new THREE.BoxGeometry(4.2, 1.2, 1.8).translate(0, 0.6, 0);
    const cm = new THREE.MeshStandardNodeMaterial({ roughness: 0.3, metalness: 0.5 });
    const idx = float(instanceIndex);
    const dir = select(idx.lessThan(cars / 2), float(1), float(-1));
    const sp = mix(22.0, 34.0, hash(idx.mul(1.1)));
    const xs = mod(hash(idx.mul(2.3)).mul(len).add(time.mul(sp).mul(dir)), len).add(x0);
    const lane = select(dir.greaterThan(0), mix(-5.2, -2.0, step(0.5, hash(idx.mul(3.7)))), mix(2.0, 5.2, step(0.5, hash(idx.mul(4.1)))));
    cm.positionNode = positionLocal.add(vec3(xs.sub(x0 + len / 2), 0, lane));
    const lp = attribute('position', 'vec3');
    const isFront = lp.x.mul(dir).greaterThan(2.0);
    const isRear = lp.x.mul(dir).lessThan(-2.0);
    const lightBand = step(0.45, lp.y).mul(step(lp.y, 0.85));
    cm.colorNode = mix(vec3(0.05), vec3(0.4, 0.42, 0.45), hash(idx.mul(9.1)));
    cm.emissiveNode = select(isFront, vec3(1.0, 0.95, 0.85).mul(lightBand).mul(4.0), select(isRear, vec3(1.0, 0.03, 0.02).mul(lightBand).mul(3.0), vec3(0)));
    const traffic = instanced(g, cm, cars, { receive: false });
    for (let i = 0; i < cars; i++) setM(traffic, i, x0 + len / 2, y + 0.8, z, 1, 1, 1);
    expressway.add(traffic);
  }
  group.add(expressway);

  // --- giant screens around the scramble crossing
  const adsTex = makeAds();
  {
    const m = new THREE.MeshBasicNodeMaterial();
    const s = hash(float(instanceIndex).mul(5.7));
    const t = time.mul(0.16).add(s.mul(4.0));
    const i0 = mod(floor(t), 4.0), i1 = mod(floor(t).add(1.0), 4.0);
    const f = smoothstep(0.85, 1.0, fract(t));
    const cellUV = (i) => vec2(mod(i, 2.0).add(uv().x).div(2.0), float(1).sub(floor(i.div(2.0))).add(uv().y).div(2.0));
    const a = texture(adsTex, cellUV(i0)).rgb, b = texture(adsTex, cellUV(i1)).rgb;
    const px = step(0.12, fract(uv().x.mul(320.0))).mul(step(0.12, fract(uv().y.mul(180.0))));
    const scan = sin(uv().y.mul(8.0).sub(time.mul(3.0))).mul(0.06).add(0.94);
    m.colorNode = mix(a, b, f).mul(px.mul(0.25).add(0.75)).mul(scan).mul(mix(1.2, 2.2, night));
    const screens = [
      [SETBACK + 0.1, SETBACK + 18, -Math.PI / 2, 26, 14.6, 22],
      [-SETBACK - 0.1, -SETBACK - 16, Math.PI / 2, 22, 12.4, 26],
      [SETBACK + 18, -SETBACK - 0.1, 0, 20, 11.25, 30],
      [-SETBACK - 20, SETBACK + 0.1, Math.PI, 24, 13.5, 20],
    ];
    const mesh = instanced(plane, m, screens.length, { receive: false });
    screens.forEach(([x, z, ry, w, h, y], i) => setM(mesh, i, x, y, z, w, h, 1, ry));
    const fr = instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardNodeMaterial({ color: 0x111114, roughness: 0.4, metalness: 0.6 }), screens.length);
    screens.forEach(([x, z, ry, w, h, y], i) => setM(fr, i, x - Math.sin(ry) * 0.3, y, z - Math.cos(ry) * 0.3, w + 1, h + 1, 0.5, ry));
    group.add(mesh, fr);
  }

  return {
    group, colliders, layout, lampPos,
    reflections: !!quality.reflections,
    setReflections(on) {
      this.reflections = on && !!quality.reflections;
      ground.material = this.reflections ? roadMat : roadMatCheap;
      if (roadMat.userData.reflector) roadMat.userData.reflector.target.visible = this.reflections;
    },
    update() {},
  };
}
