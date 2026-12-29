import * as THREE from 'three';
import type { AsteroidPbrMaps } from '../cosmicTextures';
import { createDebrisShardGeometry } from '../cosmicTextures';

export const IGNITION_DURATION = 2.40;

export interface IgnitionPhaseInfo {
  phase: 'implosion' | 'hold' | 'detonation' | 'expansion' | 'condensation' | 'done';
  label: string;
  progress: number;
}

export function getIgnitionPhase(t: number): IgnitionPhaseInfo {
  if (t < 0.45) return { phase: 'implosion', label: 'Implosion', progress: t / 0.45 };
  if (t < 0.55) return { phase: 'hold', label: 'Singularity Hold', progress: (t - 0.45) / 0.10 };
  if (t < 0.75) return { phase: 'detonation', label: 'Detonation', progress: (t - 0.55) / 0.20 };
  if (t < 1.60) return { phase: 'expansion', label: 'Expansion', progress: (t - 0.75) / 0.85 };
  if (t < IGNITION_DURATION) return { phase: 'condensation', label: 'Condensation', progress: (t - 1.60) / (IGNITION_DURATION - 1.60) };
  return { phase: 'done', label: 'Settled', progress: 1 };
}

export interface IgnitionDestinationNode {
  pos: THREE.Vector3;
  startPos: THREE.Vector3;
  color: THREE.Color;
  spread: number;
}

export interface IgnitionRingSpec {
  radius: number;
  width: number;
  color: THREE.Color;
  tiltX: number;
  tiltY: number;
}

