// Sky, volumetric-style clouds, time of day, weather, rain, splashes, lightning.
import * as THREE from 'three/webgpu';
import {
  Fn, float, vec2, vec3, vec4, uniform, positionWorld, positionLocal, cameraPosition, normalize, dot, max, min, pow,
  mix, clamp, smoothstep, step, exp, time, mod, attribute, cross, length, fract, floor, sin, abs, select,
  mx_fractal_noise_float, mx_noise_float, fog, densityFogFactor, uv, hash, instanceIndex,
} from 'three/tsl';
import { env } from './env.js';
import { clamp as clampJS, lerp, damp } from './constants.js';

// keyframes by hour
const KEYS = [
  { h: 0, top: 0x01020a, hor: 0x1b1030, cloud: 0x2a1c2e, sun: 0x8fa6ff, sunI: 0.35, hemi: 0x26304f, hemiG: 0x0a0806, hemiI: 0.55, fog: 0x0c0a16, night: 1, exp: 1.0 },
  { h: 4.6, top: 0x02040f, hor: 0x1c1430, cloud: 0x2a1c2e, sun: 0x8fa6ff, sunI: 0.3, hemi: 0x26304f, hemiG: 0x0a0806, hemiI: 0.5, fog: 0x0c0a16, night: 1, exp: 1.0 },
  { h: 5.8, top: 0x1a2a55, hor: 0xd8826a, cloud: 0x8a6070, sun: 0xffa070, sunI: 1.2, hemi: 0x6a7aa8, hemiG: 0x2a2018, hemiI: 0.7, fog: 0x6a5a68, night: 0.55, exp: 0.9 },
  { h: 7.5, top: 0x3d6db5, hor: 0xbfd2e6, cloud: 0xe8eef5, sun: 0xfff0dd, sunI: 2.6, hemi: 0xa8c4ea, hemiG: 0x50463a, hemiI: 1.0, fog: 0x9fb2c6, night: 0.0, exp: 0.75 },
  { h: 16.5, top: 0x3d6db5, hor: 0xc2d4e6, cloud: 0xeef2f6, sun: 0xfff0dd, sunI: 2.6, hemi: 0xa8c4ea, hemiG: 0x50463a, hemiI: 1.0, fog: 0x9fb2c6, night: 0.0, exp: 0.75 },
  { h: 18.2, top: 0x2a3f7a, hor: 0xff8a4a, cloud: 0xd88060, sun: 0xff8040, sunI: 1.8, hemi: 0x8a7aa0, hemiG: 0x3a2418, hemiI: 0.8, fog: 0x8a6060, night: 0.35, exp: 0.85 },
  { h: 19.3, top: 0x0c1030, hor: 0x8a3a5a, cloud: 0x5a3048, sun: 0xff5030, sunI: 0.6, hemi: 0x4a4a78, hemiG: 0x1a1210, hemiI: 0.6, fog: 0x2a1a2a, night: 0.8, exp: 0.95 },
  { h: 20.5, top: 0x01020a, hor: 0x1b1030, cloud: 0x2a1c2e, sun: 0x8fa6ff, sunI: 0.35, hemi: 0x26304f, hemiG: 0x0a0806, hemiI: 0.55, fog: 0x0c0a16, night: 1, exp: 1.0 },
  { h: 24, top: 0x01020a, hor: 0x1b1030, cloud: 0x2a1c2e, sun: 0x8fa6ff, sunI: 0.35, hemi: 0x26304f, hemiG: 0x0a0806, hemiI: 0.55, fog: 0x0c0a16, night: 1, exp: 1.0 },
];
const C = (hex) => new THREE.Color(hex);
const _a = new THREE.Color(), _b = new THREE.Color();
function sampleKeys(h) {
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1].h <= h) i++;
  const k0 = KEYS[i], k1 = KEYS[i + 1];
  const t = clampJS((h - k0.h) / (k1.h - k0.h), 0, 1);
  const out = {};
  for (const k of Object.keys(k0)) {
    if (k === 'h') continue;
    if (['night', 'sunI', 'hemiI', 'exp'].includes(k)) out[k] = lerp(k0[k], k1[k], t);
    else out[k] = _a.set(k0[k]).lerp(_b.set(k1[k]), t).clone();
  }
  return out;
}

