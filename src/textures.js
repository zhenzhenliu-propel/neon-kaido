// Every texture in the game is painted here at load time on a canvas.
import * as THREE from 'three/webgpu';
import { rng } from './constants.js';

const JP = '"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic","Noto Sans JP","Meiryo",sans-serif';
const JP_SERIF = '"Hiragino Mincho ProN","Yu Mincho","Noto Serif JP",serif';

const WORDS_V = ['ラーメン', '居酒屋', 'カラオケ', '焼肉', '寿司', 'ホテル', '薬局', '喫茶', 'ゲーム', '麻雀',
  '餃子', 'うどん', '酒場', '電器', '占い', '銭湯', '本日営業', '二十四時間', '焼鳥', '書店', '質屋', '天ぷら', 'バー', '映画館'];
const WORDS_H = ['夜のラーメン', 'KARAOKE 歌広場', '焼肉 炎', 'ゲームセンター', '居酒屋 月', 'BAR NEON', 'ホテル 星空',
  'ドラッグ 光', '寿司 海', '電気街', 'カフェ 雨音', '24H 営業中', 'パチスロ 銀河', 'うどん 一番', 'クラブ 夜桜', 'ネオン街'];
const SHOP = ['コンビニ', 'ラーメン', '寿司', 'カフェ', '薬局', '書店', '花屋', '服', 'パン', '居酒屋', '弁当', '時計',
  '眼鏡', 'ゲーム', '電器', '焼鳥', 'たこ焼', '果物', '靴', '雑貨', '牛丼', 'ケーキ', '酒', 'スポーツ',
  '喫茶', '本', '音楽', '写真', '玩具', '茶', '蕎麦', '洋菓子'];
const NEON = ['#ff2d6f', '#ff7a1a', '#ffd31a', '#2dff8a', '#1ae8ff', '#3d7bff', '#b84dff', '#ff4df0', '#ffffff', '#ff3b30'];

function tex(canvas, repeat = false) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function glowText(g, text, x, y, color, size, font = JP) {
  g.font = `900 ${size}px ${font}`;
  g.fillStyle = color;
  g.shadowColor = color;
  g.shadowBlur = size * 0.35;
  g.fillText(text, x, y);
  g.shadowBlur = size * 0.12;
  g.fillStyle = '#ffffff';
  g.globalAlpha = 0.55;
  g.fillText(text, x, y);
  g.globalAlpha = 1;
  g.shadowBlur = 0;
}

/** Vertical neon signs: 16 cells of 128x1024. */
export function makeVerticalSigns() {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 1024;
  const g = c.getContext('2d');
  const r = rng(7);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < 16; i++) {
    const x0 = i * 128;
    const col = NEON[i % NEON.length];
    const style = i % 3;
    g.fillStyle = style === 0 ? '#06060a' : style === 1 ? col : '#f4efe6';
    g.fillRect(x0 + 4, 4, 120, 1016);
    g.strokeStyle = style === 1 ? '#ffffff' : col; g.lineWidth = 6;
    g.shadowColor = col; g.shadowBlur = 18;
    g.strokeRect(x0 + 10, 10, 108, 1004);
    g.shadowBlur = 0;
    const word = WORDS_V[(i * 5 + 3) % WORDS_V.length];
    const chars = [...word];
    const step = Math.min(200, 940 / chars.length);
    const size = Math.min(100, step * 0.86);
    chars.forEach((ch, k) => {
      const y = 512 - ((chars.length - 1) * step) / 2 + k * step;
      if (style === 1) glowText(g, ch, x0 + 64, y, '#ffffff', size);
      else if (style === 2) { g.font = `900 ${size}px ${JP_SERIF}`; g.fillStyle = ['#c0161b', '#0e2b6b', '#111'][i % 3]; g.fillText(ch, x0 + 64, y); }
      else glowText(g, ch, x0 + 64, y, col, size);
    });
    if (r() > 0.5) { // small top badge
      g.fillStyle = col; g.fillRect(x0 + 24, 24, 80, 28);
    }
  }
  return tex(c);
}

/** Horizontal signs / billboards: 4 x 8 cells of 512x128. */
export function makeHorizontalSigns() {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 1024;
  const g = c.getContext('2d');
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < 32; i++) {
    const x0 = (i % 4) * 512, y0 = Math.floor(i / 4) * 128;
    const col = NEON[(i * 3) % NEON.length];
    const col2 = NEON[(i * 7 + 2) % NEON.length];
    const style = i % 4;
    if (style === 0) {
      const gr = g.createLinearGradient(x0, y0, x0 + 512, y0);
      gr.addColorStop(0, col); gr.addColorStop(1, col2);
      g.fillStyle = gr; g.fillRect(x0 + 3, y0 + 3, 506, 122);
      g.font = `900 66px ${JP}`; g.fillStyle = '#fff'; g.fillText(WORDS_H[i % 16], x0 + 256, y0 + 66);
    } else if (style === 1) {
      g.fillStyle = '#050508'; g.fillRect(x0 + 3, y0 + 3, 506, 122);
      glowText(g, WORDS_H[i % 16], x0 + 256, y0 + 66, col, 62);
      g.strokeStyle = col2; g.lineWidth = 4; g.shadowColor = col2; g.shadowBlur = 12;
      g.strokeRect(x0 + 12, y0 + 12, 488, 104); g.shadowBlur = 0;
    } else if (style === 2) {
      g.fillStyle = '#f5f1e8'; g.fillRect(x0 + 3, y0 + 3, 506, 122);
      g.fillStyle = col; g.fillRect(x0 + 3, y0 + 3, 90, 122);
      g.font = `900 58px ${JP}`; g.fillStyle = '#16161a'; g.fillText(WORDS_H[i % 16], x0 + 300, y0 + 66);
    } else {
      g.fillStyle = col; g.fillRect(x0 + 3, y0 + 3, 506, 122);
      g.font = `900 70px ${JP_SERIF}`; g.fillStyle = '#0a0a0a'; g.fillText(WORDS_H[(i + 5) % 16], x0 + 256, y0 + 68);
    }
  }
  return tex(c);
}

