// World layout. The city is a grid of road lines PITCH metres apart.
export const N = 8;                 // drivable blocks per side
export const PITCH = 96;            // road centre-line spacing
export const HALF = (N * PITCH) / 2; // 384: outer ring road position
export const ROAD_HW = 8;           // carriageway half width (2 lanes each way)
export const WALK = 4.5;            // sidewalk width
export const SETBACK = ROAD_HW + WALK; // building line from road centre
export const CURB = 0.15;           // sidewalk height
export const LIMIT = HALF + 40;     // hard world clamp
export const LANES = [2.0, 5.6];    // lane centre offsets (Japan keeps left)
export const EXPRESSWAY_Z = -HALF + PITCH * 2; // elevated expressway follows this road
export const EXPRESSWAY_H = 13;

export const roadLines = [];
for (let k = 0; k <= N; k++) roadLines.push(-HALF + k * PITCH);

export const nearestRoad = (v) => Math.round((v + HALF) / PITCH) * PITCH - HALF;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

// deterministic random
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function groundHeight(x, z) {
  const lx = ((x + HALF) % PITCH + PITCH) % PITCH;
  const lz = ((z + HALF) % PITCH + PITCH) % PITCH;
  const dx = Math.min(lx, PITCH - lx), dz = Math.min(lz, PITCH - lz);
  return dx > ROAD_HW && dz > ROAD_HW ? CURB : 0;
}

export const KMH = 3.6;