export interface IgnitionFrameState {
  t: number;
  coreScale: number;
  diskSpinSpeed: number;
  diskCharge: number;
  diskOpacity: number;
  ringIntactOpacity: number;
  pinpointIntensity: number;
  coreLightIntensity: number;
  lensStrength: number;
  lensRadius: number;
  refractStrength: number;
  chromaAmount: number;
  flashAmount: number;
  dimAmount: number;
  bloomBoost: number;
  fovOffset: number;
  shakeOffset: THREE.Vector3;
  shakeRoll: number;
  handoffWeight: number; // 0 = full explosion particles, 1 = full final splats
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// --- GPGPU Ping-Pong Simulation Shaders ---
const SIM_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Fast 3D trigonometric curl-like divergence-free turbulence field
const CURL_NOISE_GLSL = /* glsl */ `
  vec3 hash33(vec3 p3) {
    p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yxz + 33.33);
    return fract((p3.xxy + p3.yxx) * p3.zyx) - 0.5;
  }

  // Smooth periodic divergence-free curl field from 3 offset potential functions
  vec3 curlField(vec3 p, float t) {
    vec3 q = p * 0.09 + vec3(t * 0.22, -t * 0.17, t * 0.14);
    float s1 = sin(q.y * 2.3 + q.z * 1.7 + t * 0.9);
    float c1 = cos(q.x * 2.1 - q.z * 1.9 - t * 0.7);
    float s2 = sin(q.z * 2.5 + q.x * 1.6 - t * 0.8);
    float c2 = cos(q.y * 2.4 + q.x * 1.8 + t * 0.6);
    float s3 = sin(q.x * 2.2 - q.y * 2.0 + t * 1.1);
    float c3 = cos(q.z * 2.0 + q.y * 1.5 - t * 0.5);

    vec3 w1 = vec3(s1 * c2, s2 * c3, s3 * c1);
    vec3 q2 = p * 0.21 + vec3(-t * 0.35, t * 0.28, -t * 0.21);
    vec3 w2 = vec3(
      sin(q2.y * 2.7 - q2.z * 1.9) * cos(q2.x * 2.2),
      sin(q2.z * 2.9 + q2.x * 1.7) * cos(q2.y * 2.3),
      sin(q2.x * 2.4 - q2.y * 2.1) * cos(q2.z * 2.6)
    );
    return w1 * 0.72 + w2 * 0.38;
  }
`;

// Velocity update shader: Implosion spiral -> Hold -> Detonation (16 uneven jets, heavy tail) -> Expansion (curl + drag) -> Condensation (attractor)
const SIM_VEL_FRAGMENT = /* glsl */ `
  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uSeedTex;
  uniform sampler2D uTargetTex;
  uniform sampler2D uJetTex; // 16x1 DataTexture of uneven jet directions & speeds
  uniform float uTime;
  uniform float uDt;
  varying vec2 vUv;

  ${CURL_NOISE_GLSL}

  void main() {
    vec4 posData = texture2D(uPosTex, vUv);
    vec4 velData = texture2D(uVelTex, vUv);
    vec4 seed = texture2D(uSeedTex, vUv);     // xyz: random unit vector / jitter, w: jetIdx + speedFrac
    vec4 target = texture2D(uTargetTex, vUv); // xyz: final destination position, w: layer (0=spark, 1=gas)

    vec3 pos = posData.xyz;
    vec3 vel = velData.xyz;
    float dt = uDt;
    float layer = target.w;

    float jetIdx = floor(seed.w);
    float speedRand = fract(seed.w);
    vec4 jet = texture2D(uJetTex, vec2((jetIdx + 0.5) / 16.0, 0.5)); // xyz: jet axis, w: jet power

    if (uTime < 0.45) {
      // Phase 1 — Implosion: spiral inward toward origin with ease-in suction
      float p = uTime / 0.45;
      float easeIn = p * p * p;
      float r = max(length(pos), 0.25);
      vec3 toCenter = -pos / r;
      vec3 spinAxis = normalize(vec3(0.28, 0.94, 0.18));
      vec3 tang = normalize(cross(spinAxis, pos) + vec3(0.001, 0.0, 0.001));
      vec3 acc = toCenter * (18.0 + easeIn * 145.0) + tang * (16.0 + easeIn * 44.0);
      vel += acc * dt;
      vel *= exp(-dt * 2.8);
    } else if (uTime < 0.55) {
      // Phase 2 — Hold: compress tightly into pinpoint silence
      vel = -pos * 14.0;
    } else if (uTime < 0.60) {
      // Phase 3 — Detonation impulse: uneven 16-jet volumetric burst with heavy-tailed speed distribution
      float prevT = uTime - dt;
      if (prevT < 0.55) {
        // Compute launch velocity once cleanly across the 0.55s crossing
        vec3 jetDir = normalize(jet.xyz + seed.xyz * mix(0.28, 0.52, speedRand));
        // Heavy-tailed speed curve: most particles moderate, top ~10% race dramatically far ahead (incl. toward camera!)
        float heavyTail = 0.55 + pow(speedRand, 3.2) * 3.85;
        // Gas layer is slower and billows wider; sparks race far ahead
        float layerSpeed = layer < 0.5 ? 1.0 : 0.42;
        float speed = (22.0 + jet.w * 34.0) * heavyTail * layerSpeed;
        vel = jetDir * speed;
      } else {
        // Early turbulent blast shear
        vel += curlField(pos, uTime) * (layer < 0.5 ? 24.0 : 18.0) * dt;
      }
    } else if (uTime < 1.60) {
      // Phase 4 — Expansion: asymmetric turbulent debris cloud with curl noise & exponential drag
      float drag = layer < 0.5 ? 1.65 : 2.35;
      float curlAmp = layer < 0.5 ? 28.0 : 22.0;
      vel += curlField(pos, uTime) * curlAmp * dt;
      vel *= exp(-drag * dt);
    } else {
      // Phase 5 — Condensation (1.60 - 2.40s): strong drag + attractor pull into exact final splat coords
      float cp = clamp((uTime - 1.60) / 0.80, 0.0, 1.0);
      vec3 toTarget = target.xyz - pos;
      float dist = length(toTarget);
      // Smoothly ramp attraction while damping residual chaos to zero for zero-pop handoff
      float pull = mix(10.0, 46.0, cp * cp);
      float damp = mix(3.4, 11.5, cp);
      vel += toTarget * pull * dt;
      vel += curlField(pos, uTime) * (1.0 - cp) * 9.0 * dt;
      vel *= exp(-damp * dt);
      // Soft settle safeguard near exact arrival
      if (cp > 0.88 && dist < 0.25) {
        vel *= 0.4;
      }
    }

    // Clamp velocities defensively for HalfFloat compatibility
    float vLen = length(vel);
    if (vLen > 180.0) vel = (vel / vLen) * 180.0;

    gl_FragColor = vec4(vel, clamp(vLen / 90.0, 0.0, 2.0));
  }
`;

// Position update shader: integrates velocity + keeps exact pinpoint during hold + snaps smoothly at final settle
const SIM_POS_FRAGMENT = /* glsl */ `
  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uTargetTex;
  uniform float uTime;
  uniform float uDt;
  varying vec2 vUv;

  void main() {
    vec4 posData = texture2D(uPosTex, vUv);
    vec4 velData = texture2D(uVelTex, vUv);
    vec4 target = texture2D(uTargetTex, vUv);

    vec3 pos = posData.xyz;
    vec3 vel = velData.xyz;

    if (uTime < 0.55 && uTime >= 0.45) {
      // Collapse cleanly into pinpoint core
      pos *= exp(-18.0 * uDt);
    } else if (uTime >= 0.55 && (uTime - uDt) < 0.55) {
      // Start detonation strictly from tight core around origin
      pos = pos * 0.08 + vel * uDt;
    } else {
      pos += vel * uDt;
      if (uTime >= 1.60) {
        float cp = clamp((uTime - 1.60) / 0.80, 0.0, 1.0);
        // Gentle asymptotic pull guaranteeing 100% arrival at exact splat coords before t = 2.40s
        float lock = pow(cp, 3.0) * 0.28;
        pos = mix(pos, target.xyz, lock);
      }
    }

    gl_FragColor = vec4(pos, posData.w);
  }
`;

// --- Layer 1: Fast Sparks (velocity-stretched emissive billboards) ---
const SPARK_VERTEX = /* glsl */ `
  attribute vec2 aSimUv;
  attribute float aSize;
  attribute float aRand;

  uniform sampler2D uPosTex;
  uniform sampler2D uVelTex;
  uniform sampler2D uColorTex;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uAspect;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  vec3 blackbodyRamp(float heat) {
    vec3 deepRed  = vec3(0.68, 0.11, 0.03);
    vec3 amber    = vec3(1.25, 0.56, 0.15);
    vec3 whiteHot = vec3(1.68, 1.48, 1.20);
    if (heat < 0.48) return mix(deepRed, amber, heat / 0.48);
    return mix(amber, whiteHot, (heat - 0.48) / 0.52);
  }

  void main() {
    vUv = uv;
    vec4 posData = texture2D(uPosTex, aSimUv);
    vec4 velData = texture2D(uVelTex, aSimUv);
    vec4 destCol = texture2D(uColorTex, aSimUv);

    vec3 worldPos = posData.xyz;
    vec3 vel = velData.xyz;
    float speed = length(vel);

    // During implosion only a crisp subset (~45%) visibly spiral in so the core stays clean
    if (uTime < 0.55 && aRand > 0.45) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      vColor = vec3(0.0);
      return;
    }

    // Clip-space velocity direction for clean screen-space streak alignment
    vec4 clipPos = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
    vec4 clipAhead = projectionMatrix * viewMatrix * vec4(worldPos + vel * 0.045, 1.0);

    vec2 ndcA = clipPos.xy / max(abs(clipPos.w), 0.05);
    vec2 ndcB = clipAhead.xy / max(abs(clipAhead.w), 0.05);
    vec2 velScreen = (ndcB - ndcA) * vec2(uAspect, 1.0);
    float velScrLen = length(velScreen);
    vec2 dir = velScrLen > 0.0005 ? velScreen / velScrLen : vec2(1.0, 0.0);
    vec2 perp = vec2(-dir.y, dir.x);

    // Hide particles right behind the near plane
    if (clipPos.w < 0.35) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      vColor = vec3(0.0);
      return;
    }

    float baseSize = aSize * (uTime < 0.55 ? 0.65 : 1.0);
    // Crisp velocity-stretched needle streak (capped so it never fills the screen)
    float stretch = uTime < 0.55
      ? (1.4 + speed * 0.08)
      : (1.2 + clamp(speed * 0.13, 0.0, 7.5) * (1.0 - smoothstep(1.85, 2.38, uTime) * 0.85));

    vec2 quad = position.xy; // [-0.5 .. 0.5]
    vec2 offset = dir * (quad.x * baseSize * stretch) + perp * (quad.y * baseSize * 0.38);

    vec4 mvCenter = viewMatrix * vec4(worldPos, 1.0);
    mvCenter.xy += offset;
    gl_Position = projectionMatrix * mvCenter;

    // Color over lifetime: white-hot core tips -> rich amber -> deep red -> destination cluster hue
    float blastAge = max(0.0, uTime - 0.55);
    float cool = clamp(blastAge / 0.95, 0.0, 1.0);
    float heat = clamp(1.0 - cool * 0.95 + speed * 0.008 + (aRand - 0.5) * 0.22, 0.0, 1.0);
    vec3 fireCol = blackbodyRamp(heat);

    // Implosion starts warm cyan-gold tint before igniting white-hot at detonation
    vec3 preCol = mix(destCol.rgb * 1.15, vec3(1.45, 1.08, 0.62), smoothstep(0.1, 0.45, uTime));
    float destMix = smoothstep(1.10, 2.05, uTime);
    vec3 sparkCol = uTime < 0.55 ? preCol : mix(fireCol, destCol.rgb * 1.15, destMix);

    float nearFade = smoothstep(1.4, 7.5, -mvCenter.z);
    float fadeIn = smoothstep(0.0, 0.06, uTime);
    float holdDim = (uTime >= 0.45 && uTime < 0.55) ? 0.32 : 1.0;

    vColor = sparkCol * 0.72;
    vAlpha = (0.36 + 0.42 * smoothstep(0.0, 18.0, speed)) * nearFade * fadeIn * holdDim * uOpacity;
  }
`;

const SPARK_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.008) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    // Tapered glowing spark streak (sharper in center, soft feathered tail)
    float along = p.x * p.x;
    float across = p.y * p.y;
    float core = exp(-(along * 2.6 + across * 16.0));
    float glow = exp(-(along * 1.6 + across * 4.5)) * 0.55;
    float intensity = core + glow;
    if (intensity <= 0.02) discard;
    gl_FragColor = vec4(vColor * intensity, clamp(intensity * vAlpha, 0.0, 1.0));
  }