/** Lit shop fronts: 8 x 4 cells of 256x256 (bottom 75% glass, top fascia). */
export function makeStorefronts() {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 1024;
  const g = c.getContext('2d');
  const r = rng(11);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let i = 0; i < 32; i++) {
    const x0 = (i % 8) * 256, y0 = Math.floor(i / 8) * 256;
    const col = NEON[(i * 3 + 1) % NEON.length];
    const warm = r() > 0.4;
    // interior
    const gr = g.createLinearGradient(0, y0 + 60, 0, y0 + 256);
    gr.addColorStop(0, warm ? '#f2cf98' : '#d8e8f4'); gr.addColorStop(1, warm ? '#7a4a24' : '#55687a');
    g.fillStyle = gr; g.fillRect(x0, y0 + 60, 256, 196);
    // shelves / goods silhouettes
    for (let s = 0; s < 4; s++) {
      g.fillStyle = 'rgba(40,30,30,0.55)'; g.fillRect(x0 + 10, y0 + 96 + s * 38, 236, 5);
      for (let k = 0; k < 14; k++) {
        g.fillStyle = `hsla(${r() * 360},${35 + r() * 30}%,${35 + r() * 25}%,0.8)`;
        g.fillRect(x0 + 12 + k * 17, y0 + 76 + s * 38, 12, 18);
      }
    }
    // people silhouettes
    for (let k = 0; k < 2; k++) if (r() > 0.4) {
      const px = x0 + 30 + r() * 190;
      g.fillStyle = 'rgba(20,16,18,0.8)';
      g.beginPath(); g.arc(px, y0 + 160, 11, 0, Math.PI * 2); g.fill();
      g.fillRect(px - 14, y0 + 172, 28, 84);
    }
    // mullions and door
    g.fillStyle = '#1b1c20';
    g.fillRect(x0, y0 + 60, 256, 6);
    for (const mx of [0, 84, 170, 250]) g.fillRect(x0 + mx, y0 + 60, 6, 196);
    // fascia
    g.fillStyle = r() > 0.5 ? col : '#121318';
    g.fillRect(x0, y0, 256, 60);
    const fasciaTxt = SHOP[i % SHOP.length];
    if (g.fillStyle === '#121318') glowText(g, fasciaTxt, x0 + 128, y0 + 32, col, 40);
    else { g.font = `900 40px ${JP}`; g.fillStyle = '#fff'; g.fillText(fasciaTxt, x0 + 128, y0 + 32); }
    // noren curtain on some
    if (i % 4 === 1) {
      g.fillStyle = ['#1d2a5c', '#7a1420', '#222'][i % 3];
      for (let k = 0; k < 4; k++) g.fillRect(x0 + 92 + k * 19, y0 + 66, 16, 60);
    }
  }
  return tex(c);
}

/** Big screen advertisements: 2x2 cells of 1024x512. */
export function makeAds() {
  const c = document.createElement('canvas'); c.width = 2048; c.height = 1024;
  const g = c.getContext('2d');
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const ads = [
    ['#ff2d6f', '#3d0b6b', '夜を走れ', 'NEON KAIDŌ'],
    ['#00e0ff', '#001a40', '雨の東京', 'RAIN CITY LIVE'],
    ['#ffd31a', '#7a1a00', '新発売', 'KAZE GT  /  RAIDEN RS'],
    ['#2dff8a', '#00241a', '未来は今', 'TOKYO 2049'],
  ];
  ads.forEach(([a, b, jp, en], i) => {
    const x0 = (i % 2) * 1024, y0 = Math.floor(i / 2) * 512;
    const gr = g.createRadialGradient(x0 + 700, y0 + 200, 20, x0 + 512, y0 + 256, 700);
    gr.addColorStop(0, a); gr.addColorStop(1, b);
    g.fillStyle = gr; g.fillRect(x0, y0, 1024, 512);
    for (let k = 0; k < 18; k++) {
      g.strokeStyle = `rgba(255,255,255,${0.04 + (k % 3) * 0.03})`; g.lineWidth = 30;
      g.beginPath(); g.moveTo(x0 - 200 + k * 80, y0 + 512); g.lineTo(x0 + 200 + k * 80, y0); g.stroke();
    }
    g.font = `900 190px ${JP}`; g.fillStyle = '#fff'; g.shadowColor = a; g.shadowBlur = 40;
    g.fillText(jp, x0 + 512, y0 + 220); g.shadowBlur = 0;
    g.font = `800 64px "Helvetica Neue",Arial,sans-serif`; g.fillStyle = '#fff';
    g.fillText(en, x0 + 512, y0 + 400);
  });
  return tex(c);
}
