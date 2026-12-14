// NEON KAIDŌ — bootstrap, render pipeline, cameras and game loop.
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { pass, renderOutput, uv, float, vec3, mix, length, smoothstep, uniform, time, fract, sin, dot, vec2 } from 'three/tsl';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { fxaa } from 'three/examples/jsm/tsl/display/FXAANode.js';
import { env } from './env.js';
import { buildCity } from './city.js';
import { Weather, WEATHERS, TIMES } from './weather.js';
import { loadCarLibrary, Vehicle, CARS, PAINTS } from './car.js';
import { Traffic } from './traffic.js';
import { Crowd } from './crowd.js';
import { Events, Skills } from './events.js';
import { HUD } from './hud.js';
import { Input } from './input.js';
import { GameAudio } from './audio.js';
import { FX } from './fx.js';
import { HALF, PITCH, ROAD_HW, LANES, clamp, lerp, damp, nearestRoad, KMH, groundHeight } from './constants.js';

const QUALITY = {
  low: { pr: 0.7, reflections: 0, shadows: 0, rain: 3500, traffic: 34, peds: 260, bloom: true, fxaa: false },
  medium: { pr: 0.9, reflections: 0.3, shadows: 1024, rain: 7000, traffic: 50, peds: 500, bloom: true, fxaa: true },
  high: { pr: 1.25, reflections: 0.45, shadows: 2048, rain: 11000, traffic: 64, peds: 800, bloom: true, fxaa: true },
  ultra: { pr: 2, reflections: 0.65, shadows: 4096, rain: 16000, traffic: 80, peds: 1100, bloom: true, fxaa: true },
};
const qName = localStorage.getItem('nk_quality') || 'medium';
const quality = QUALITY[qName] || QUALITY.medium;
const $ = (id) => document.getElementById(id);
const loadStep = (pct, text) => { $('load-bar').style.width = pct + '%'; $('load-text').textContent = text; };
const frame = () => new Promise((r) => requestAnimationFrame(() => r()));