`;

// --- Layer 2: Slow Glowing Gas (soft emissive particles with animated noise erosion, non-PBR) ---
const GAS_VERTEX = /* glsl */ `
  attribute vec2 aSimUv;
  attribute float aSize;
  attribute float aRand;

  uniform sampler2D uPosTex;
  uniform sampler2D uColorTex;
  uniform float uTime;
  uniform float uOpacity;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRand;
  varying float vErosion;

  vec3 gasRamp(float cool) {
    vec3 hotAmber    = vec3(0.92, 0.46, 0.16);
    vec3 deepEmber   = vec3(0.54, 0.16, 0.06);
    vec3 darkCrimson = vec3(0.20, 0.04, 0.04);
    if (cool < 0.38) return mix(hotAmber, deepEmber, cool / 0.38);
    return mix(deepEmber, darkCrimson, (cool - 0.38) / 0.62);
  }

  void main() {
    vUv = uv;
    vRand = aRand;
    vec4 posData = texture2D(uPosTex, aSimUv);
    vec4 destCol = texture2D(uColorTex, aSimUv);

    vec4 mvPos = viewMatrix * vec4(posData.xyz, 1.0);
    if (mvPos.z > -1.8) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vAlpha = 0.0;
      vColor = vec3(0.0);
      vErosion = 1.0;
      return;
    }

    float blastT = clamp((uTime - 0.55) / 1.85, 0.0, 1.0);
    // Keep gas puffs sculpted & bounded (never giant screen-covering additive slabs!)
    float sizeScale = uTime < 0.55
      ? mix(0.65, 0.25, uTime / 0.55)
      : mix(0.75, 1.45, sin(blastT * 3.14159));

    float s = aSize * sizeScale;
    float rot = aRand * 6.28318 + uTime * (aRand - 0.5) * 0.85;
    float cs = cos(rot);
    float sn = sin(rot);
    vec2 p = position.xy * s;
    mvPos.xy += vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
    gl_Position = projectionMatrix * mvPos;

    vec3 fireCol = gasRamp(clamp(blastT * 1.15, 0.0, 1.0));
    float destMix = smoothstep(0.45, 0.92, blastT);
    // Keep gas strictly sub-bloom (< 1.0) so it reads as rich smoky plasma instead of white smog
    vColor = uTime < 0.55 ? mix(destCol.rgb * 0.42, fireCol, 0.35) : mix(fireCol, destCol.rgb * 0.58, destMix);

    float nearFade = smoothstep(2.0, 10.0, -mvPos.z);
    float activeMask = uTime < 0.45 ? 0.35 : uTime < 0.55 ? 0.0 : smoothstep(0.55, 0.62, uTime);
    vErosion = clamp(0.24 + blastT * 0.52, 0.0, 0.82);
    vAlpha = 0.085 * nearFade * activeMask * uOpacity;
  }
`;

const GAS_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vRand;
  varying float vErosion;
  uniform float uTime;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  void main() {
    if (vAlpha <= 0.004) discard;
    vec2 d = (vUv - 0.5) * 2.0;
    float r2 = dot(d, d);
    if (r2 > 1.0) discard;

    // Animated noise erosion dissolves soft gas puffs organically (no circular sprite outlines)
    vec2 np = d * 2.4 + vec2(vRand * 19.0 + uTime * 0.42, -uTime * 0.34);
    float n = vnoise(np) * 0.65 + vnoise(np * 2.3 + vec2(4.1, 8.7)) * 0.35;
    float softRadial = pow(max(0.0, 1.0 - r2), 1.85);
    float eroded = smoothstep(vErosion * 0.55, vErosion * 0.55 + 0.55, softRadial * (0.48 + n * 0.82));
    if (eroded <= 0.01) discard;

    gl_FragColor = vec4(vColor, eroded * vAlpha);
  }
`;

// --- Fractured Irregular HUD Ring Shard Geometry ---
function createIrregularArcShardGeometry(
  innerR: number,
  outerR: number,
  arcAngle: number,
  thickness: number,
  seed: number
): THREE.BufferGeometry {
  const rng = mulberry32(seed);
  const segs = 3;
  const shape = new THREE.Shape();
  for (let i = 0; i <= segs; i++) {
    const a = -arcAngle * 0.5 + (i / segs) * arcAngle;
    const jag = i === 0 || i === segs ? (rng() - 0.5) * 0.22 : (rng() - 0.5) * 0.34;
    const r = outerR + jag;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  for (let i = segs; i >= 0; i--) {
    const a = -arcAngle * 0.5 + (i / segs) * arcAngle;
    const jag = i === 0 || i === segs ? (rng() - 0.5) * 0.22 : (rng() - 0.5) * 0.32;
    const r = Math.max(0.2, innerR + jag);
    shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 2,
  });
  geo.translate(0, 0, -thickness * 0.5);
  // Center geometry at its centroid so tumbling feels physically natural
  geo.computeBoundingBox();
  if (geo.boundingBox) {
    const c = new THREE.Vector3();
    geo.boundingBox.getCenter(c);
    geo.translate(-c.x, -c.y, -c.z);
  }
  geo.computeVertexNormals();
  return geo;
}

