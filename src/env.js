// Shared shader uniforms driven by the weather / time-of-day system.
import { uniform, vec3, color } from 'three/tsl';
import * as THREE from 'three/webgpu';

export const env = {
  night: uniform(1),        // 0 = full day, 1 = full night
  wet: uniform(0),          // road wetness
  rain: uniform(0),         // rain intensity
  flash: uniform(0),        // lightning
  neon: uniform(1),         // neon sign brightness
  windows: uniform(1),      // fraction of lit windows multiplier
  signal: uniform(0),       // traffic-signal phase 0..1
  sunDir: uniform(new THREE.Vector3(0.3, 0.6, -0.4)),
  skyTop: uniform(new THREE.Color(0x02030a)),
  skyHorizon: uniform(new THREE.Color(0x1a1030)),
  cloudColor: uniform(new THREE.Color(0x30222a)),
  cloudCover: uniform(0.4),
  fogColor: uniform(new THREE.Color(0x0b0a14)),
  carPos: uniform(new THREE.Vector3()),
};