async function main() {
  loadStep(5, 'Starting WebGPU renderer…');
  const canvas = $('game');
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  await renderer.init();
  renderer.setSize(innerWidth, innerHeight);
  let pixelRatio = Math.min(devicePixelRatio, quality.pr);
  renderer.setPixelRatio(pixelRatio);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = quality.shadows > 0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const backend = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2 fallback';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 2600);
  camera.position.set(0, 20, 60);

  loadStep(15, 'Generating the city…'); await frame();
  const city = buildCity(scene, quality);

  loadStep(35, 'Building weather and sky…'); await frame();
  const weather = new Weather(scene, renderer, quality);

  loadStep(50, 'Loading Blender-built cars…'); await frame();
  const library = await loadCarLibrary('./models/cars.glb');

  loadStep(65, 'Spawning traffic and pedestrians…'); await frame();
  let carKey = localStorage.getItem('nk_car') || 'kaze';
  let paint = +(localStorage.getItem('nk_paint') || CARS[carKey].color);
  let player = new Vehicle(carKey, paint, city.colliders);
  scene.add(player.root);
  const headlights = addHeadlights(player);
  const traffic = new Traffic(scene, library, quality.traffic);
  const crowd = new Crowd(scene, quality.peds);
  const fx = new FX(scene);
  const hud = new HUD();
  const input = new Input();
  const audio = new GameAudio();
  const skills = new Skills(hud);
  let credits = +(localStorage.getItem('nk_credits') || 0);
  skills.total = credits;
  hud.credits(credits);

  const ctx = { player, traffic, colliders: city.colliders, hud, audio, skills, library };
  const events = new Events(scene, ctx);
  ctx.onContact = (v) => { audio.impact(v); shake = Math.min(1, shake + v / 20); };

  function wirePlayer() {
    player.onImpact = (hit, x, z) => {
      audio.impact(hit); fx.sparks(x, z, hit, player.vel.x, player.vel.y);
      shake = Math.min(1, shake + hit / 18);
      if (hit > 6) skills.crash();
    };
    player.onShift = () => {};
    ctx.player = player;
  }
  wirePlayer();
  player.place(-LANES[1] + 0, 46, Math.PI);

  // ------------------------------------------------------------ post-processing
  loadStep(80, 'Compiling shaders…'); await frame();
  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera);
  const color = scenePass.getTextureNode('output');
  const bloomNode = bloom(color, 0.42, 0.35, 1.0);
  const vig = length(uv().sub(0.5)).mul(1.25);
  const speedFx = uniform(0);
  let col = color.add(bloomNode.mul(mix(0.55, 1.0, env.night)));
  col = col.mul(float(1).sub(smoothstep(0.45, 1.25, vig).mul(0.55)));
  col = col.add(env.flash.mul(0.08));
  const grain = fract(sin(dot(uv().mul(vec2(1280, 720)).add(time.mul(37.0)), vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5).mul(0.025);
  if (quality.fxaa) {
    pipeline.outputColorTransform = false;
    pipeline.outputNode = fxaa(renderOutput(col)).add(grain);
  } else {
    pipeline.outputNode = col.add(grain);
  }

  let state = 'title';
  // ------------------------------------------------------------ title / garage
  const carKeys = Object.keys(CARS);
  function refreshGarage() {
    const s = CARS[carKey];
    $('car-name').textContent = s.name;
    $('car-tag').textContent = s.tag;
    const labels = ['POWER', 'HANDLING', 'DRIFT'];
    $('car-stats').innerHTML = s.stats.map((v, i) => `<span>${labels[i]}</span><div class="bar"><i style="width:${v * 10}%"></i></div>`).join('');
    $('paints').innerHTML = PAINTS.map((p) => `<button style="background:#${p.toString(16).padStart(6, '0')}" class="${p === paint ? 'on' : ''}" data-p="${p}"></button>`).join('');
    $('paints').querySelectorAll('button').forEach((b) => b.onclick = () => { paint = +b.dataset.p; swapCar(); });
  }
  function swapCar() {
    const old = player;
    scene.remove(old.root);
    player = new Vehicle(carKey, paint, city.colliders);
    player.place(old.pos.x, old.pos.z, old.heading);
    scene.add(player.root);
    moveHeadlights(headlights, player);
    wirePlayer();
    localStorage.setItem('nk_car', carKey); localStorage.setItem('nk_paint', paint);
    refreshGarage();
  }
  $('prev-car').onclick = () => { carKey = carKeys[(carKeys.indexOf(carKey) + carKeys.length - 1) % carKeys.length]; paint = CARS[carKey].color; swapCar(); };
  $('next-car').onclick = () => { carKey = carKeys[(carKeys.indexOf(carKey) + 1) % carKeys.length]; paint = CARS[carKey].color; swapCar(); };
  const startGame = () => { state = 'play'; $('title').classList.add('hidden'); hud.show(true); audio.start(); camMode = 0; titleT = 0; };
  $('start-btn').onclick = startGame;
  $('title').classList.remove('hidden');
  refreshGarage();

  // pause menu
  TIMES.forEach((t, i) => $('time-sel').insertAdjacentHTML('beforeend', `<option value="${i}">${t.name}</option>`));
  WEATHERS.forEach((w, i) => $('weather-sel').insertAdjacentHTML('beforeend', `<option value="${i}">${w.name}</option>`));
  $('quality').value = qName;
  $('quality').onchange = (e) => { localStorage.setItem('nk_quality', e.target.value); location.reload(); };
  $('time-sel').onchange = (e) => { weather.timeIndex = +e.target.value; weather.hourTarget = TIMES[weather.timeIndex].h; };
  $('weather-sel').onchange = (e) => weather.setWeather(+e.target.value);
  $('sound').onchange = (e) => audio.setMuted(!e.target.checked);
  $('showfps').onchange = (e) => $('fps').classList.toggle('hidden', !e.target.checked);
  $('pause').querySelectorAll('button').forEach((b) => b.onclick = () => {
    const a = b.dataset.act;
    if (a === 'resume') togglePause(false);
    if (a === 'garage') { togglePause(false); if (events.state !== 'free') events.exit(); state = 'title'; hud.show(false); $('title').classList.remove('hidden'); }
    if (a === 'exit-event') { events.exit(); togglePause(false); }
  });
  function togglePause(on) {
    if (state === 'title') return;
    state = on ? 'pause' : 'play';
    $('pause').classList.toggle('hidden', !on);
    $('exit-event').classList.toggle('hidden', events.state === 'free');
    $('time-sel').value = weather.timeIndex; $('weather-sel').value = weather.weatherIndex;
    audio.setMuted(on || !$('sound').checked);
  }

  // ------------------------------------------------------------ camera
  let camMode = 0, camYaw = Math.PI, shake = 0, orbit = 0, dragging = false, lastX = 0, titleT = 0, cineT = 0, cinePos = new THREE.Vector3();
  const CAMS = [
    { name: 'Chase', dist: 6.4, h: 2.05, look: 1.1 },
    { name: 'Far chase', dist: 9.5, h: 3.1, look: 1.3 },
    { name: 'Hood', inside: [0, 1.18, 0.2] },
    { name: 'Bumper', inside: [0, 0.62, 2.35] },
    { name: 'Cinematic', cine: true },
  ];
  canvas.addEventListener('mousedown', (e) => { dragging = true; lastX = e.clientX; });
  addEventListener('mouseup', () => (dragging = false));
  addEventListener('mousemove', (e) => { if (dragging) { orbit -= (e.clientX - lastX) * 0.006; lastX = e.clientX; } });
  const camPos = new THREE.Vector3(), lookAt = new THREE.Vector3(), tmpV = new THREE.Vector3();

  function updateCamera(dt, snap = false) {
    if (window.__nkDebugCam) return;
    const p = player.pos;
    const [fx, fz] = player.forward;
    if (state === 'title') {
      titleT += dt * 0.12;
      const a = player.heading + 2.4 + Math.sin(titleT) * 0.9;
      camera.position.set(p.x + Math.sin(a) * 7.2, 1.25 + Math.sin(titleT * 0.7) * 0.25, p.z + Math.cos(a) * 7.2);
      camera.lookAt(p.x, 0.75, p.z);
      camera.fov = 42; camera.updateProjectionMatrix();
      return;
    }
    const mode = CAMS[camMode];
    const speed = player.speed;
    if (mode.inside) {
      const [ox, oy, oz] = mode.inside;
      const lx = Math.cos(player.heading), lz = -Math.sin(player.heading);
      camera.position.set(p.x + fx * oz + lx * ox, p.y + oy + player.heave * 0.4, p.z + fz * oz + lz * ox);
      camera.lookAt(camera.position.x + fx * 10, camera.position.y - 0.25, camera.position.z + fz * 10);
      camera.rotateZ(-player.roll * 0.8);
    } else if (mode.cine) {
      cineT -= dt;
      if (cineT <= 0 || camera.position.distanceTo(p) > 70) {
        cineT = 5;
        const ahead = 30 + speed * 1.2;
        const side = Math.random() < 0.5 ? -1 : 1;
        cinePos.set(p.x + fx * ahead + Math.cos(player.heading) * side * 6.5, 0.6 + Math.random() * 4, p.z + fz * ahead - Math.sin(player.heading) * side * 6.5);
      }
      camera.position.copy(cinePos);
      camera.lookAt(p.x, p.y + 0.8, p.z);
    } else {
      // blend heading toward travel direction so drifts show the car's flank
      let target = player.heading;
      if (speed > 4 && player.vLong > 0) target = Math.atan2(player.vel.x, player.vel.y) * 0.45 + 0;
      if (speed > 4 && player.vLong > 0) {
        const vh = Math.atan2(player.vel.x, player.vel.y);
        target = player.heading + angleDiff(vh, player.heading) * 0.55;
      }
      if (input.down('KeyB')) target += Math.PI;
      camYaw = snap ? target : camYaw + angleDiff(target, camYaw) * (1 - Math.exp(-dt * 5.5));
      if (!dragging) orbit *= Math.exp(-dt * 2);
      const yaw = camYaw + orbit;
      const dist = mode.dist + Math.min(speed, 70) * 0.02;
      const h = mode.h;
      let cx = p.x - Math.sin(yaw) * dist, cz = p.z - Math.cos(yaw) * dist;
      // keep the camera out of buildings
      const t = city.colliders.raycast(p.x, p.z, cx, cz, 1.5, h);
      if (t < 1) { cx = p.x + (cx - p.x) * Math.max(0.15, t - 0.05); cz = p.z + (cz - p.z) * Math.max(0.15, t - 0.05); }
      camPos.set(cx, p.y + h, cz);
      if (snap) camera.position.copy(camPos);
      else camera.position.lerp(camPos, 1 - Math.exp(-dt * 12));
      lookAt.set(p.x + fx * 2.2, p.y + mode.look, p.z + fz * 2.2);
      camera.lookAt(lookAt);
    }
    // shake on impacts and at very high speed
    const sk = shake * 0.25 + Math.max(0, speed - 55) * 0.0015 + (player.nitro ? 0.02 : 0);
    if (sk > 0) camera.position.add(tmpV.set((Math.random() - 0.5) * sk, (Math.random() - 0.5) * sk, (Math.random() - 0.5) * sk));
    shake = Math.max(0, shake - dt * 2.5);
    const fovT = (mode.inside ? 72 : 62) + Math.min(24, speed * 0.28) + (player.nitro ? 8 : 0);
    camera.fov = snap ? fovT : damp(camera.fov, fovT, 4, dt);
    camera.updateProjectionMatrix();
  }

  // warm-up render so shaders compile behind the loading screen
  weather.update(0.016, player.pos, player.vel, audio);
  updateCamera(0.016, true);
  await renderer.compileAsync?.(scene, camera).catch(() => {});
  pipeline.render();
  loadStep(100, 'Ready');
  await frame();
  $('loading').classList.add('hidden');
  $('renderer-info').textContent = `${backend} · ${qName} quality · ${library ? 'Blender assets loaded' : ''}`;

  // ------------------------------------------------------------ loop
  let shed = false;
  let last = performance.now(), acc = 0, fpsAcc = 0, fpsFrames = 0, fps = 60, resTimer = 0, frameTimes = [];
  const STEP = 1 / 120;
  const noInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
  let resultsOpen = false;

  function resetToRoad() {
    const x = player.pos.x, z = player.pos.z;
    const rx = nearestRoad(x), rz = nearestRoad(z);
    let nx, nz, h;
    if (Math.abs(x - rx) < Math.abs(z - rz)) { // closest to a road along z
      const dir = Math.cos(player.heading) >= 0 ? 1 : -1;
      nx = rx + (dir > 0 ? LANES[1] : -LANES[1]); nz = clamp(z, -HALF, HALF); h = dir > 0 ? 0 : Math.PI;
    } else {
      const dir = Math.sin(player.heading) >= 0 ? 1 : -1;
      nz = rz + (dir > 0 ? -LANES[1] : LANES[1]); nx = clamp(x, -HALF, HALF); h = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    }
    player.place(nx, nz, h);
    skills.crash();
  }

  function tick(now) {
    requestAnimationFrame(tick);
    let dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    fpsAcc += dt; fpsFrames++;
    if (fpsAcc > 0.5) { fps = Math.round(fpsFrames / fpsAcc); fpsAcc = 0; fpsFrames = 0; }

    // global keys
    if (state === 'title' && (input.hit('Enter') || input.hit('Space'))) startGame();
    else if (state === 'title') {
      if (input.hit('ArrowLeft') || input.hit('KeyA')) $('prev-car').click();
      if (input.hit('ArrowRight') || input.hit('KeyD')) $('next-car').click();
    }
    if (input.hit('Escape')) togglePause(state !== 'pause');
    if (state === 'play') {
      if (input.hit('KeyC')) { camMode = (camMode + 1) % CAMS.length; hud.flash(CAMS[camMode].name.toUpperCase()); }
      if (input.hit('KeyT')) hud.flash(weather.cycleTime().toUpperCase());
      if (input.hit('KeyY')) hud.flash(weather.cycleWeather().toUpperCase());
      if (input.hit('KeyM')) hud.mapZoom = hud.mapZoom === 1 ? 0.45 : 1;
      if (input.hit('KeyH')) audio.horn();
      if (events.state === 'finished') {
        if (input.hit('Enter')) { events.exit(); }
        else if (input.hit('KeyR')) { const e = events.event; events.exit(); events.start(e); }
      } else if (input.hit('KeyR')) resetToRoad();
      if (events.state === 'free' && events.prompt && input.hit('Enter')) events.start(events.prompt);
    }

    const playing = state === 'play';
    const inp = input.read(dt);
    const wetGrip = 1 - weather.wet * 0.16;
    if (state !== 'pause') {
      env.signal.value = (now / 1000 / 34) % 1;
      const evr = playing ? events.update(dt, inp, wetGrip) : { locked: state === 'title' };
      const drive = playing && !evr.locked ? inp : { ...noInput, handbrake: true };
      acc += dt;
      while (acc >= STEP) {
        player.update(STEP, drive, wetGrip);
        acc -= STEP;
      }
      traffic.collideVehicle(player, (hit) => {
        audio.impact(hit); shake = Math.min(1, shake + hit / 15);
        fx.sparks(player.pos.x, player.pos.z, hit);
        if (hit > 5) skills.crash();
      });
      player.sync(dt);
      headlights.update(player, weather);
      traffic.update(dt, player, env.signal.value, events.ai.map((a) => a.v));
      crowd.update(dt, player);
      if (playing) skills.update(dt, player, traffic);
      if (skills.total !== credits) { credits = skills.total; localStorage.setItem('nk_credits', credits); }
      fx.carEffects(dt, player, weather.wet, env.night.value);
      for (const a of events.ai) fx.carEffects(dt, a.v, weather.wet, env.night.value);
      fx.update(dt, camera);
      weather.update(dt, player.pos, player.vel, audio);
      renderer.toneMappingExposure = weather.exposure;
      updateCamera(dt);
      if (playing) {
        audio.update(dt, player, { wet: weather.wet, rain: weather.rain, nearCrossing: Math.abs(player.pos.x - nearestRoad(player.pos.x)) < 20 && Math.abs(player.pos.z - nearestRoad(player.pos.z)) < 20 });
        hud.update(dt, player, traffic, events, events.ai, weather, fps, events.hudInfo());
      }
    }
    pipeline.render();
    input.endFrame();

    // dynamic resolution to hold frame rate
    frameTimes.push(dt);
    if (frameTimes.length > 90) frameTimes.shift();
    resTimer += dt;
    if (resTimer > 2.5 && frameTimes.length >= 60) {
      resTimer = 0;
      const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
      const maxPR = Math.min(devicePixelRatio, quality.pr);
      let np = pixelRatio;
      if (avg > 1 / 50) np = Math.max(0.5, pixelRatio - 0.1);
      else if (avg < 1 / 62 && pixelRatio < maxPR) np = Math.min(maxPR, pixelRatio + 0.05);
      if (Math.abs(np - pixelRatio) > 0.01) { pixelRatio = np; renderer.setPixelRatio(pixelRatio); }
      // still slow at the floor resolution: shed the most expensive passes once
      if (avg > 1 / 38 && pixelRatio <= 0.6 && !shed) {
        shed = true;
        city.setReflections(false);
        weather.sun.castShadow = false;
        hud.flash('PERFORMANCE MODE');
      }
    }
  }

  weather.onThunder = (k) => { audio.thunder(k); shake = Math.min(1, shake + k * 0.3); };
  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
  requestAnimationFrame(tick);
  // debug handle for automated checks
  window.__nk = { TSL, THREE, renderer, scene, camera, get player() { return player; }, weather, traffic, events, city, input, get state() { return state; }, set state(v) { state = v; }, startGame };
}

function angleDiff(a, b) { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; }

function addHeadlights(player) {
  const lights = [];
  for (const side of [-1, 1]) {
    const l = new THREE.SpotLight(0xfff2dd, 60, 70, 0.5, 0.55, 1.4);
    l.castShadow = false;
    lights.push(l);
  }
  const rig = { lights, update(p, weather) {
    const k = 0.25 + weather.exposure * 0 + (1 - Math.min(1, (1 - (window.__nkNight ?? 1)))) ;
    for (const l of lights) l.intensity = 25 + 70 * envNight();
  } };
  moveHeadlights(rig, player);
  return rig;
}
function envNight() { return env.night.value; }
function moveHeadlights(rig, player) {
  rig.lights.forEach((l, i) => {
    const side = i ? 1 : -1;
    l.position.set(side * 0.65, 0.75, 1.9);
    l.target.position.set(side * 1.2, 0, 22);
    player.root.add(l, l.target);
  });
}

main().catch((err) => {
  console.error(err);
  const t = document.getElementById('load-text');
  if (t) t.textContent = 'Failed to start: ' + (err?.message || err);
});
