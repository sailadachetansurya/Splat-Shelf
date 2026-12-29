import * as THREE from 'three';

function hash2D(x: number, y: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

// Subtle procedural 35mm cinema film grain + soft edge vignette post-processing shader
export const GRAIN_VIGNETTE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrainAmount: { value: 0.026 },
    uVignetteAmount: { value: 0.36 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uGrainAmount;
    uniform float uVignetteAmount;
    varying vec2 vUv;

    float rand(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      // Soft radial cinema vignette
      vec2 d = vUv - 0.5;
      float vig = 1.0 - smoothstep(0.32, 0.92, length(d) * 1.18) * uVignetteAmount;
      // Fine monochromatic animated film grain (eliminates sky gradient banding)
      float grain = (rand(vUv * 820.0 + fract(uTime * 11.7)) - 0.5) * uGrainAmount;
      vec3 col = tex.rgb * vig + grain;
      gl_FragColor = vec4(max(col, vec3(0.0)), tex.a);
    }
  `,
};

export interface PaperPbrMaps {
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export function createPaperPbrMaps(): PaperPbrMaps {
  const size = 256;
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;
  const bImg = bCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Fine linen-weave + organic paper fiber noise
      const weaveX = Math.sin(x * 0.95) * 0.5 + 0.5;
      const weaveY = Math.sin(y * 0.95) * 0.5 + 0.5;
      const fiber = hash2D(x, y, 7);
      const bVal = Math.round(105 + (weaveX * 0.25 + weaveY * 0.25 + fiber * 0.5) * 70);
      // Roughness stays matte-satin (0.58 - 0.86) so white text stays readable with subtle rim glint
      const rVal = Math.round(148 + (fiber * 0.6 + weaveX * 0.4) * 72);
      const idx = (y * size + x) * 4;
      bImg.data[idx] = bVal;
      bImg.data[idx + 1] = bVal;
      bImg.data[idx + 2] = bVal;
      bImg.data[idx + 3] = 255;

      rImg.data[idx] = rVal;
      rImg.data[idx + 1] = rVal;
      rImg.data[idx + 2] = rVal;
      rImg.data[idx + 3] = 255;
    }
  }
  bCtx.putImageData(bImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 3);

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(2, 3);

  return { bumpMap, roughnessMap };
}

export interface AsteroidPbrMaps {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export function createAsteroidPbrMaps(): AsteroidPbrMaps {
  const size = 256;
  const colC = document.createElement('canvas');
  colC.width = size;
  colC.height = size;
  const cCtx = colC.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const bmpC = document.createElement('canvas');
  bmpC.width = size;
  bmpC.height = size;
  const bCtx = bmpC.getContext('2d')!;
  const bImg = bCtx.createImageData(size, size);

  // Pre-seed soft craters
  const craters = Array.from({ length: 18 }, (_, i) => ({
    x: hash2D(i, 3, 19) * size,
    y: hash2D(i, 9, 23) * size,
    r: 8 + hash2D(i, 15, 29) * 26,
  }));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let h = 0.5 + (hash2D(x * 0.25, y * 0.25, 3) - 0.5) * 0.35 + (hash2D(x, y, 11) - 0.5) * 0.16;
      for (const cr of craters) {
        const d = Math.hypot(x - cr.x, y - cr.y);
        if (d < cr.r) {
          const t = d / cr.r;
          // Recessed pit with slightly raised rim
          h -= (1 - t * t) * 0.28;
          if (t > 0.72) h += 0.12 * Math.sin(((t - 0.72) / 0.28) * Math.PI);
        }
      }
      const clamped = Math.max(0.05, Math.min(0.95, h));
      const idx = (y * size + x) * 4;
      // Cool slate-iron rocky tint catching starlight & warm amber dust
      cImg.data[idx] = Math.round(62 + clamped * 92);
      cImg.data[idx + 1] = Math.round(60 + clamped * 88);
      cImg.data[idx + 2] = Math.round(68 + clamped * 94);
      cImg.data[idx + 3] = 255;

      const bv = Math.round(clamped * 255);
      bImg.data[idx] = bv;
      bImg.data[idx + 1] = bv;
      bImg.data[idx + 2] = bv;
      bImg.data[idx + 3] = 255;
    }
  }
  cCtx.putImageData(cImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = new THREE.CanvasTexture(colC);
  map.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bmpC);
  const roughnessMap = new THREE.CanvasTexture(bmpC);
  return { map, bumpMap, roughnessMap };
}

export function createDisplacedAsteroidGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n1 = Math.sin(v.x * 2.7 + seed) * Math.cos(v.y * 2.9 - seed * 0.6);
    const n2 = Math.sin(v.z * 3.8 + v.x * 1.9 + seed * 1.7);
    const scale = 0.82 + n1 * 0.16 + n2 * 0.09;
    v.multiplyScalar(scale);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}
