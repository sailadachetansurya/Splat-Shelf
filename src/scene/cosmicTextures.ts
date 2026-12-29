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
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
}

function sampleWrapped(arr: Float32Array, size: number, x: number, y: number): number {
  const wx = ((x % size) + size) % size;
  const wy = ((y % size) + size) % size;
  return arr[wy * size + wx];
}

export function createAsteroidPbrMaps(): AsteroidPbrMaps {
  const size = 256;
  const heightField = new Float32Array(size * size);
  const aoField = new Float32Array(size * size);

  const craters = Array.from({ length: 22 }, (_, i) => ({
    x: hash2D(i, 3, 19) * size,
    y: hash2D(i, 9, 23) * size,
    r: 8 + hash2D(i, 15, 29) * 28,
    depth: 0.22 + hash2D(i, 21, 37) * 0.22,
  }));

  // Seamless periodic fBM-like heightfield + recessed craters + AO cavity darkening
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const macro =
        Math.sin(u * 2.0 + 0.4) * Math.cos(v * 2.0 - 0.3) * 0.14 +
        Math.sin(u * 4.0 - v * 3.0 + 1.1) * 0.08 +
        Math.cos(u * 7.0 + v * 5.0 - 0.8) * 0.05;
      const grain = (hash2D(x, y, 11) - 0.5) * 0.12 + (hash2D(Math.floor(x / 2), Math.floor(y / 2), 17) - 0.5) * 0.14;
      let h = 0.54 + macro + grain;
      let ao = 0.88 + macro * 0.45;

      for (const cr of craters) {
        // Wrap-aware shortest toroidal distance
        let dx = Math.abs(x - cr.x);
        let dy = Math.abs(y - cr.y);
        if (dx > size * 0.5) dx = size - dx;
        if (dy > size * 0.5) dy = size - dy;
        const d = Math.hypot(dx, dy);
        if (d < cr.r) {
          const t = d / cr.r;
          const bowl = (1 - t * t) * cr.depth;
          h -= bowl;
          ao -= (1 - t * t) * 0.48;
          if (t > 0.68) {
            const rim = Math.sin(((t - 0.68) / 0.32) * Math.PI);
            h += rim * cr.depth * 0.45;
            ao += rim * 0.12;
          }
        }
      }

      const clampedH = Math.max(0.04, Math.min(0.96, h));
      heightField[y * size + x] = clampedH;
      aoField[y * size + x] = Math.max(0.18, Math.min(1.0, ao));
    }
  }

  const colC = document.createElement('canvas');
  colC.width = colC.height = size;
  const cCtx = colC.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const nrmC = document.createElement('canvas');
  nrmC.width = nrmC.height = size;
  const nCtx = nrmC.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);

  const rghC = document.createElement('canvas');
  rghC.width = rghC.height = size;
  const rCtx = rghC.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const aoC = document.createElement('canvas');
  aoC.width = aoC.height = size;
  const aCtx = aoC.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);

  const normalStrength = 4.2;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = heightField[y * size + x];
      const ao = aoField[y * size + x];
      const idx = (y * size + x) * 4;

      // Albedo: dark iron-basalt rock with subtle mineral warmth on high ridges
      const ridge = Math.max(0, h - 0.56) * 2.0;
      const tone = 0.72 + ao * 0.28;
      cImg.data[idx] = Math.min(255, Math.round((56 + h * 78 + ridge * 38) * tone));
      cImg.data[idx + 1] = Math.min(255, Math.round((54 + h * 70 + ridge * 24) * tone));
      cImg.data[idx + 2] = Math.min(255, Math.round((62 + h * 76) * tone));
      cImg.data[idx + 3] = 255;

      // Sobel 3x3 tangent-space normal map from wrapped heightfield
      const tl = sampleWrapped(heightField, size, x - 1, y - 1);
      const l = sampleWrapped(heightField, size, x - 1, y);
      const bl = sampleWrapped(heightField, size, x - 1, y + 1);
      const t = sampleWrapped(heightField, size, x, y - 1);
      const b = sampleWrapped(heightField, size, x, y + 1);
      const tr = sampleWrapped(heightField, size, x + 1, y - 1);
      const r = sampleWrapped(heightField, size, x + 1, y);
      const br = sampleWrapped(heightField, size, x + 1, y + 1);
      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      const nx = -gx * normalStrength;
      const ny = -gy * normalStrength;
      const nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nImg.data[idx] = Math.round(((nx * invLen) * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round(((ny * invLen) * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round(((nz * invLen) * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      // Roughness: crater dust is very matte (~0.92), exposed iron ridges catch specular (~0.48)
      const rough = Math.max(0.42, Math.min(0.96, 0.94 - ridge * 0.44 - (1 - ao) * -0.08));
      const rv = Math.round(rough * 255);
      rImg.data[idx] = rv;
      rImg.data[idx + 1] = rv;
      rImg.data[idx + 2] = rv;
      rImg.data[idx + 3] = 255;

      // AO map
      const av = Math.round(ao * 255);
      aImg.data[idx] = av;
      aImg.data[idx + 1] = av;
      aImg.data[idx + 2] = av;
      aImg.data[idx + 3] = 255;
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  aCtx.putImageData(aImg, 0, 0);

  const map = new THREE.CanvasTexture(colC);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;

  const normalMap = new THREE.CanvasTexture(nrmC);
  normalMap.wrapS = normalMap.wrapT = THREE.RepeatWrapping;

  const roughnessMap = new THREE.CanvasTexture(rghC);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;

  const aoMap = new THREE.CanvasTexture(aoC);
  aoMap.wrapS = aoMap.wrapT = THREE.RepeatWrapping;

  return { map, normalMap, roughnessMap, aoMap };
}

export function createSpaceEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#070b18');

  // Subtle low-intensity warm dust card (galactic core direction)
  const warmPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(18, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 0.62, 0.32), side: THREE.DoubleSide })
  );
  warmPanel.position.set(16, 4, 10);
  warmPanel.lookAt(0, 0, 0);
  envScene.add(warmPanel);

  // Subtle cool starlight rim panel
  const coolPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.28, 0.46, 0.78), side: THREE.DoubleSide })
  );
  coolPanel.position.set(-18, -6, -12);
  coolPanel.lookAt(0, 0, 0);
  envScene.add(coolPanel);

  // Overhead faint indigo bounce
  const topPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(30, 30),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.12, 0.18, 0.32), side: THREE.DoubleSide })
  );
  topPanel.position.set(0, 22, 0);
  topPanel.rotation.x = Math.PI * 0.5;
  envScene.add(topPanel);

  const envRT = pmrem.fromScene(envScene, 0.08);
  warmPanel.geometry.dispose();
  (warmPanel.material as THREE.Material).dispose();
  coolPanel.geometry.dispose();
  (coolPanel.material as THREE.Material).dispose();
  topPanel.geometry.dispose();
  (topPanel.material as THREE.Material).dispose();
  pmrem.dispose();

  return envRT.texture;
}