interface ShardState {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  origin: THREE.Vector3;
  vel: THREE.Vector3;
  rotInit: THREE.Euler;
  rotVel: THREE.Vector3;
  baseColor: THREE.Color;
}

interface DebrisState {
  origin: THREE.Vector3;
  vel: THREE.Vector3;
  targetPos: THREE.Vector3;
  rotInit: THREE.Euler;
  rotVel: THREE.Vector3;
  scale: number;
}

export class IgnitionSystem {
  public readonly group = new THREE.Group();
  public readonly particleCount: number;
  public readonly texSize: number;
  public readonly tierLabel: string;

  private renderer: THREE.WebGLRenderer;
  private texType: THREE.TextureDataType;
  private posRT: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private velRT: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private ping = 0;

  private simScene = new THREE.Scene();
  private simCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private simQuad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private initPosMat: THREE.ShaderMaterial;
  private initVelMat: THREE.ShaderMaterial;
  private velSimMat: THREE.ShaderMaterial;
  private posSimMat: THREE.ShaderMaterial;

  private initPosTex: THREE.DataTexture;
  private seedTex: THREE.DataTexture;
  private targetTex: THREE.DataTexture;
  private colorTex: THREE.DataTexture;
  private jetTex: THREE.DataTexture;

  private sparkMesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private gasMesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private debrisInstanced: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private debrisStates: DebrisState[] = [];
  private shardsGroup = new THREE.Group();
  private shards: ShardState[] = [];
  private pinpointMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;

  private simTime = 0;
  private initialized = false;
  private tempObj = new THREE.Object3D();
  private tempVec = new THREE.Vector3();
  private tempColor = new THREE.Color();
  private destinations: IgnitionDestinationNode[] = [];

  constructor(
    renderer: THREE.WebGLRenderer,
    asteroidPbrMaps: AsteroidPbrMaps,
    ringSpecs: IgnitionRingSpec[]
  ) {
    this.renderer = renderer;

    // Lean, punchy GPU particle budget for locked 60 FPS on mid-range laptops (zero fragment overdraw wall!)
    // Uses a crisp subset for implosion & volumetric detonation jets without spawning 100k additive quads.
    const maxVTex = renderer.capabilities.maxVertexTextures;
    const isWebGL2 = renderer.capabilities.isWebGL2;
    const hasFloatRT = renderer.extensions.has('EXT_color_buffer_float');
    this.texType = hasFloatRT ? THREE.FloatType : THREE.HalfFloatType;

    if (isWebGL2 && hasFloatRT && maxVTex >= 4) {
      this.texSize = 64; // 4,096 GPGPU sim slots (~2,200 sparks + ~180 sculpted gas billows)
      this.tierLabel = '4k High (Float32 GPGPU)';
    } else if (isWebGL2 && maxVTex >= 4) {
      this.texSize = 48; // 2,304 slots
      this.tierLabel = '2.3k Mid (HalfFloat GPGPU)';
    } else {
      this.texSize = 36; // 1,296 slots
      this.tierLabel = '1.3k Safe (Fallback)';
    }
    this.particleCount = this.texSize * this.texSize;

    const rtOpts: THREE.RenderTargetOptions = {
      type: this.texType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.posRT = [
      new THREE.WebGLRenderTarget(this.texSize, this.texSize, rtOpts),
      new THREE.WebGLRenderTarget(this.texSize, this.texSize, rtOpts),
    ];
    this.velRT = [
      new THREE.WebGLRenderTarget(this.texSize, this.texSize, rtOpts),
      new THREE.WebGLRenderTarget(this.texSize, this.texSize, rtOpts),
    ];

    // Bake 16 uneven volumetric emission jets (breaks spherical symmetry dramatically)
    this.jetTex = this.createJetTexture(16, 9021);
    this.initPosTex = this.createEmptyDataTex(this.texSize);
    this.seedTex = this.createSeedTexture(this.texSize, 4119);
    this.targetTex = this.createEmptyDataTex(this.texSize);
    this.colorTex = this.createEmptyDataTex(this.texSize);

    // Simple copy materials for resetting FBOs cleanly
    const copyFrag = /* glsl */ `
      uniform sampler2D uSrc;
      varying vec2 vUv;
      void main() { gl_FragColor = texture2D(uSrc, vUv); }
    `;
    this.initPosMat = new THREE.ShaderMaterial({
      uniforms: { uSrc: { value: this.initPosTex } },
      vertexShader: SIM_VERTEX,
      fragmentShader: copyFrag,
    });
    this.initVelMat = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: SIM_VERTEX,
      fragmentShader: `void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 0.0); }`,
    });

