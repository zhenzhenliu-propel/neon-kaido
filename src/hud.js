// DOM + canvas HUD: speedometer, minimap, event panel, skill chain, banners, prompts.
import { HALF, PITCH, roadLines, EXPRESSWAY_Z, KMH, ROAD_HW } from './constants.js';
import { fmt } from './events.js';

const $ = (id) => document.getElementById(id);

export class HUD {
  constructor() {
    this.speedo = $('speedo').getContext('2d');
    this.map = $('minimap').getContext('2d');
    this.mapZoom = 1;
    this.banners = [];
    this.skillT = 0;
  }
  show(on) { $('hud').classList.toggle('hidden', !on); }

  drawSpeedo(car) {
    const g = this.speedo, W = 260, H = 260, cx = 130, cy = 138, R = 108;
    g.clearRect(0, 0, W, H);
    const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
    const rpmK = Math.min(1, car.rpm / (car.spec.redline + 500));
    // track
    g.lineCap = 'round';
    g.lineWidth = 10; g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.beginPath(); g.arc(cx, cy, R, a0, a1); g.stroke();
    // redline zone
    const rl = car.spec.redline / (car.spec.redline + 500);
    g.strokeStyle = 'rgba(255,45,111,0.35)';
    g.beginPath(); g.arc(cx, cy, R, a0 + (a1 - a0) * (rl - 0.08), a1); g.stroke();
    // rpm fill
    const grad = g.createLinearGradient(cx - R, 0, cx + R, 0);
    grad.addColorStop(0, '#1ae8ff'); grad.addColorStop(0.7, '#b84dff'); grad.addColorStop(1, '#ff2d6f');
    g.strokeStyle = grad; g.shadowColor = rpmK > rl - 0.05 ? '#ff2d6f' : '#1ae8ff'; g.shadowBlur = 14;
    g.beginPath(); g.arc(cx, cy, R, a0, a0 + (a1 - a0) * rpmK); g.stroke();
    g.shadowBlur = 0;
    // ticks
    g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.5)';
    const steps = Math.ceil((car.spec.redline + 500) / 1000);
    g.font = '600 12px "Helvetica Neue",Arial'; g.fillStyle = 'rgba(255,255,255,0.6)'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (a1 - a0) * (i * 1000) / (car.spec.redline + 500);
      if (a > a1 + 0.001) break;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * (R - 18), cy + Math.sin(a) * (R - 18)); g.lineTo(cx + Math.cos(a) * (R - 10), cy + Math.sin(a) * (R - 10)); g.stroke();
      g.fillText(i, cx + Math.cos(a) * (R - 30), cy + Math.sin(a) * (R - 30));
    }
    // speed
    const kmh = Math.round(car.speed * KMH);
    g.fillStyle = '#fff'; g.font = 'italic 800 64px "Avenir Next Condensed","Helvetica Neue",Arial';
    g.fillText(kmh, cx, cy - 4);
    g.font = '700 13px "Helvetica Neue",Arial'; g.fillStyle = 'rgba(255,255,255,0.55)';
    g.fillText('KM/H', cx, cy + 32);
    // gear
    g.font = 'italic 800 30px "Avenir Next Condensed","Helvetica Neue",Arial';
    g.fillStyle = car.rpm > car.spec.redline * 0.93 ? '#ff2d6f' : '#1ae8ff';
    g.fillText(car.reverse ? 'R' : car.speed < 0.5 && car.throttle < 0.1 ? 'N' : car.gear, cx, cy + 66);
    // nitro bar
    g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,0.08)';
    g.beginPath(); g.arc(cx, cy, R + 14, Math.PI * 0.8, Math.PI * 1.2); g.stroke();
    g.strokeStyle = car.nitro ? '#ffffff' : '#ff7a1a'; g.shadowColor = '#ff7a1a'; g.shadowBlur = car.nitro ? 16 : 6;
    g.beginPath(); g.arc(cx, cy, R + 14, Math.PI * 1.2 - Math.PI * 0.4 * car.nitroFuel, Math.PI * 1.2); g.stroke();
    g.shadowBlur = 0;
  }

  drawMap(player, traffic, events, ai) {
    const g = this.map, S = 240, c = S / 2;
    const scale = 0.32 * this.mapZoom; // px per metre
    g.clearRect(0, 0, S, S);
    g.save();
    g.beginPath(); g.arc(c, c, c - 2, 0, Math.PI * 2); g.clip();
    g.fillStyle = 'rgba(6,8,16,0.82)'; g.fillRect(0, 0, S, S);
    g.translate(c, c);
    g.rotate(player.heading - Math.PI);
    g.scale(scale, scale);
    g.translate(-player.pos.x, -player.pos.z);
    // blocks
    g.fillStyle = 'rgba(80,90,130,0.35)';
    for (let i = 0; i < roadLines.length - 1; i++) for (let j = 0; j < roadLines.length - 1; j++) {
      g.fillRect(roadLines[i] + ROAD_HW, roadLines[j] + ROAD_HW, PITCH - ROAD_HW * 2, PITCH - ROAD_HW * 2);
    }
    // roads
    g.strokeStyle = 'rgba(170,190,230,0.55)'; g.lineWidth = ROAD_HW * 1.6;
    g.beginPath();
    for (const L of roadLines) { g.moveTo(L, -HALF); g.lineTo(L, HALF); g.moveTo(-HALF, L); g.lineTo(HALF, L); }
    g.stroke();
    // expressway
    g.strokeStyle = 'rgba(255,170,60,0.55)'; g.lineWidth = 5;
    g.beginPath(); g.moveTo(-HALF, EXPRESSWAY_Z); g.lineTo(HALF, EXPRESSWAY_Z); g.stroke();
    // event route
    const cps = events.checkpoints;
    if (cps.length && events.state !== 'free') {
      g.strokeStyle = '#ff2d6f'; g.lineWidth = 7; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(cps[Math.max(0, events.cp - 1)][0], cps[Math.max(0, events.cp - 1)][1]);
      for (let i = events.cp; i < cps.length; i++) g.lineTo(cps[i][0], cps[i][1]);
      g.stroke();
      if (events.cp < cps.length) { g.fillStyle = '#1ae8ff'; g.beginPath(); g.arc(cps[events.cp][0], cps[events.cp][1], 12, 0, 7); g.fill(); }
    }
    // traffic
    g.fillStyle = 'rgba(255,255,255,0.55)';
    for (const t of traffic.cars) if (t.alive) g.fillRect(t.x - 2.5, t.z - 2.5, 5, 5);
    // racers
    g.fillStyle = '#ffd31a';
    for (const a of ai) { g.beginPath(); g.arc(a.v.pos.x, a.v.pos.z, 6, 0, 7); g.fill(); }
    // event markers
    if (events.state === 'free') for (const { e } of events.markers) {
      g.fillStyle = '#' + e.color.toString(16).padStart(6, '0');
      g.beginPath(); g.arc(e.start.x, e.start.z, 13, 0, 7); g.fill();
      g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke();
    }
    g.restore();
    // player arrow (always centre, up)
    g.fillStyle = '#fff'; g.shadowColor = '#1ae8ff'; g.shadowBlur = 10;
    g.beginPath(); g.moveTo(c, c - 11); g.lineTo(c + 8, c + 9); g.lineTo(c, c + 4); g.lineTo(c - 8, c + 9); g.closePath(); g.fill();
    g.shadowBlur = 0;
    g.strokeStyle = 'rgba(26,232,255,0.6)'; g.lineWidth = 2;
    g.beginPath(); g.arc(c, c, c - 2, 0, Math.PI * 2); g.stroke();
    // north marker
    g.fillStyle = '#ff2d6f'; g.font = '700 13px "Helvetica Neue"'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('N', c - Math.sin(player.heading) * (c - 14), c + Math.cos(player.heading) * (c - 14));
  }

  update(dt, car, traffic, events, ai, weather, fps, info) {
    this.drawSpeedo(car);
    this.drawMap(car, traffic, events, ai);
    $('fps').textContent = `${fps} FPS`;
    $('cond').textContent = `${weather.timeName.toUpperCase()} · ${weather.weatherName.toUpperCase()}`;
    const ev = $('event');
    if (info) {
      ev.classList.remove('hidden');
      $('ev-name').textContent = info.name;
      let main = '', sub = '';
      if (info.type === 'drift') { main = info.score.toLocaleString(); sub = `${info.left.toFixed(1)}s · target ${(info.target[1] / 1000)}k`; }
      else if (info.type === 'timeattack') { main = info.left.toFixed(2); sub = `checkpoint ${info.cp}`; }
      else if (info.type === 'speedtrap') { main = `${Math.round(car.speed * KMH)}`; sub = `targets ${info.target.join(' / ')} km/h`; }
      else { main = `${info.pos}<small>/${info.of}</small>`; sub = `${fmt(info.t)} · cp ${info.cp}`; }
      $('ev-main').innerHTML = main; $('ev-sub').textContent = sub;
    } else ev.classList.add('hidden');
    if (this.skillT > 0) { this.skillT -= dt; if (this.skillT <= 0) $('skill').classList.remove('on'); }
  }

  skill(label, chain, mult) {
    const el = $('skill');
    el.classList.add('on');
    $('skill-label').textContent = label;
    $('skill-pts').textContent = chain.toLocaleString();
    $('skill-mult').textContent = `x${mult}`;
    el.classList.remove('bank', 'fail');
    this.skillT = 3.4;
  }
  skillBank(pts, total) {
    const el = $('skill');
    el.classList.add('on', 'bank');
    $('skill-label').textContent = 'BANKED';
    $('skill-pts').textContent = '+' + pts.toLocaleString();
    $('skill-mult').textContent = '';
    $('credits').textContent = total.toLocaleString();
    this.skillT = 1.8;
  }
  skillFail() {
    const el = $('skill');
    el.classList.add('on', 'fail');
    $('skill-label').textContent = 'CHAIN BROKEN';
    $('skill-mult').textContent = '';
    this.skillT = 1.4;
  }
  flash(text, cls = '') {
    const el = document.createElement('div');
    el.className = 'banner ' + cls; el.textContent = text;
    $('banners').appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }
  countdown(v) {
    const el = $('countdown');
    el.textContent = v; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }
  prompt(e) {
    const el = $('prompt');
    if (!e) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.innerHTML = `<div class="p-jp">${e.jp}</div><div class="p-name">${e.name}</div><div class="p-desc">${e.desc}</div><div class="p-key"><kbd>Enter</kbd> start event</div>`;
    el.style.setProperty('--c', '#' + e.color.toString(16).padStart(6, '0'));
  }
  eventStart(e) { $('prompt').classList.add('hidden'); this.flash(e.name.toUpperCase(), 'big'); }
  eventEnd(r) {
    const el = $('results');
    el.classList.remove('hidden');
    el.innerHTML = `<div class="r-medal ${r.medal ? r.medal.toLowerCase() : ''}">${r.medal || ''}</div><h2>${r.title}</h2>${r.lines.map((l) => `<p>${l}</p>`).join('')}
      <div class="r-reward">${r.reward ? '+' + r.reward.toLocaleString() + ' CR' : ''}</div><div class="p-key"><kbd>Enter</kbd> continue &nbsp; <kbd>R</kbd> retry</div>`;
  }
  eventExit() { $('results').classList.add('hidden'); $('event').classList.add('hidden'); }
  credits(v) { $('credits').textContent = v.toLocaleString(); }
}