export const WEATHERS = [
  { name: 'Clear', cover: 0.25, rain: 0, fog: 0.0014, wetTarget: 0 },
  { name: 'Cloudy', cover: 0.7, rain: 0, fog: 0.002, wetTarget: 0 },
  { name: 'Rain', cover: 0.86, rain: 0.65, fog: 0.0032, wetTarget: 1 },
  { name: 'Storm', cover: 0.97, rain: 1.0, fog: 0.0045, wetTarget: 1 },
];
export const TIMES = [{ name: 'Night', h: 23 }, { name: 'Dawn', h: 5.9 }, { name: 'Day', h: 13 }, { name: 'Dusk', h: 18.6 }];

export class Weather {
  constructor(scene, renderer, quality) {
    this.scene = scene; this.renderer = renderer;
    this.hour = 23; this.hourTarget = 23; this.timeIndex = 0;
    this.weatherIndex = 2; this.cover = WEATHERS[2].cover; this.rain = WEATHERS[2].rain;
    this.wet = 0.9; this.fogD = uniform(WEATHERS[2].fog);
    this.flashT = 0; this.nextBolt = 8; this.onThunder = null;
    this.fogColor = env.fogColor;
    scene.fogNode = fog(env.fogColor, densityFogFactor(this.fogD));

    // lights
    this.hemi = new THREE.HemisphereLight(0x26304f, 0x0a0806, 0.5);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0x8fa6ff, 0.3);
    this.sun.castShadow = quality.shadows > 0;
    if (this.sun.castShadow) {
      this.sun.shadow.mapSize.set(quality.shadows, quality.shadows);
      const c = this.sun.shadow.camera; c.left = -55; c.right = 55; c.top = 55; c.bottom = -55; c.near = 1; c.far = 400;
      this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.04;
    }
    scene.add(this.sun, this.sun.target);