export function createDisplacedAsteroidGeometry(seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 2);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n1 = Math.sin(v.x * 2.7 + seed) * Math.cos(v.y * 2.9 - seed * 0.6);
    const n2 = Math.sin(v.z * 3.8 + v.x * 1.9 + seed * 1.7);
    const scale = 0.80 + n1 * 0.17 + n2 * 0.10;
    v.multiplyScalar(scale);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const uv = geo.getAttribute('uv');
  if (uv) geo.setAttribute('uv1', uv.clone());
  return geo;
}

export function createDebrisShardGeometry(seed: number): THREE.BufferGeometry {
  // Low-poly jagged angular rock shard for instanced solid debris during detonation
  const geo = new THREE.IcosahedronGeometry(0.32, 0);
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const stretchX = 1.0 + 0.55 * Math.sin(v.y * 4.3 + seed);
    const stretchY = 0.68 + 0.42 * Math.cos(v.z * 3.9 - seed * 0.8);
    const stretchZ = 0.55 + 0.45 * Math.sin(v.x * 5.1 + seed * 1.3);
    v.set(v.x * stretchX, v.y * stretchY, v.z * stretchZ);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  const uv = geo.getAttribute('uv');
  if (uv) geo.setAttribute('uv1', uv.clone());
  return geo;
}