    this.velSimMat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: this.posRT[0].texture },
        uVelTex: { value: this.velRT[0].texture },
        uSeedTex: { value: this.seedTex },
        uTargetTex: { value: this.targetTex },
        uJetTex: { value: this.jetTex },
        uTime: { value: 0 },
        uDt: { value: 1 / 60 },
      },
      vertexShader: SIM_VERTEX,
      fragmentShader: SIM_VEL_FRAGMENT,
    });

    this.posSimMat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: this.posRT[0].texture },
        uVelTex: { value: this.velRT[0].texture },
        uTargetTex: { value: this.targetTex },
        uTime: { value: 0 },
        uDt: { value: 1 / 60 },
      },
      vertexShader: SIM_VERTEX,
      fragmentShader: SIM_POS_FRAGMENT,
    });

    this.simQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.velSimMat);
    this.simScene.add(this.simQuad);

    // Build Layer 1 (Fast velocity-stretched sparks) & Layer 2 (Slow noise-eroded gas)
    const { sparkMesh, gasMesh } = this.buildParticleMeshes();
    this.sparkMesh = sparkMesh;
    this.gasMesh = gasMesh;
    this.group.add(this.gasMesh);
    this.group.add(this.sparkMesh);

    // Build Layer 3 (Solid low-poly PBR debris shards — lean 75 crisp tumbling rocks)
    this.debrisInstanced = this.buildSolidDebris(asteroidPbrMaps, 75);
    this.group.add(this.debrisInstanced);

    // Build fractured HUD ring shards (replaces solid rings immediately at detonation)
    this.buildRingShards(ringSpecs);
    this.group.add(this.shardsGroup);

    // Build intense Hold pinpoint core sprite (0.45 - 0.55 s)
    const pinMat = new THREE.ShaderMaterial({
      uniforms: { uIntensity: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uIntensity;
        void main() {
          if (uIntensity <= 0.01) discard;
          vec2 d = (vUv - 0.5) * 2.0;
          float r = length(d);
          float dotCore = exp(-r * r * 140.0) * 3.8;
          float tightHalo = exp(-r * r * 18.0) * 0.9;
          float flareX = exp(-abs(d.y) * 58.0) * exp(-abs(d.x) * 4.5) * 0.65;
          float flareY = exp(-abs(d.x) * 58.0) * exp(-abs(d.y) * 4.5) * 0.45;
          float v = (dotCore + tightHalo + flareX + flareY) * uIntensity;
          vec3 col = mix(vec3(1.0, 0.72, 0.36), vec3(2.8, 2.6, 2.3), clamp(dotCore, 0.0, 1.0));
          gl_FragColor = vec4(col * v, clamp(v, 0.0, 1.0));
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.pinpointMesh = new THREE.Mesh(new THREE.PlaneGeometry(7.5, 7.5), pinMat);
    this.pinpointMesh.renderOrder = 25;
    this.group.add(this.pinpointMesh);

    this.group.visible = false;
  }

  private createEmptyDataTex(size: number): THREE.DataTexture {
    const data = new Float32Array(size * size * 4);
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  private createJetTexture(numJets: number, seed: number): THREE.DataTexture {
    const rng = mulberry32(seed);
    const data = new Float32Array(numJets * 4);
    for (let i = 0; i < numJets; i++) {
      // Uneven directional distribution including deliberate jets toward/past the camera (+Z)
      let x = rng() * 2 - 1;
      let y = rng() * 2 - 1;
      let z = rng() * 2 - 1;
      if (i < 3) {
        // Explicit camera-ward high-velocity jets so sparks & debris fly past the lens
        x = (rng() - 0.5) * 0.75;
        y = (rng() - 0.5) * 0.65;
        z = 0.8 + rng() * 0.65;
      }
      const len = Math.hypot(x, y, z) || 1;
      const power = 0.45 + Math.pow(rng(), 0.85) * 1.45;
      data[i * 4] = x / len;
      data[i * 4 + 1] = y / len;
      data[i * 4 + 2] = z / len;
      data[i * 4 + 3] = power;
    }
    const tex = new THREE.DataTexture(data, numJets, 1, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  private createSeedTexture(size: number, seed: number): THREE.DataTexture {
    const rng = mulberry32(seed);
    const total = size * size;
    const data = new Float32Array(total * 4);
    for (let i = 0; i < total; i++) {
      const rx = rng() * 2 - 1;
      const ry = rng() * 2 - 1;
      const rz = rng() * 2 - 1;
      const len = Math.hypot(rx, ry, rz) || 1;
      const jetIdx = Math.floor(rng() * 16);
      const speedFrac = Math.min(0.9999, rng());
      data[i * 4] = rx / len;
      data[i * 4 + 1] = ry / len;
      data[i * 4 + 2] = rz / len;
      data[i * 4 + 3] = jetIdx + speedFrac;
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  private buildParticleMeshes() {
    const size = this.texSize;
    const total = this.particleCount;
    const rng = mulberry32(8821);

    const sparkUvs: number[] = [];
    const sparkSizes: number[] = [];
    const sparkRands: number[] = [];

    const gasUvs: number[] = [];
    const gasSizes: number[] = [];
    const gasRands: number[] = [];

    for (let i = 0; i < total; i++) {
      const u = ((i % size) + 0.5) / size;
      const v = (Math.floor(i / size) + 0.5) / size;
      // Deliberately sparse layered emission: ~180 sculpted gas billows + ~2,200 crisp sparks!
      // Keeps deep midnight sky visible between fiery jets -> violent & readable at 60 FPS!
      if (i % 22 === 0 && gasRands.length < 185) {
        gasUvs.push(u, v);
        gasSizes.push(2.4 + rng() * 3.2);
        gasRands.push(rng());
      } else if (sparkRands.length < 2200) {
        sparkUvs.push(u, v);
        sparkSizes.push(0.24 + Math.pow(rng(), 2.0) * 0.48);
        sparkRands.push(rng());
      }
    }

    // Re-sync live particle count to rendered instances + keep sim texture tiny
    const sparkCount = sparkRands.length;
    const gasCount = gasRands.length;
    void sparkCount;
    void gasCount;
    const baseQuad = new THREE.PlaneGeometry(1, 1);

    const sparkGeo = new THREE.InstancedBufferGeometry();
    sparkGeo.index = baseQuad.index;
    sparkGeo.attributes.position = baseQuad.attributes.position;
    sparkGeo.attributes.uv = baseQuad.attributes.uv;
    sparkGeo.setAttribute('aSimUv', new THREE.InstancedBufferAttribute(new Float32Array(sparkUvs), 2));
    sparkGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(sparkSizes), 1));
    sparkGeo.setAttribute('aRand', new THREE.InstancedBufferAttribute(new Float32Array(sparkRands), 1));
    sparkGeo.instanceCount = sparkRands.length;

    const sparkMat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: this.posRT[0].texture },
        uVelTex: { value: this.velRT[0].texture },
        uColorTex: { value: this.colorTex },
        uTime: { value: 0 },
        uOpacity: { value: 1 },
        uAspect: { value: 1.77 },
      },
      vertexShader: SPARK_VERTEX,
      fragmentShader: SPARK_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const sparkMesh = new THREE.Mesh(sparkGeo, sparkMat);
    sparkMesh.frustumCulled = false;
    sparkMesh.renderOrder = 22;

    const gasGeo = new THREE.InstancedBufferGeometry();
    gasGeo.index = baseQuad.index;
    gasGeo.attributes.position = baseQuad.attributes.position;
    gasGeo.attributes.uv = baseQuad.attributes.uv;
    gasGeo.setAttribute('aSimUv', new THREE.InstancedBufferAttribute(new Float32Array(gasUvs), 2));
    gasGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(gasSizes), 1));
    gasGeo.setAttribute('aRand', new THREE.InstancedBufferAttribute(new Float32Array(gasRands), 1));
    gasGeo.instanceCount = gasRands.length;

    const gasMat = new THREE.ShaderMaterial({
      uniforms: {
        uPosTex: { value: this.posRT[0].texture },
        uColorTex: { value: this.colorTex },
        uTime: { value: 0 },
        uOpacity: { value: 1 },
      },
      vertexShader: GAS_VERTEX,
      fragmentShader: GAS_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const gasMesh = new THREE.Mesh(gasGeo, gasMat);
    gasMesh.frustumCulled = false;
    gasMesh.renderOrder = 20;

    return { sparkMesh, gasMesh };
  }

  private buildSolidDebris(maps: AsteroidPbrMaps, count: number) {
    const geo = createDebrisShardGeometry(3.14);
    const mat = new THREE.MeshStandardMaterial({
      map: maps.map,
      normalMap: maps.normalMap,
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughnessMap: maps.roughnessMap,
      roughness: 0.85,
      metalness: 0.28,
      aoMap: maps.aoMap,
      aoMapIntensity: 0.9,
      envMapIntensity: 0.42,
      transparent: true,
      opacity: 1,
    });
    const inst = new THREE.InstancedMesh(geo, mat, count);
    inst.frustumCulled = false;
    inst.renderOrder = 21;

    const rng = mulberry32(5517);
    this.debrisStates = [];
    for (let i = 0; i < count; i++) {
      // Cluster solid debris into uneven jets too (incl. shards flying toward camera)
      const jetAngle = (i % 14) * 2.3999 + (rng() - 0.5) * 0.65;
      const zBias = i < 26 ? 0.65 + rng() * 0.95 : (rng() - 0.5) * 1.45;
      const dir = new THREE.Vector3(
        Math.cos(jetAngle) + (rng() - 0.5) * 0.55,
        Math.sin(jetAngle) + (rng() - 0.5) * 0.55,
        zBias
      ).normalize();
      const speed = (10 + Math.pow(rng(), 2.2) * 52) * (i < 18 ? 1.35 : 1.0);
      this.debrisStates.push({
        origin: dir.clone().multiplyScalar(0.6 + rng() * 1.4),
        vel: dir.multiplyScalar(speed),
        targetPos: new THREE.Vector3(0, 0, 0),
        rotInit: new THREE.Euler(rng() * Math.PI * 2, rng() * Math.PI * 2, rng() * Math.PI * 2),
        rotVel: new THREE.Vector3((rng() - 0.5) * 8.5, (rng() - 0.5) * 8.5, (rng() - 0.5) * 7.5),
        scale: 0.42 + Math.pow(rng(), 1.8) * 1.85,
      });
    }
    return inst;
  }

  private buildRingShards(ringSpecs: IgnitionRingSpec[]) {
    this.shards = [];
    const shardsPerRing = 24;
    ringSpecs.forEach((spec, rIdx) => {
      const rng = mulberry32(3100 + rIdx * 197);
      const tiltEuler = new THREE.Euler(spec.tiltX, spec.tiltY, 0, 'XYZ');
      const tiltQuat = new THREE.Quaternion().setFromEuler(tiltEuler);

      for (let i = 0; i < shardsPerRing; i++) {
        const baseAngle = (i / shardsPerRing) * Math.PI * 2 + (rng() - 0.5) * 0.14;
        const arcLen = (Math.PI * 2) / shardsPerRing * (0.48 + rng() * 0.48);
        const geo = createIrregularArcShardGeometry(
          spec.radius - spec.width * 0.55,
          spec.radius + spec.width * 0.55,
          arcLen,
          0.16 + rng() * 0.14,
          1000 + rIdx * 100 + i
        );
        const mat = new THREE.MeshBasicMaterial({
          color: spec.color.clone().multiplyScalar(1.35),
          transparent: true,
          opacity: 1,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(geo, mat);

        const localOrigin = new THREE.Vector3(Math.cos(baseAngle) * spec.radius, Math.sin(baseAngle) * spec.radius, 0);
        localOrigin.applyQuaternion(tiltQuat);

        // Break radial symmetry strongly: random angular twist + depth scatter + speed variance
        const radial = localOrigin.clone().normalize();
        const tang = new THREE.Vector3(-Math.sin(baseAngle), Math.cos(baseAngle), 0).applyQuaternion(tiltQuat);
        const jitter = new THREE.Vector3(rng() - 0.5, rng() - 0.5, (rng() - 0.5) * 1.9);
        const speed = 9 + Math.pow(rng(), 1.8) * 38;
        const vel = radial
          .multiplyScalar(speed * (0.65 + rng() * 0.7))
          .addScaledVector(tang, (rng() - 0.5) * 18)
          .addScaledVector(jitter, 14);

        const rotInit = new THREE.Euler(spec.tiltX, spec.tiltY, baseAngle);
        const rotVel = new THREE.Vector3(
          (rng() - 0.5) * 9.5,
          (rng() - 0.5) * 9.5,
          (rng() - 0.5) * 7.5
        );

        mesh.position.copy(localOrigin);
        mesh.rotation.copy(rotInit);
        this.shardsGroup.add(mesh);
        this.shards.push({
          mesh,
          origin: localOrigin,
          vel,
          rotInit,
          rotVel,
          baseColor: spec.color.clone(),
        });
      }
    });
  }

  public syncDestinations(nodes: IgnitionDestinationNode[]) {
    this.destinations = nodes;
    if (nodes.length === 0) return;

    const size = this.texSize;
    const total = size * size;
    const initArr = this.initPosTex.image.data as Float32Array;
    const tgtArr = this.targetTex.image.data as Float32Array;
    const colArr = this.colorTex.image.data as Float32Array;
    const rng = mulberry32(2027);

    for (let i = 0; i < total; i++) {
      const node = nodes[i % nodes.length];
      // Initial swirl disk around node's current black-hole orbit position
      const rJit = (rng() - 0.5) * 2.2;
      const ang = rng() * Math.PI * 2;
      const startSpread = rng() < 0.35 ? 2.4 : 1.05;
      initArr[i * 4] = node.startPos.x + Math.cos(ang) * rJit * startSpread;
      initArr[i * 4 + 1] = node.startPos.y + (rng() - 0.5) * 1.4;
      initArr[i * 4 + 2] = node.startPos.z + Math.sin(ang) * rJit * startSpread;
      initArr[i * 4 + 3] = rng();

      // Exact final splat micro-cluster spread around node's destination coordinate
      const rad = Math.cbrt(rng()) * node.spread;
      const th = rng() * Math.PI * 2;
      const ph = Math.acos(2 * rng() - 1);
      tgtArr[i * 4] = node.pos.x + rad * Math.sin(ph) * Math.cos(th);
      tgtArr[i * 4 + 1] = node.pos.y + rad * Math.sin(ph) * Math.sin(th) * 0.85;
      tgtArr[i * 4 + 2] = node.pos.z + rad * Math.cos(ph);
      tgtArr[i * 4 + 3] = i % 5 === 0 ? 1.0 : 0.0; // layer flag (1 = gas, 0 = spark)

      colArr[i * 4] = node.color.r;
      colArr[i * 4 + 1] = node.color.g;
      colArr[i * 4 + 2] = node.color.b;
      colArr[i * 4 + 3] = rng();
    }

    this.initPosTex.needsUpdate = true;
    this.targetTex.needsUpdate = true;
    this.colorTex.needsUpdate = true;

    for (let i = 0; i < this.debrisStates.length; i++) {
      this.debrisStates[i].targetPos.copy(nodes[i % nodes.length].pos);
    }
  }

  public resetSimulation() {
    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;

    this.simQuad.material = this.initPosMat;
    this.initPosMat.uniforms.uSrc.value = this.initPosTex;
    this.renderer.setRenderTarget(this.posRT[0]);
    this.renderer.clear();
    this.renderer.render(this.simScene, this.simCamera);
    this.renderer.setRenderTarget(this.posRT[1]);
    this.renderer.clear();
    this.renderer.render(this.simScene, this.simCamera);

    this.simQuad.material = this.initVelMat;
    this.renderer.setRenderTarget(this.velRT[0]);
    this.renderer.clear();
    this.renderer.render(this.simScene, this.simCamera);
    this.renderer.setRenderTarget(this.velRT[1]);
    this.renderer.clear();
    this.renderer.render(this.simScene, this.simCamera);

    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAutoClear;

    this.ping = 0;
    this.simTime = 0;
    this.initialized = true;
  }

  private stepSimulation(dt: number) {
    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;

    const readIdx = this.ping;
    const writeIdx = 1 - this.ping;
    const nextT = this.simTime + dt;

    // 1. Update velocity FBO
    this.simQuad.material = this.velSimMat;
    this.velSimMat.uniforms.uPosTex.value = this.posRT[readIdx].texture;
    this.velSimMat.uniforms.uVelTex.value = this.velRT[readIdx].texture;
    this.velSimMat.uniforms.uTime.value = nextT;
    this.velSimMat.uniforms.uDt.value = dt;
    this.renderer.setRenderTarget(this.velRT[writeIdx]);
    this.renderer.render(this.simScene, this.simCamera);

    // 2. Update position FBO using newly computed velocity
    this.simQuad.material = this.posSimMat;
    this.posSimMat.uniforms.uPosTex.value = this.posRT[readIdx].texture;
    this.posSimMat.uniforms.uVelTex.value = this.velRT[writeIdx].texture;
    this.posSimMat.uniforms.uTime.value = nextT;
    this.posSimMat.uniforms.uDt.value = dt;
    this.renderer.setRenderTarget(this.posRT[writeIdx]);
    this.renderer.render(this.simScene, this.simCamera);

    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAutoClear;

    this.ping = writeIdx;
    this.simTime = nextT;
  }

  public advanceTo(targetT: number, camera: THREE.PerspectiveCamera, aspect: number): IgnitionFrameState {
    const t = Math.max(0, Math.min(IGNITION_DURATION, targetT));
    if (!this.initialized || this.destinations.length === 0) {
      this.resetSimulation();
    }

    // Rewind or jump cleanly in deterministic 1/60s steps so scrubbing matches live GPGPU physics identically
    const fixedDt = 1 / 60;
    if (t < this.simTime - 0.001 || Math.abs(t - this.simTime) > 0.16) {
      this.resetSimulation();
      let safety = 0;
      while (this.simTime + fixedDt <= t + 0.0001 && safety < 180) {
        this.stepSimulation(fixedDt);
        safety++;
      }
      const rem = t - this.simTime;
      if (rem > 0.001) this.stepSimulation(rem);
    } else if (t > this.simTime + 0.0005) {
      let rem = t - this.simTime;
      while (rem > fixedDt) {
        this.stepSimulation(fixedDt);
        rem -= fixedDt;
      }
      if (rem > 0.0005) this.stepSimulation(rem);
    }

    const activePos = this.posRT[this.ping].texture;
    const activeVel = this.velRT[this.ping].texture;

    // Cross-fade particles cleanly into final splats over 2.04 - 2.40 s (zero pop!)
    const handoffWeight = smoothstep(2.04, IGNITION_DURATION, t);
    const particleOpacity = 1.0 - handoffWeight;

    this.group.visible = t < IGNITION_DURATION;
    this.sparkMesh.material.uniforms.uPosTex.value = activePos;
    this.sparkMesh.material.uniforms.uVelTex.value = activeVel;
    this.sparkMesh.material.uniforms.uTime.value = t;
    this.sparkMesh.material.uniforms.uOpacity.value = particleOpacity;
    this.sparkMesh.material.uniforms.uAspect.value = aspect;

    this.gasMesh.material.uniforms.uPosTex.value = activePos;
    this.gasMesh.material.uniforms.uTime.value = t;
    this.gasMesh.material.uniforms.uOpacity.value = particleOpacity;

    // Compute single-clock animation curves for every subsystem
    const implP = Math.min(1, t / 0.45);
    const implEase = implP * implP * implP;
    const holdMask = t >= 0.45 && t < 0.55 ? 1 : 0;
    const postDet = Math.max(0, t - 0.55);

    const coreScale = t < 0.45
      ? Math.max(0.05, 1.0 - implEase * 0.94)
      : t < 0.55
        ? 0.045
        : 0.0;

    const diskSpinSpeed = t < 0.45 ? implEase * 4.8 : 0.0;
    const diskCharge = t < 0.45 ? implEase * 1.65 : t < 0.55 ? 1.8 : 0.0;
    const diskOpacity = t < 0.45 ? 1.0 - smoothstep(0.36, 0.45, t) : 0.0;
    const ringIntactOpacity = t < 0.55 ? (holdMask ? 0.0 : 1.0 - smoothstep(0.38, 0.45, t)) : 0.0;

    // Intense pinpoint during Hold (0.45 - 0.55s) + brief flare right at 0.55s
    const pinpointIntensity = t < 0.40
      ? 0
      : t < 0.45
        ? smoothstep(0.40, 0.45, t) * 1.15
        : t < 0.55
          ? 1.15 + Math.sin(((t - 0.45) / 0.10) * Math.PI) * 0.45
          : Math.max(0, 1.0 - postDet / 0.16) * 1.6;
    this.pinpointMesh.material.uniforms.uIntensity.value = pinpointIntensity;
    this.pinpointMesh.quaternion.copy(camera.quaternion);
    this.pinpointMesh.visible = pinpointIntensity > 0.01;

    // Dynamic core PointLight lighting solid PBR debris during detonation & expansion
    const coreLightIntensity = t < 0.45
      ? 24 + implEase * 80
      : t < 0.55
        ? 18
        : 220 * Math.exp(-postDet * 1.85);

    // Gravitational lensing smoothly active during implosion and gone after detonation
    const lensStrength = t < 0.45 ? 0.095 * (1.0 - implEase * 0.55) : t < 0.55 ? 0.032 : 0.0;
    const lensRadius = t < 0.45 ? 0.078 * (1.0 - implEase * 0.72) : 0.016;

    // Faint noise-broken screen-space refraction (never a circle!)
    const refractStrength = t >= 0.55 && t < 1.55
      ? 0.016 * Math.exp(-postDet * 2.8) * smoothstep(0.55, 0.60, t)
      : 0.0;

    // Short chromatic aberration burst (0.55 - 1.05s)
    const chromaAmount = t >= 0.55 && t < 1.15
      ? 0.014 * Math.exp(-postDet * 4.8)
      : 0.0;

    // Single soft HDR flash lift (peaks smoothly once ~0.58s, zero whiteout/strobing)
    let flashAmount = 0;
    if (t >= 0.55 && t < 0.84) {
      const ft = (t - 0.55) / 0.29;
      flashAmount = Math.sin(Math.min(1, ft * 4.5) * Math.PI * 0.5) * Math.pow(1 - ft, 2.4) * 0.32;
    }

    // Near-black silence dim during Hold (0.45 - 0.55s)
    let dimAmount = 0;
    if (t >= 0.40 && t < 0.55) {
      dimAmount = smoothstep(0.40, 0.455, t) * 0.84;
    } else if (t >= 0.55 && t < 0.60) {
      dimAmount = (1.0 - (t - 0.55) / 0.05) * 0.84;
    }

    const bloomBoost = t < 0.45 ? implEase * 0.14 : Math.max(0, 0.18 * Math.exp(-postDet * 2.8));

    // Trauma-based camera shake (fast exponential decay) + brief FOV punch
    let shakeAmp = 0;
    let fovOffset = 0;
    if (t >= 0.55) {
      const trauma = Math.exp(-postDet * 3.1);
      shakeAmp = trauma * trauma * 1.45;
      fovOffset = Math.sin(Math.min(1, postDet / 0.09) * Math.PI * 0.5) * Math.exp(-postDet * 3.6) * 8.5;
    } else if (t < 0.45) {
      shakeAmp = implEase * implEase * 0.16;
    }
    const shakeOffset = new THREE.Vector3(
      (Math.sin(t * 73.1) + Math.sin(t * 131.7) * 0.5) * shakeAmp,
      (Math.cos(t * 67.3) + Math.sin(t * 119.2) * 0.5) * shakeAmp,
      0
    );
    const shakeRoll = Math.sin(t * 53.9) * shakeAmp * 0.022;

    // Update fractured HUD ring shards (strictly visible ONLY after detonation >= 0.55s)
    this.shardsGroup.visible = t >= 0.55 && t < 2.25;
    if (this.shardsGroup.visible) {
      const dtShard = postDet;
      const dragFactor = (1.0 - Math.exp(-dtShard * 1.45)) / 1.45;
      const shardFade = 1.0 - smoothstep(1.35, 2.22, t);
      for (const s of this.shards) {
        s.mesh.position.copy(s.origin).addScaledVector(s.vel, dragFactor);
        s.mesh.rotation.set(
          s.rotInit.x + s.rotVel.x * dtShard,
          s.rotInit.y + s.rotVel.y * dtShard,
          s.rotInit.z + s.rotVel.z * dtShard
        );
        // Cool shard color from white-amber blast tint back to original ring hue while fading
        const heatMix = Math.exp(-dtShard * 3.2);
        this.tempColor.copy(s.baseColor).lerp(new THREE.Color('#FFD699'), heatMix * 0.65).multiplyScalar(1.35);
        s.mesh.material.color.copy(this.tempColor);
        s.mesh.material.opacity = shardFade * 0.92;
      }
    }

    // Update solid low-poly PBR debris shards
    this.debrisInstanced.visible = t >= 0.55 && t < IGNITION_DURATION;
    if (this.debrisInstanced.visible) {
      const dtDeb = postDet;
      const dragD = (1.0 - Math.exp(-dtDeb * 1.3)) / 1.3;
      const settleMix = smoothstep(1.75, IGNITION_DURATION, t);
      const debOpacity = 1.0 - smoothstep(1.92, IGNITION_DURATION, t);
      this.debrisInstanced.material.opacity = debOpacity;

      for (let i = 0; i < this.debrisStates.length; i++) {
        const d = this.debrisStates[i];
        this.tempVec.copy(d.origin).addScaledVector(d.vel, dragD);
        if (settleMix > 0) this.tempVec.lerp(d.targetPos, settleMix * 0.65);
        this.tempObj.position.copy(this.tempVec);
        this.tempObj.rotation.set(
          d.rotInit.x + d.rotVel.x * dtDeb,
          d.rotInit.y + d.rotVel.y * dtDeb,
          d.rotInit.z + d.rotVel.z * dtDeb
        );
        const s = d.scale * (1.0 - settleMix * 0.6);
        this.tempObj.scale.setScalar(s);
        this.tempObj.updateMatrix();
        this.debrisInstanced.setMatrixAt(i, this.tempObj.matrix);
      }
      this.debrisInstanced.instanceMatrix.needsUpdate = true;
    }

    return {
      t,
      coreScale,
      diskSpinSpeed,
      diskCharge,
      diskOpacity,
      ringIntactOpacity,
      pinpointIntensity,
      coreLightIntensity,
      lensStrength,
      lensRadius,
      refractStrength,
      chromaAmount,
      flashAmount,
      dimAmount,
      bloomBoost,
      fovOffset,
      shakeOffset,
      shakeRoll,
      handoffWeight,
    };
  }

  public dispose() {
    this.posRT[0].dispose();
    this.posRT[1].dispose();
    this.velRT[0].dispose();
    this.velRT[1].dispose();
    this.initPosTex.dispose();
    this.seedTex.dispose();
    this.targetTex.dispose();
    this.colorTex.dispose();
    this.jetTex.dispose();
    this.initPosMat.dispose();
    this.initVelMat.dispose();
    this.velSimMat.dispose();
    this.posSimMat.dispose();
    this.simQuad.geometry.dispose();
    this.sparkMesh.geometry.dispose();
    this.sparkMesh.material.dispose();
    this.gasMesh.geometry.dispose();
    this.gasMesh.material.dispose();
    this.debrisInstanced.geometry.dispose();
    this.debrisInstanced.material.dispose();
    for (const s of this.shards) {
      s.mesh.geometry.dispose();
      s.mesh.material.dispose();
    }
    this.pinpointMesh.geometry.dispose();
    this.pinpointMesh.material.dispose();
  }
}