    this.buildSky();
    this.buildRain(quality.rain);
    this.envDirty = true;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.apply(0, true);
  }

  buildSky() {
    const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
    m.fog = false;
    const sky = Fn(() => {
      const dir = normalize(positionWorld.sub(cameraPosition));
      const h = dir.y;
      const hp = clamp(h, 0.0, 1.0);
      let col = mix(env.skyHorizon, env.skyTop, pow(hp, 0.45));
      // city light pollution glow at the horizon
      col = col.add(vec3(0.55, 0.22, 0.32).mul(exp(abs(h).mul(-7.0))).mul(env.night).mul(0.35));
      col = select(h.lessThan(0.0), env.skyHorizon.mul(0.6), col);
      const sd = max(dot(dir, normalize(env.sunDir)), 0.0);
      const isMoon = env.night;
      const disc = smoothstep(0.9993, 0.9997, sd);
      col = col.add(mix(vec3(6.0, 4.5, 3.0), vec3(1.6, 1.7, 2.0), isMoon).mul(disc));
      col = col.add(mix(vec3(1.0, 0.6, 0.3), vec3(0.1, 0.12, 0.2), isMoon).mul(pow(sd, 12.0)).mul(0.5));
      // stars
      const sp = floor(dir.mul(380.0));
      const st = fract(sin(dot(sp, vec3(12.9898, 78.233, 37.719))).mul(43758.5453));
      const stars = step(0.9985, st).mul(hp.mul(3.0).min(1.0)).mul(env.night).mul(float(1).sub(env.cloudCover));
      col = col.add(vec3(stars).mul(1.5));
      // two parallax cloud layers, lit with a short march toward the light
      const clouds = (height, scale, speed, seed) => {
        const p = dir.xz.div(h.add(height)).mul(scale);
        const q = vec3(p.x.add(time.mul(speed)), p.y.add(time.mul(speed * 0.4)), seed);
        const d = mx_fractal_noise_float(q, 5, 2.1, 0.5).mul(0.5).add(0.5);
        const cov = mix(0.75, 0.32, env.cloudCover);
        const dens = smoothstep(cov, cov.add(0.3), d);
        const ls = normalize(env.sunDir).xz.mul(0.18);
        const d2 = mx_fractal_noise_float(q.add(vec3(ls.x, ls.y, 0.0)), 3, 2.1, 0.5).mul(0.5).add(0.5);
        const shade = clamp(d.sub(d2).mul(3.0).add(0.55), 0.15, 1.2);
        return { dens, shade };
      };
      const c1 = clouds(0.12, 1.4, 0.008, 1.7);
      const c2 = clouds(0.3, 3.2, 0.015, 9.1);
      const fade = smoothstep(0.0, 0.12, h);
      const under = vec3(0.5, 0.22, 0.3).mul(env.night).mul(0.45); // city glow lighting cloud bases
      const cc1 = env.cloudColor.mul(c1.shade).add(under).add(vec3(0.9, 0.85, 1.0).mul(env.flash).mul(2.0));
      const cc2 = env.cloudColor.mul(c2.shade.mul(1.1)).add(under.mul(0.7));
      col = mix(col, cc2, c2.dens.mul(fade).mul(0.6));
      col = mix(col, cc1, c1.dens.mul(fade).mul(0.92));
      col = col.add(vec3(0.7, 0.75, 1.0).mul(env.flash).mul(0.25));
      return col;
    });
    m.colorNode = sky();
    this.skyMat = m;
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1900, 48, 24), m);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;
    this.scene.add(this.sky);
  }

  buildRain(count) {
    this.carVel = uniform(new THREE.Vector3());
    this.wind = uniform(new THREE.Vector3(2.5, 0, 1.2));
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 4 * 3);
    const seed = new Float32Array(count * 4 * 4);
    const corner = new Float32Array(count * 4 * 2);
    const idx = [];
    for (let i = 0; i < count; i++) {
      const s = [Math.random(), Math.random(), Math.random(), Math.random()];
      const cs = [[-1, 0], [1, 0], [1, 1], [-1, 1]];
      for (let k = 0; k < 4; k++) {
        seed.set(s, (i * 4 + k) * 4);
        corner.set(cs[k], (i * 4 + k) * 2);
      }
      const b = i * 4; idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
    g.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
    g.setIndex(idx);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    m.fog = false;
    const sd = attribute('seed', 'vec4'), cn = attribute('corner', 'vec2');
    const box = vec3(60.0, 34.0, 60.0);
    const speed = mix(15.0, 21.0, sd.w);
    const cam = cameraPosition;
    const fallY = mod(sd.y.mul(box.y).sub(time.mul(speed)), box.y);
    const px = mod(sd.x.mul(box.x).sub(cam.x).add(time.mul(this.wind.x)), box.x).add(cam.x).sub(box.x.mul(0.5));
    const pz = mod(sd.z.mul(box.z).sub(cam.z).add(time.mul(this.wind.z)), box.z).add(cam.z).sub(box.z.mul(0.5));
    const p = vec3(px, fallY.add(cam.y).sub(box.y.mul(0.4)).max(0.0), pz);
    const vel = vec3(this.wind.x, speed.negate(), this.wind.z).sub(this.carVel.mul(0.9));
    const sdir = normalize(vel);
    const len = mix(0.35, 0.8, env.rain).add(length(this.carVel).mul(0.01));
    const right = normalize(cross(sdir, normalize(p.sub(cam)))).mul(0.02);
    m.positionNode = p.add(right.mul(cn.x)).add(sdir.mul(cn.y).mul(len));
    const near = clamp(length(p.sub(cam)).div(30.0), 0.0, 1.0);
    const active = step(sd.w.mul(0.999), env.rain);
    m.colorNode = vec3(0.65, 0.72, 0.85).mul(mix(1.0, 0.2, env.night.oneMinus())).add(env.flash.mul(1.5));
    m.opacityNode = active.mul(float(1).sub(near.mul(0.7))).mul(0.55).mul(mix(0.6, 1.0, env.night));
    const rain = new THREE.Mesh(g, m);
    rain.frustumCulled = false;
    rain.renderOrder = 10;
    this.scene.add(rain);
    this.rainMesh = rain;

    // ground splashes: horizontal expanding rings around the camera
    const sc = Math.floor(count / 6);
    const sg = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const smat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    smat.fog = false;
    const i = float(instanceIndex);
    const r1 = hash(i.mul(1.13)), r2 = hash(i.mul(2.71)), r3 = hash(i.mul(3.37));
    const life = fract(time.mul(mix(1.4, 2.2, r3)).add(r1));
    const cycle = floor(time.mul(mix(1.4, 2.2, r3)).add(r1));
    const ox = hash(cycle.add(r2.mul(91.0))).sub(0.5).mul(36.0), oz = hash(cycle.mul(1.7).add(r1.mul(47.0))).sub(0.5).mul(36.0);
    const size = life.mul(0.28).add(0.03);
    smat.positionNode = positionLocal.mul(size).add(vec3(cam.x.add(ox), 0.03, cam.z.add(oz)));
    const d = length(uv().sub(0.5)).mul(2.0);
    const ring = smoothstep(0.6, 0.85, d).mul(smoothstep(1.0, 0.85, d));
    smat.colorNode = vec3(0.7, 0.75, 0.85);
    smat.opacityNode = ring.mul(life.oneMinus()).mul(step(r2, env.rain)).mul(0.22);
    const splash = new THREE.InstancedMesh(sg, smat, sc);
    splash.frustumCulled = false;
    this.scene.add(splash);
  }

  cycleTime() { this.timeIndex = (this.timeIndex + 1) % TIMES.length; this.hourTarget = TIMES[this.timeIndex].h; return TIMES[this.timeIndex].name; }
  cycleWeather() { this.weatherIndex = (this.weatherIndex + 1) % WEATHERS.length; return WEATHERS[this.weatherIndex].name; }
  setWeather(i) { this.weatherIndex = i; }
  get weatherName() { return WEATHERS[this.weatherIndex].name; }
  get timeName() { return TIMES[this.timeIndex].name; }

  apply(dt, instant = false) {
    // move hour toward target along the shortest forward path
    let dh = this.hourTarget - this.hour;
    if (dh < 0) dh += 24;
    if (instant) this.hour = this.hourTarget;
    else if (dh > 0.01) { this.hour = (this.hour + Math.min(dh, dt * 6)) % 24; this.envDirty = true; }
    const k = sampleKeys(this.hour);
    const w = WEATHERS[this.weatherIndex];
    const lam = instant ? 1e3 : 0.4;
    this.cover = damp(this.cover, w.cover, lam, dt);
    this.rain = damp(this.rain, w.rain, lam, dt);
    this.fogD.value = damp(this.fogD.value, w.fog, lam, dt);
    this.wet = instant ? w.wetTarget * 0.9 : clampJS(this.wet + (w.wetTarget > this.wet ? dt / 25 : -dt / 120), 0, 1);
    const overcast = this.cover;
    const grey = new THREE.Color(0x3a3d44).multiplyScalar(1 - k.night * 0.85);
    env.skyTop.value.copy(k.top).lerp(grey, overcast * 0.7);
    env.skyHorizon.value.copy(k.hor).lerp(grey.clone().multiplyScalar(1.2), overcast * 0.6);
    env.cloudColor.value.copy(k.cloud).lerp(grey, overcast * 0.5);
    env.cloudCover.value = this.cover;
    env.fogColor.value.copy(k.fog).lerp(grey, overcast * 0.5);
    env.night.value = k.night;
    env.windows.value = mix01(0.25, 1, k.night);
    env.neon.value = 1;
    env.rain.value = this.rain;
    env.wet.value = this.wet;
    // sun/moon direction
    const t = ((this.hour - 6) / 12) * Math.PI;
    const sunUp = Math.sin(t);
    const dir = sunUp > -0.05 ? new THREE.Vector3(Math.cos(t) * 0.8, Math.max(0.08, sunUp), -0.45) : new THREE.Vector3(-0.4, 0.75, -0.55);
    env.sunDir.value.copy(dir.normalize());
    this.sun.color.copy(k.sun);
    this.sun.intensity = k.sunI * (1 - overcast * 0.55) + env.flash.value * 6;
    this.hemi.color.copy(k.hemi); this.hemi.groundColor.copy(k.hemiG);
    this.hemi.intensity = k.hemiI * (1 + env.flash.value * 3);
    this.exposure = k.exp;
    if (this.lastCover === undefined || Math.abs(this.lastCover - this.cover) > 0.08) { this.envDirty = true; this.lastCover = this.cover; }
  }

  update(dt, carPos, carVel, audio) {
    this.apply(dt);
    // lightning in storms
    if (this.weatherIndex === 3) {
      this.nextBolt -= dt;
      if (this.nextBolt < 0) {
        this.flashT = 0.6; this.nextBolt = 6 + Math.random() * 14;
        const dist = 0.5 + Math.random() * 3;
        setTimeout(() => this.onThunder?.(1 / dist), dist * 1000);
      }
    }
    this.flashT = Math.max(0, this.flashT - dt);
    const f = this.flashT > 0 ? (Math.sin(this.flashT * 60) > 0.2 ? 1 : 0.2) * this.flashT / 0.6 : 0;
    env.flash.value = f;
    // shadow-casting light follows the car
    this.sun.target.position.copy(carPos);
    this.sun.position.copy(carPos).addScaledVector(env.sunDir.value, 160);
    this.carVel.value.set(carVel.x, 0, carVel.y);
    env.carPos.value.copy(carPos);
    if (this.envDirty) { this.updateEnvMap(); this.envDirty = false; }
  }

  updateEnvMap() {
    // the sky plus a ring of glowing "city" panels feeds image-based reflections
    if (!this.envScene) {
      this.envScene = new THREE.Scene();
      const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), this.skyMat);
      this.envScene.add(sky);
      const cols = [0xff2d6f, 0x1ae8ff, 0xffd31a, 0xffffff, 0xb84dff, 0xff7a1a, 0x2dff8a];
      this.envPanels = [];
      for (let i = 0; i < 70; i++) {
        const a = (i / 70) * Math.PI * 2 + Math.random() * 0.05;
        const mat = new THREE.MeshBasicNodeMaterial({ color: cols[i % cols.length] });
        const w = 1 + Math.random() * 3, h = 0.6 + Math.random() * 6;
        const p = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
        p.position.set(Math.cos(a) * 30, h / 2 + Math.random() * 6 - 1, Math.sin(a) * 30);
        p.lookAt(0, p.position.y, 0);
        this.envPanels.push(p); this.envScene.add(p);
      }
      const ground = new THREE.Mesh(new THREE.CircleGeometry(48, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicNodeMaterial({ color: 0x050506 }));
      ground.position.y = -1.2;
      this.envScene.add(ground);
    }
    const n = env.night.value;
    for (const p of this.envPanels) p.material.colorNode = null, p.visible = n > 0.3, p.scale.setScalar(1);
    const rt = this.pmrem.fromScene(this.envScene, 0.02, 0.1, 100, { size: 128, renderTarget: this.envRT });
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 1.0;
  }
}

function mix01(a, b, t) { return a + (b - a) * t; }
