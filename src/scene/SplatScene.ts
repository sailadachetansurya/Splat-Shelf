import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { Book, BookStatus, BulkStack, HoverTarget, LayoutMode, SelectedEntity } from '../types';
import { extractPaletteFromImage, hexToHsl } from '../lib/color';
import { renderProceduralBookCover, renderProceduralStackCover } from '../lib/covers';
import { STARDUST_COLS, STARDUST_COUNT, STARDUST_ROWS, sampleCoverToStardust } from '../lib/stardust';
import type { StardustSample } from '../lib/stardust';
import {
  GRAIN_VIGNETTE_SHADER,
  createAsteroidPbrMaps,
  createDisplacedAsteroidGeometry,
  createPaperPbrMaps,
  createSpaceEnvironmentMap,
} from './cosmicTextures';
import type { AsteroidPbrMaps, PaperPbrMaps } from './cosmicTextures';
import {
  ACCRETION_DISK_FRAGMENT,
  ACCRETION_DISK_VERTEX,
  HUD_RING_FRAGMENT,
  HUD_RING_VERTEX,
  PHOTON_RING_FRAGMENT,
  PHOTON_RING_VERTEX,
} from './ignition/blackHoleShaders';
import { IGNITION_POST_SHADER } from './ignition/IgnitionPostPass';
import { IGNITION_DURATION, IgnitionSystem, getIgnitionPhase } from './ignition/IgnitionSystem';
import type { IgnitionRingSpec } from './ignition/IgnitionSystem';
import {
  AmbientAudioEngine,
  EdgePulseSystem,
  createForegroundDustMotes,
  stepBubblePhysics,
} from './ambientLife';

function statusToCode(status: BookStatus | undefined): number {
  switch (status) {
    case 'reading':
      return 1;
    case 'unread':
      return 2;
    case 'planned':
      return 3;
    case 'mystery':
      return 4;
    default:
      return 0; // read
  }
}

interface SceneNode {
  key: string;
  kind: 'book' | 'stack';
  id: string;
  title: string;
  subtitle: string;
  badge?: string;
  book?: Book;
  stack?: BulkStack;
  status: BookStatus | 'stack';
  palette: string[];
  isUnread: boolean;
  isPlanned: boolean;
  isMystery: boolean;
  pos: THREE.Vector3;
  startPos: THREE.Vector3;
  targetPos: THREE.Vector3;
  vel: THREE.Vector3;
  chimePlayed: boolean;
  layouts: Record<LayoutMode, THREE.Vector3>;
  splatStart: number;
  splatCount: number;
  stardustSlot: number;
  stardustSample: StardustSample | null;
  coverMesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  coverShadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  coverBorder: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  coverGroup: THREE.Group;
  coverAlpha: number;
  morphProgress: number;
  bringProgress: number;
  hoverProgress: number;
  dissolveTimer: number;
  spreadOffset: THREE.Vector3;
  targetSpread: THREE.Vector3;
  coverLoadedKey: string;
  targetOpacity: number;
  currentDim: number;
  seedHash: number;
}

interface SplatMeta {
  nodeIndex: number;
  localOffset: THREE.Vector3;
  orbitSpeed: number;
  orbitRadius: number;
  baseSize: number;
  aspect: number;
  angle: number;
  color: THREE.Color;
  isStack: boolean;
  isHalo: boolean;
}

export interface SplatSceneCallbacks {
  onHover: (target: HoverTarget | null) => void;
  onFocusChange: (focus: { kind: 'book' | 'stack'; id: string; nearbyCount: number } | null) => void;
  onSelect: (entity: SelectedEntity) => void;
  onPaletteExtracted: (bookId: string, palette: string[]) => void;
  onLayoutChange?: (mode: LayoutMode) => void;
  onIntroStart?: () => void;
  onIntroComplete?: () => void;
  onIgnitionTick?: (t: number, phase: string) => void;
}

const SPLAT_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aOffset;
  attribute vec3 aColor;
  attribute float aSize;
  attribute float aAspect;
  attribute float aAngle;
  attribute float aAlpha;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vAspect;
  varying float vAngle;

  void main() {
    vUv = uv;
    vColor = aColor;
    vAlpha = aAlpha;
    vAspect = aAspect;
    vAngle = aAngle;

    vec4 mvCenter = modelViewMatrix * vec4(aOffset, 1.0);
    // Anisotropic rotated camera-facing billboard quad
    vec2 centered = (position.xy) * vec2(aAspect, 1.0) * aSize;
    float cs = cos(aAngle);
    float sn = sin(aAngle);
    vec2 rotated = vec2(
      centered.x * cs - centered.y * sn,
      centered.x * sn + centered.y * cs
    );
    mvCenter.xy += rotated;
    gl_Position = projectionMatrix * mvCenter;
  }
`;

const SPLAT_FRAGMENT_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.004) discard;
    vec2 d = (vUv - 0.5) * 2.0;
    float r2 = dot(d, d);
    if (r2 > 1.0) discard;
    // Balanced Milky-Way Gaussian falloff: vivid hues without clipping clusters to white
    float outer = exp(-r2 * 3.0);
    float inner = exp(-r2 * 10.5) * 0.56;
    float intensity = clamp(outer * 0.80 + inner, 0.0, 1.25);
    vec3 hdrColor = vColor * (1.06 + inner * 0.56);
    gl_FragColor = vec4(hdrColor, intensity * vAlpha);
  }
`;

const DOT_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aSize;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * (240.0 / max(-mvPos.z, 1.0));
    gl_Position = projectionMatrix * mvPos;
  }
`;

const DOT_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 d = (gl_PointCoord - 0.5) * 2.0;
    float r2 = dot(d, d);
    if (r2 > 1.0) discard;
    float core = exp(-r2 * 9.0);
    float halo = exp(-r2 * 2.8) * 0.5;
    // Push star cores cleanly into HDR range for crisp selective pinpoint bloom
    gl_FragColor = vec4(vColor * (1.55 + core * 1.4), (core + halo) * vAlpha);
  }
`;

const NEBULA_DOME_VERTEX = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// SDF animated status-based border shader (solid brass, emerald comet, dashed slate, dashed violet, pulsing amber)
const BORDER_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const BORDER_FRAGMENT_SHADER = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uActive;
  uniform float uStatus; // 0=read, 1=reading, 2=unread, 3=planned, 4=mystery

  float sdBox(vec2 p, vec2 b) {
    vec2 d = abs(p) - b;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  }

  void main() {
    if (uOpacity <= 0.01) discard;
    // Plane is 3.56 x 5.16 surrounding exact 3.20 x 4.80 cover -> crisp visible border frame right outside cover edge
    vec2 p = (vUv - 0.5) * vec2(3.56, 5.16);
    float outerSd = sdBox(p, vec2(1.72, 2.52));
    float innerSd = sdBox(p, vec2(1.59, 2.39));
    float frameMask = (1.0 - smoothstep(-0.008, 0.02, outerSd)) * smoothstep(-0.016, 0.008, innerSd);
    if (frameMask <= 0.01) discard;

    // Continuous perimeter coordinate for clean traveling pulses & even dashes
    float perim = (atan(p.y / 2.48, p.x / 1.68) + 3.14159265) / 6.2831853;

    vec3 col = vec3(0.878, 0.682, 0.376); // default antique brass (read)
    float alpha = frameMask;

    if (uStatus < 0.5) {
      // READ: unmistakable antique-brass frame with a rare, slow sweeping specular glint
      float sheen = 0.86 + 0.14 * sin((perim - uTime * 0.10) * 6.2831853);
      float glint = pow(max(0.0, sin((perim - uTime * 0.065) * 6.2831853)), 22.0) * 0.42;
      col = mix(vec3(0.70, 0.54, 0.34), vec3(0.96, 0.78, 0.44) * sheen, max(uActive, 0.45)) + vec3(1.0, 0.88, 0.62) * glint * max(uActive, 0.35);
      alpha *= mix(0.82, 1.0, max(uActive, glint));
    } else if (uStatus < 1.5) {
      // READING: vivid emerald-jade frame with traveling comet pulse
      float comet = pow(0.5 + 0.5 * sin((perim - uTime * 0.24) * 6.2831853), 10.0);
      col = mix(vec3(0.22, 0.78, 0.58), vec3(0.82, 1.48, 1.18), comet);
      alpha *= mix(0.86, 1.0, max(uActive, comet));
    } else if (uStatus < 2.5) {
      // UNREAD: crisp dashed slate blueprint frame
      float dash = smoothstep(0.36, 0.52, fract(perim * 28.0));
      col = vec3(0.58, 0.68, 0.84);
      alpha *= dash * mix(0.76, 1.0, uActive);
    } else if (uStatus < 3.5) {
      // PLANNED: crisp dashed glowing iris-violet frame
      float dash = smoothstep(0.32, 0.48, fract(perim * 24.0 + uTime * 0.04));
      float pulse = 0.82 + 0.18 * sin(uTime * 2.1);
      col = vec3(0.70, 0.58, 1.0) * (1.0 + uActive * 0.22);
      alpha *= dash * pulse * mix(0.82, 1.0, uActive);
    } else {
      // MYSTERY: amber-gold sonar-like pulsing compass frame
      float ticks = 0.60 + 0.40 * smoothstep(0.45, 0.65, abs(sin(perim * 36.0)));
      float sonar = 0.5 + 0.5 * sin(uTime * 1.55);
      float ringBreath = 0.72 + 0.28 * sonar;
      col = vec3(0.98, 0.75, 0.28) * (0.95 + sonar * 0.36);
      alpha *= ticks * ringBreath * mix(0.84, 1.0, max(uActive, sonar * 0.5));
    }

    gl_FragColor = vec4(col, alpha * uOpacity);
  }
`;

// GPU stardust particle cloud: orbiting cloud around unfocused nodes; organic rectangular point-cloud swarm ONLY on focused hero!
const STARDUST_VERTEX_SHADER = /* glsl */ `
  attribute float aNodeIndex;
  attribute vec2 aTargetXY;
  attribute vec3 aCloudOffset;
  attribute vec3 aColor;
  attribute vec3 aSwirl; // x=delay(0..1), y=orbitSpeed, z=sizeSeed
  attribute float aWeight;

  uniform sampler2D uNodeTex;
  uniform float uTexWidth;
  uniform float uTime;
  uniform float uHeroIndex;
  uniform float uOnlyHero;
  uniform float uReducedParticles;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    if (aWeight <= 0.05) {
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }

    bool isHero = abs(aNodeIndex - uHeroIndex) < 0.5;
    // Two-pass isolation: base pass (renderOrder=12) skips hero so zero bleed-through;
    // hero pass (renderOrder=305) draws ONLY the focused hero during assembly & border swarm.
    if (uOnlyHero > 0.5 && !isHero) {
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    if (uOnlyHero < 0.5 && isHero) {
      vAlpha = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }

    // Reduced-particles preference (home galaxy only): thin particle count by ~2/3 and silence idle background dots
    if (uReducedParticles > 0.5) {
      if (!isHero && fract(aSwirl.x * 11.7) > 0.25) {
        vAlpha = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
      if (isHero && fract(aSwirl.x * 11.7) > 0.52) {
        vAlpha = 0.0;
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        gl_PointSize = 0.0;
        return;
      }
    }
    float u = (aNodeIndex + 0.5) / uTexWidth;
    vec4 r0 = texture2D(uNodeTex, vec2(u, 0.125)); // xyz=worldPos, w=morph(0..1)
    vec4 r1 = texture2D(uNodeTex, vec2(u, 0.375)); // xyz=coverRight, w=dim
    vec4 r2 = texture2D(uNodeTex, vec2(u, 0.625)); // xyz=coverUp, w=coverScale
    vec4 r3 = texture2D(uNodeTex, vec2(u, 0.875)); // xyz=coverFwd, w=dissolveFlash

    float morphRaw = clamp(r0.w, 0.0, 1.0);
    float delay = aSwirl.x;
    float localMorph = smoothstep(delay * 0.42, 0.54 + delay * 0.42, morphRaw);
    float easeM = localMorph * localMorph * (3.0 - 2.0 * localMorph);

    // Gentle orbital drift in unfocused stardust cloud state
    float t = uTime * aSwirl.y;
    float cs = cos(t);
    float sn = sin(t);
    vec3 orb = vec3(
      aCloudOffset.x * cs - aCloudOffset.z * sn,
      aCloudOffset.y + sin(t * 1.5 + delay * 6.28) * 0.22,
      aCloudOffset.x * sn + aCloudOffset.z * cs
    );
    vec3 cloudPos = r0.xyz + orb;

    // Exact pixel location on the tilted floating cover face (during assembly/dissolve)
    vec3 coverPos = r0.xyz + (r1.xyz * aTargetXY.x + r2.xyz * aTargetXY.y) * r2.w + r3.xyz * 0.03;

    // Pure organic rectangular point-cloud swarm hugging OUTSIDE the focused cover border (NO spiral / helix!)
    float hw = 1.76;
    float hh = 2.56;
    float wEdge = hw * 2.0;
    float hEdge = hh * 2.0;
    float perimLen = 2.0 * (wEdge + hEdge);
    float driftSpeed = 0.045 + fract(aSwirl.z * 5.17) * 0.055;
    float s = fract(delay + uTime * driftSpeed) * perimLen;
    vec2 rectXY;
    vec2 outwardN;
    if (s < wEdge) {
      rectXY = vec2(-hw + s, hh);
      outwardN = vec2(0.0, 1.0);
    } else if (s < wEdge + hEdge) {
      rectXY = vec2(hw, hh - (s - wEdge));
      outwardN = vec2(1.0, 0.0);
    } else if (s < 2.0 * wEdge + hEdge) {
      rectXY = vec2(hw - (s - (wEdge + hEdge)), -hh);
      outwardN = vec2(0.0, -1.0);
    } else {
      rectXY = vec2(-hw, -hh + (s - (2.0 * wEdge + hEdge)));
      outwardN = vec2(-1.0, 0.0);
    }
    // Organic outward cloud swarm thickness (strictly >= 0 outward so zero dots invade the cover!)
    float bandA = fract(aSwirl.z * 7.31);
    float bandB = 0.5 + 0.5 * sin(uTime * (1.2 + bandA * 1.4) + delay * 31.0);
    float outOff = (0.04 + bandA * 0.34 + bandB * 0.14) * r2.w;
    float tanJitter = sin(uTime * 1.6 + delay * 43.0) * 0.09 * r2.w;
    vec2 tanVec = vec2(-outwardN.y, outwardN.x);
    float zOff = sin(uTime * 1.3 + delay * 27.0) * 0.18 * r2.w;
    vec3 swarmPos = r0.xyz
      + r1.xyz * ((rectXY.x + outwardN.x * outOff / r2.w + tanVec.x * tanJitter / r2.w) * r2.w)
      + r2.xyz * ((rectXY.y + outwardN.y * outOff / r2.w + tanVec.y * tanJitter / r2.w) * r2.w)
      + r3.xyz * zOff;

    // Assembly/dissolve path
    float arc = sin(easeM * 3.14159265);
    float swirlAngle = (1.0 - easeM) * 3.2 + delay * 6.28318;
    vec3 swirlVec = (r1.xyz * cos(swirlAngle) + r2.xyz * sin(swirlAngle)) * (arc * (1.15 + delay * 1.15));
    vec3 assembledPos = mix(cloudPos, coverPos, easeM) + swirlVec;

    // ONLY the focused hero settles into the rectangular border swarm AFTER the cover materializes!
    float swarmBlend = isHero ? smoothstep(0.72, 0.98, morphRaw) : 0.0;
    vec3 finalPos = mix(assembledPos, swarmPos, swarmBlend * swarmBlend * (3.0 - 2.0 * swarmBlend));

    vec4 mvPos = modelViewMatrix * vec4(finalPos, 1.0);
    gl_Position = projectionMatrix * mvPos;

    float dim = r1.w;
    float flash = r3.w;
    float twinkle = 0.76 + 0.24 * sin(uTime * 3.2 + delay * 28.0);
    // Cleanly fade out stardust for settled non-hero neighbor covers so they stay pristine
    float neighborFade = isHero ? 1.0 : (1.0 - smoothstep(0.70, 0.96, morphRaw));
    float sizeFactor = mix(1.0, 1.38, arc) + flash * 0.9 + swarmBlend * 0.16;
    gl_PointSize = clamp((1.15 + aSwirl.z * 1.48) * sizeFactor * (92.0 / max(-mvPos.z, 1.0)), 1.0, 16.0);

    float hdrBoost = mix(1.25, 1.82, arc) + swarmBlend * 0.35 + flash * 1.6;
    float reducedMute = uReducedParticles > 0.5 && !isHero ? smoothstep(0.06, 0.32, morphRaw) : 1.0;
    vColor = aColor * hdrBoost;
    vAlpha = dim * twinkle * neighborFade * reducedMute * mix(0.68, 0.94, max(arc, swarmBlend * 0.85) + flash * 0.5);
  }
`;

const STARDUST_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 d = (gl_PointCoord - 0.5) * 2.0;
    float r2 = dot(d, d);
    if (r2 > 1.0) discard;
    float g = exp(-r2 * 4.2);
    gl_FragColor = vec4(vColor, g * vAlpha);
  }
`;

const NEBULA_DOME_FRAGMENT = /* glsl */ `
  varying vec3 vDir;
  uniform float uTime;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }

  float noise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
          mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
          mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
      f.z
    );
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p *= 2.03;
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 d = normalize(vDir);
    // Subtle tilted Milky-Way galactic band
    float bandAxis = dot(d, normalize(vec3(0.28, 0.88, -0.38)));
    float band = exp(-bandAxis * bandAxis * 5.2);

    // Slow ~45s drift & subtle warm/cool breathing across the nebula backdrop
    float breathe = 0.5 + 0.5 * sin(uTime * 0.14);
    float n1 = fbm(d * 2.7 + vec3(uTime * 0.0045, uTime * 0.006, -uTime * 0.003));
    float n2 = fbm(d * 5.4 + vec3(3.1 - uTime * 0.005, -1.7, 2.2 + uTime * 0.004));
    float dust = smoothstep(0.32, 0.86, n1 * 0.65 + n2 * 0.45);

    vec3 baseSky = vec3(0.004, 0.006, 0.014);
    vec3 indigoCloud = mix(vec3(0.014, 0.025, 0.068), vec3(0.020, 0.028, 0.078), breathe);
    vec3 tealMist = mix(vec3(0.012, 0.044, 0.064), vec3(0.018, 0.056, 0.076), 1.0 - breathe);
    vec3 amberCore = mix(vec3(0.046, 0.024, 0.011), vec3(0.062, 0.033, 0.016), breathe);

    vec3 col = baseSky;
    col += indigoCloud * dust * (0.45 + band * 0.95);
    col += tealMist * band * smoothstep(0.38, 0.9, n2) * 0.65;
    col += amberCore * pow(band, 2.2) * smoothstep(0.45, 0.88, n1) * 0.55;

    gl_FragColor = vec4(col, 1.0);
  }
`;

const MESH_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const MESH_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.004) discard;
    gl_FragColor = vec4(vColor, vAlpha);
  }
`;

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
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
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 0.0001)));
  return t * t * (3 - 2 * t);
}

const DEFAULT_CAMERA_POS = new THREE.Vector3(0, 10, 68);

export class SplatScene {
  private container: HTMLElement;
  private callbacks: SplatSceneCallbacks;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private ignitionPass: ShaderPass;
  private grainPass: ShaderPass;
  private paperPbrMaps: PaperPbrMaps;
  private asteroidPbrMaps: AsteroidPbrMaps;
  private envMap: THREE.Texture;
  private coreLight: THREE.PointLight;
  private ignitionSystem: IgnitionSystem;
  private baseFov = 48;
  private baseCamPos = new THREE.Vector3(0, 5.5, 34);
  private inspectorWidthPx = 370;
  private scrubActive = false;
  private scrubTime = 0;
  private reducedFadeT = 0;
  private jarvisHitRings: Array<{ mesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>; mode: LayoutMode }> = [];
  private photonRing: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  private ringSpecs: IgnitionRingSpec[] = [];
  private asteroids: Array<{
    mesh: THREE.Mesh;
    vel: THREE.Vector3;
    rotVel: THREE.Vector3;
    basePos: THREE.Vector3;
  }> = [];
  private meteors: Array<{
    line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
    pos: THREE.Vector3;
    vel: THREE.Vector3;
    life: number;
    maxLife: number;
    length: number;
  }> = [];
  private meteorCooldown = 1.6;
  private pulsars: Array<{
    mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
    timer: number;
    duration: number;
    cooldown: number;
  }> = [];
  private orbitMeta = new Map<string, { radius: number; angle: number; speed: number; yOff: number }>();
  private orbitTiltAxis = new THREE.Vector3(0.32, 0, 0.94).normalize();
  private nebulaDome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2(-99, -99);
  private pointerScreen = { x: -999, y: -999 };
  private pointerDownPos = { x: 0, y: 0 };

  private nodes: SceneNode[] = [];
  private splatMeta: SplatMeta[] = [];
  private splatMesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> | null = null;
  private splatOffsetAttr: THREE.InstancedBufferAttribute | null = null;
  private splatAlphaAttr: THREE.InstancedBufferAttribute | null = null;
  private splatColorAttr: THREE.InstancedBufferAttribute | null = null;
  private splatSizeAttr: THREE.InstancedBufferAttribute | null = null;

  private meshLines: THREE.LineSegments<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private meshEdges: Array<[number, number]> = [];
  private meshPosAttr: THREE.BufferAttribute | null = null;
  private meshColorAttr: THREE.BufferAttribute | null = null;
  private meshAlphaAttr: THREE.BufferAttribute | null = null;

  private focusSphere: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>;
  private focusSphereRadius = 10;
  private kNeighborSet = new Set<number>();
  private kNeighborLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private kNeighborLinePosAttr: THREE.BufferAttribute;
  private coverGroupRoot = new THREE.Group();
  private ambientPoints: THREE.Points;
  private foregroundDust: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private edgePulses: EdgePulseSystem;
  private ambientAudio = new AmbientAudioEngine();
  private cursorWorldPoint: THREE.Vector3 | null = null;
  private cursorWakeEnergy = 0;
  private cursorPlane = new THREE.Plane();
  private cursorIntersect = new THREE.Vector3();
  private pointerDragging = false;
  private lastHoverSoundIdx: number | null = null;
  private tiltSmoothX = 0;
  private tiltSmoothY = 0;

  private layoutMode: LayoutMode = 'clustered';
  private layoutLerpT = 1;
  private kNeighbors = 6;
  private focusedNodeIndex: number | null = null;
  private selectedNodeIndex: number | null = null;
  private hoveredNodeIndex: number | null = null;
  private matchedKeys: Set<string> | null = null;
  private dotTexture: THREE.CanvasTexture;
  private shadowTexture: THREE.CanvasTexture;
  private camForward = new THREE.Vector3();
  private camRight = new THREE.Vector3();
  private camUp = new THREE.Vector3();
  private tiltQuat = new THREE.Quaternion();
  private tiltEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private camGoalPos: THREE.Vector3 | null = null;
  private camGoalTarget: THREE.Vector3 | null = null;

  private rafId = 0;
  private clock = new THREE.Clock();
  private elapsed = 0;
  private reducedMotion = false;
  private reducedParticles = false;
  private destroyed = false;
  private extractedCache = new Set<string>();
  private tempVec = new THREE.Vector3();
  private tempColor = new THREE.Color();
  private brassColor = new THREE.Color('#D4A359');
  private slateEdgeColor = new THREE.Color('#64789E');
  private anchorDots: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private anchorDotPosAttr: THREE.BufferAttribute | null = null;
  private anchorDotColorAttr: THREE.BufferAttribute | null = null;
  private anchorDotAlphaAttr: THREE.BufferAttribute | null = null;
  private anchorDotSizeAttr: THREE.BufferAttribute | null = null;
  private stardustPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private stardustHeroPoints: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private stardustColorAttr: THREE.BufferAttribute | null = null;
  private stardustWeightAttr: THREE.BufferAttribute | null = null;
  private stardustNodeTex: THREE.DataTexture | null = null;
  private stardustNodeData: Float32Array | null = null;
  private stardustTexWidth = 256;
  private inspectorOpen = false;

  // --- J.A.R.V.I.S. Pulsing Arc-Core & Event-Horizon Black Hole Intro ---
  private introState: 'brain' | 'exploding' | 'done' = 'brain';
  private explodeTime = 0;
  private brainPosMap = new Map<string, THREE.Vector3>();
  private blackHoleCore: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null = null;
  private accretionDisk: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
  private jarvisRings: Array<THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>> = [];
  private brainGroup = new THREE.Group();
  private resizeObserver: ResizeObserver;

  private sharedCoverGeo = new THREE.PlaneGeometry(3.2, 4.8);
  private sharedShadowGeo = new THREE.PlaneGeometry(4.0, 5.6);
  private sharedBorderGeo = new THREE.PlaneGeometry(3.56, 5.16);

  constructor(container: HTMLElement, callbacks: SplatSceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#060914');
    this.scene.fog = new THREE.FogExp2('#060914', 0.0052);

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.5, 320);
    this.camera.position.copy(DEFAULT_CAMERA_POS);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);

    // WebGL2 HDR selective bloom pipeline (HalfFloat target so ONLY HDR splats/stars > 1.02 bloom — book covers stay crisp)
    const hdrTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.composer = new EffectComposer(this.renderer, hdrTarget);
    this.composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.composer.setSize(width, height);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(width, height),
      0.27, // reduced strength so nebula clusters retain vivid hue without clipping white
      0.62, // controlled diffusion radius
      1.04  // strictly above LDR book cover white (1.0) -> crisp covers, selective glow
    );
    this.composer.addPass(this.bloomPass);
    // Gravitational lensing (intro) + noise-broken refraction + short chromatic aberration + single soft flash
    this.ignitionPass = new ShaderPass(IGNITION_POST_SHADER);
    this.ignitionPass.uniforms.uAspect.value = width / height;
    this.composer.addPass(this.ignitionPass);
    // Procedural 35mm cinema grain + soft radial vignette (eliminates sky gradient banding)
    this.grainPass = new ShaderPass(GRAIN_VIGNETTE_SHADER);
    this.composer.addPass(this.grainPass);
    this.composer.addPass(new OutputPass());

    // Low-intensity procedural environment map for PBR asteroids & solid debris ONLY
    this.envMap = createSpaceEnvironmentMap(this.renderer);
    this.scene.environment = this.envMap;

    // Core singularity point light (lights solid PBR debris sharply during detonation)
    this.coreLight = new THREE.PointLight('#FFD7A0', 24, 150, 1.4);
    this.coreLight.position.set(0, 0, 0);
    this.scene.add(this.coreLight);

    // Subtle 3-point observatory lighting for PBR paper covers & rocky background asteroids
    const ambientLight = new THREE.AmbientLight('#D8E2F5', 0.72);
    this.scene.add(ambientLight);
    const keyLight = new THREE.DirectionalLight('#FFEED4', 0.88);
    keyLight.position.set(18, 22, 34);
    this.scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight('#64C8FF', 0.48);
    rimLight.position.set(-24, -10, -18);
    this.scene.add(rimLight);

    // Procedural PBR textures for tactile book jackets & drifting rocky asteroids
    this.paperPbrMaps = createPaperPbrMaps();
    this.asteroidPbrMaps = createAsteroidPbrMaps();
    this.initBackgroundCosmicEvents();

    // Procedural Milky-Way cosmic backdrop dome
    this.nebulaDome = new THREE.Mesh(
      new THREE.SphereGeometry(185, 32, 24),
      new THREE.ShaderMaterial({
        vertexShader: NEBULA_DOME_VERTEX,
        fragmentShader: NEBULA_DOME_FRAGMENT,
        uniforms: { uTime: { value: 0 } },
        side: THREE.BackSide,
        depthWrite: false,
      })
    );
    this.scene.add(this.nebulaDome);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.85;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 95;
    this.controls.addEventListener('start', () => {
      this.camGoalPos = null;
      this.camGoalTarget = null;
      this.pointerDragging = true;
    });
    this.controls.addEventListener('end', () => {
      this.pointerDragging = false;
    });

    // Procedural soft circular dot & card drop-shadow textures
    this.dotTexture = this.createCircularDotTexture();
    this.shadowTexture = this.createCardShadowTexture();

    // Subtle background archival dust layer + sparse foreground parallax dust motes
    this.ambientPoints = this.createAmbientDust();
    this.scene.add(this.ambientPoints);
    this.foregroundDust = createForegroundDustMotes(this.dotTexture);
    this.scene.add(this.foregroundDust);

    // Traveling synaptic light packets along proximity & K-nearest edges
    this.edgePulses = new EdgePulseSystem();
    this.scene.add(this.edgePulses.points);

    // Subtle 3D geodesic wireframe sphere sized dynamically around the K nearest neighbors
    this.focusSphere = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 2)),
      new THREE.LineBasicMaterial({
        color: '#D4A359',
        transparent: true,
        opacity: 0,
        depthWrite: false,
      })
    );
    this.scene.add(this.focusSphere);

    // Direct hairline brass filaments linking the focused node strictly to its K nearest neighbors
    const kMax = 24;
    const kPosArr = new Float32Array(kMax * 2 * 3);
    this.kNeighborLinePosAttr = new THREE.BufferAttribute(kPosArr, 3);
    const kGeo = new THREE.BufferGeometry();
    kGeo.setAttribute('position', this.kNeighborLinePosAttr);
    kGeo.setDrawRange(0, 0);
    this.kNeighborLines = new THREE.LineSegments(
      kGeo,
      new THREE.LineBasicMaterial({
        color: '#E8B86A',
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      })
    );
    this.scene.add(this.kNeighborLines);

    this.scene.add(this.coverGroupRoot);

    // Build centered relativistic black hole intro + interactive HUD selector rings
    this.buildJarvisBlackHole();
    this.scene.add(this.brainGroup);

    // Build volumetric GPGPU ignition particle system (100k auto-scaled) + fractured shards
    this.ignitionSystem = new IgnitionSystem(this.renderer, this.asteroidPbrMaps, this.ringSpecs);
    this.scene.add(this.ignitionSystem.group);

    // Centered framing showcasing the accretion disk, photon ring, and interactive layout rings
    this.camera.position.set(0, 5.5, 34);
    this.baseCamPos.copy(this.camera.position);

    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    this.animate();
  }

  private createCircularDotTexture(): THREE.CanvasTexture {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.38, 'rgba(255,255,255,0.92)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.22)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  private createCardShadowTexture(): THREE.CanvasTexture {
    const w = 128;
    const h = 176;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(w / 2, h / 2, 18, w / 2, h / 2, Math.max(w, h) * 0.5);
    g.addColorStop(0, 'rgba(0,0,0,0.85)');
    g.addColorStop(0.62, 'rgba(0,0,0,0.42)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
  }

  private initBackgroundCosmicEvents() {
    const rng = mulberry32(7731);

    // 1. Tumbling rocky PBR asteroids drifting lazily across far cosmic depth planes
    for (let i = 0; i < 6; i++) {
      const geo = createDisplacedAsteroidGeometry(i * 4.7 + 1.2);
      const mat = new THREE.MeshStandardMaterial({
        map: this.asteroidPbrMaps.map,
        normalMap: this.asteroidPbrMaps.normalMap,
        normalScale: new THREE.Vector2(1.15, 1.15),
        roughnessMap: this.asteroidPbrMaps.roughnessMap,
        roughness: 0.9,
        metalness: 0.22,
        aoMap: this.asteroidPbrMaps.aoMap,
        aoMapIntensity: 0.85,
        envMapIntensity: 0.36,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const scale = 0.75 + rng() * 1.45;
      mesh.scale.setScalar(scale);
      const basePos = new THREE.Vector3(
        (rng() - 0.5) * 96,
        (rng() - 0.5) * 48,
        -46 - rng() * 34
      );
      mesh.position.copy(basePos);
      this.scene.add(mesh);
      this.asteroids.push({
        mesh,
        basePos,
        vel: new THREE.Vector3(
          (rng() > 0.5 ? 1 : -1) * (1.2 + rng() * 1.9),
          (rng() - 0.5) * 0.65,
          (rng() - 0.5) * 0.4
        ),
        rotVel: new THREE.Vector3(
          (rng() - 0.5) * 0.48,
          (rng() - 0.5) * 0.55,
          (rng() - 0.5) * 0.35
        ),
      });
    }

    // 2. Pool of 3 shooting comets / meteors slicing diagonally across the night sky
    for (let i = 0; i < 3; i++) {
      const posArr = new Float32Array(2 * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      const mat = new THREE.LineBasicMaterial({
        color: i === 0 ? '#FFE8C2' : '#B8ECFF',
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.scene.add(line);
      this.meteors.push({
        line,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        length: 8,
      });
    }

    // 3. Subtle distant pulsar star flares blooming gently in the outer sky
    for (let i = 0; i < 3; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uIntensity: { value: 0 },
          uColor: { value: new THREE.Color(i === 0 ? '#8BE8FF' : i === 1 ? '#FFD89A' : '#B6A8FF') },
        },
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
          uniform vec3 uColor;
          void main() {
            if (uIntensity <= 0.01) discard;
            vec2 d = (vUv - 0.5) * 2.0;
            float r = length(d);
            float core = exp(-r * r * 28.0);
            float spikeX = exp(-abs(d.y) * 26.0) * exp(-abs(d.x) * 3.8);
            float spikeY = exp(-abs(d.x) * 26.0) * exp(-abs(d.y) * 3.8);
            float val = (core + (spikeX + spikeY) * 0.55) * uIntensity;
            gl_FragColor = vec4(uColor * (1.5 + val * 0.9), val);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(9.0, 9.0), mat);
      mesh.renderOrder = -2;
      mesh.position.set((rng() - 0.5) * 110, (rng() - 0.5) * 56, -68 - rng() * 28);
      this.scene.add(mesh);
      this.pulsars.push({
        mesh,
        timer: 0,
        duration: 2.8 + rng() * 1.6,
        cooldown: 2.0 + i * 3.2 + rng() * 2.5,
      });
    }
  }

  private updateBackgroundCosmicEvents(dt: number) {
    if (this.reducedMotion) return;

    // Drift & tumble distant PBR rocky asteroids
    for (const ast of this.asteroids) {
      ast.mesh.position.addScaledVector(ast.vel, dt);
      ast.mesh.rotation.x += ast.rotVel.x * dt;
      ast.mesh.rotation.y += ast.rotVel.y * dt;
      ast.mesh.rotation.z += ast.rotVel.z * dt;
      if (ast.mesh.position.x > 64) ast.mesh.position.x = -64;
      if (ast.mesh.position.x < -64) ast.mesh.position.x = 64;
      if (ast.mesh.position.y > 38) ast.mesh.position.y = -38;
      if (ast.mesh.position.y < -38) ast.mesh.position.y = 38;
    }

    // Spawn periodic shooting meteors / comets across background
    this.meteorCooldown -= dt;
    if (this.meteorCooldown <= 0) {
      const slot = this.meteors.find((m) => m.life <= 0);
      if (slot) {
        const startRight = Math.random() > 0.45;
        slot.pos.set(
          startRight ? 58 + Math.random() * 22 : -58 - Math.random() * 22,
          24 + Math.random() * 26,
          -42 - Math.random() * 32
        );
        const speed = 38 + Math.random() * 26;
        slot.vel.set(
          (startRight ? -1 : 1) * speed,
          -(12 + Math.random() * 18),
          (Math.random() - 0.5) * 6
        );
        slot.maxLife = 1.35 + Math.random() * 0.9;
        slot.life = slot.maxLife;
        slot.length = 7 + Math.random() * 7;
      }
      this.meteorCooldown = 2.6 + Math.random() * 4.4;
    }

    for (const m of this.meteors) {
      if (m.life <= 0) {
        m.line.material.opacity = 0;
        continue;
      }
      m.life -= dt;
      m.pos.addScaledVector(m.vel, dt);
      const t = Math.max(0, m.life / m.maxLife);
      const dir = m.vel.clone().normalize();
      const tail = m.pos.clone().addScaledVector(dir, -m.length);
      const attr = m.line.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(0, tail.x, tail.y, tail.z);
      attr.setXYZ(1, m.pos.x, m.pos.y, m.pos.z);
      attr.needsUpdate = true;
      m.line.material.opacity = Math.sin(t * Math.PI) * 0.88;
    }

    // Gentle distant pulsar cross-flares
    for (const p of this.pulsars) {
      p.mesh.quaternion.copy(this.camera.quaternion);
      if (p.cooldown > 0) {
        p.cooldown -= dt;
        p.mesh.material.uniforms.uIntensity.value = 0;
      } else {
        p.timer += dt;
        const t = Math.min(1, p.timer / p.duration);
        p.mesh.material.uniforms.uIntensity.value = Math.sin(t * Math.PI) * 0.82;
        if (t >= 1) {
          p.timer = 0;
          p.cooldown = 5.5 + Math.random() * 6.5;
          p.mesh.position.set(
            (Math.random() - 0.5) * 112,
            (Math.random() - 0.5) * 56,
            -68 - Math.random() * 28
          );
        }
      }
    }
  }

  private buildJarvisBlackHole() {
    // 1. Pitch-black light-swallowing event horizon core
    this.blackHoleCore = new THREE.Mesh(
      new THREE.SphereGeometry(3.25, 48, 48),
      new THREE.MeshBasicMaterial({ color: '#010104' })
    );
    this.brainGroup.add(this.blackHoleCore);

    // 2. Thin camera-facing photon ring right outside the event horizon shadow
    const photonMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 1 },
        uCharge: { value: 0 },
      },
      vertexShader: PHOTON_RING_VERTEX,
      fragmentShader: PHOTON_RING_FRAGMENT,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.photonRing = new THREE.Mesh(new THREE.PlaneGeometry(10.0, 10.0), photonMat);
    this.photonRing.renderOrder = 6;
    this.brainGroup.add(this.photonRing);

    // 3. Domain-warped Doppler-beamed relativistic accretion disk
    const diskMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 1 },
        uCharge: { value: 0 },
        uSpinSpeed: { value: 0 },
        uCameraPos: { value: this.camera.position.clone() },
      },
      vertexShader: ACCRETION_DISK_VERTEX,
      fragmentShader: ACCRETION_DISK_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    this.accretionDisk = new THREE.Mesh(new THREE.PlaneGeometry(24.5, 24.5), diskMat);
    this.accretionDisk.rotation.x = Math.PI * 0.43;
    this.accretionDisk.rotation.y = 0.16;
    this.brainGroup.add(this.accretionDisk);

    // 4. Three interactive counter-rotating HUD rings mapped to Chaos / Clustered / Chromatic
    const ringConfigs: Array<{
      mode: LayoutMode;
      size: number;
      inner: number;
      outer: number;
      segs: number;
      speed: number;
      color: THREE.Color;
      tiltX: number;
      tiltY: number;
    }> = [
      { mode: 'chaos', size: 12.2, inner: 0.72, outer: 0.77, segs: 16.0, speed: 0.32, color: new THREE.Color('#28E2FF'), tiltX: 0.16, tiltY: -0.09 },
      { mode: 'clustered', size: 15.8, inner: 0.78, outer: 0.825, segs: 36.0, speed: -0.20, color: new THREE.Color('#F2B95A'), tiltX: -0.20, tiltY: 0.14 },
      { mode: 'chromatic', size: 19.6, inner: 0.84, outer: 0.865, segs: 60.0, speed: 0.11, color: new THREE.Color('#4B8BFF'), tiltX: 0.08, tiltY: 0.22 },
    ];

    this.jarvisRings = [];
    this.jarvisHitRings = [];
    this.ringSpecs = [];

    for (const cfg of ringConfigs) {
      const rMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 1 },
          uCharge: { value: 0 },
          uSelected: { value: cfg.mode === this.layoutMode ? 1 : 0 },
          uColor: { value: cfg.color },
          uInner: { value: cfg.inner },
          uOuter: { value: cfg.outer },
          uSegs: { value: cfg.segs },
          uSpeed: { value: cfg.speed },
        },
        vertexShader: HUD_RING_VERTEX,
        fragmentShader: HUD_RING_FRAGMENT,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const rMesh = new THREE.Mesh(new THREE.PlaneGeometry(cfg.size, cfg.size), rMat);
      rMesh.rotation.x = cfg.tiltX;
      rMesh.rotation.y = cfg.tiltY;
      this.jarvisRings.push(rMesh);
      this.brainGroup.add(rMesh);

      // Matching invisible raycast hit annulus so clicking any ring selects its layout
      const half = cfg.size * 0.5;
      const hitInner = half * (cfg.inner - 0.06);
      const hitOuter = half * (cfg.outer + 0.06);
      const hitGeo = new THREE.RingGeometry(hitInner, hitOuter, 48);
      const hitMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.rotation.x = cfg.tiltX;
      hitMesh.rotation.y = cfg.tiltY;
      this.brainGroup.add(hitMesh);
      this.jarvisHitRings.push({ mesh: hitMesh, mode: cfg.mode });

      // Store ring geometry metrics so IgnitionSystem fractures these exact rings into tumbling shards
      this.ringSpecs.push({
        radius: half * (cfg.inner + cfg.outer) * 0.5,
        width: half * (cfg.outer - cfg.inner) * 1.4,
        color: cfg.color.clone(),
        tiltX: cfg.tiltX,
        tiltY: cfg.tiltY,
      });
    }
  }

  private syncIgnitionDestinations() {
    if (this.nodes.length === 0) return;
    const list = this.nodes.map((n) => ({
      pos: n.layouts[this.layoutMode].clone(),
      startPos: (this.brainPosMap.get(n.key) || n.pos).clone(),
      color: new THREE.Color(n.isUnread ? '#7490BD' : n.palette[0] || '#D4A359'),
      spread: n.kind === 'stack' ? 2.4 : n.isMystery ? 2.1 : 1.35,
    }));
    this.ignitionSystem.syncDestinations(list);
  }

  public getIgnitionMeta() {
    return {
      duration: IGNITION_DURATION,
      tier: this.ignitionSystem.tierLabel,
      particleCount: this.ignitionSystem.particleCount,
    };
  }

  public setScrubTime(t: number | null) {
    if (t === null) {
      this.scrubActive = false;
      return;
    }
    const clamped = Math.max(0, Math.min(IGNITION_DURATION, t));
    if (!this.scrubActive) {
      this.syncIgnitionDestinations();
      this.scrubActive = true;
    }
    this.scrubTime = clamped;
    this.explodeTime = clamped;
    this.focusedNodeIndex = null;
    this.selectedNodeIndex = null;
    if (clamped >= IGNITION_DURATION) {
      this.introState = 'done';
      this.brainGroup.visible = false;
      this.ignitionSystem.group.visible = false;
      this.ignitionPass.uniforms.uLensStrength.value = 0;
      this.ignitionPass.uniforms.uRefractStrength.value = 0;
      this.ignitionPass.uniforms.uChromaAmount.value = 0;
      this.ignitionPass.uniforms.uFlashAmount.value = 0;
      this.ignitionPass.uniforms.uDimAmount.value = 0;
      this.coreLight.intensity = 10;
      this.bloomPass.strength = 0.27;
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
      for (const n of this.nodes) {
        n.pos.copy(n.layouts[this.layoutMode]);
        n.targetPos.copy(n.layouts[this.layoutMode]);
      }
    } else {
      this.introState = 'exploding';
      this.brainGroup.visible = clamped < 0.55;
    }
    this.callbacks.onIgnitionTick?.(clamped, getIgnitionPhase(clamped).label);
  }

  public setInspectorWidth(px: number) {
    this.inspectorWidthPx = Math.max(0, px);
  }

  public setReducedParticles(enabled: boolean) {
    this.reducedParticles = enabled;
  }

  public setAmbientAudioEnabled(enabled: boolean) {
    this.ambientAudio.setEnabled(enabled);
  }

  public skipIgnition() {
    this.setSkipIntro(true);
  }

  public setSkipIntro(skip: boolean) {
    if (skip && (this.introState !== 'done' || this.scrubActive)) {
      this.scrubActive = false;
      this.introState = 'done';
      this.explodeTime = IGNITION_DURATION;
      this.reducedFadeT = 0;
      this.brainGroup.visible = false;
      this.ignitionSystem.group.visible = false;
      this.ignitionPass.uniforms.uLensStrength.value = 0;
      this.ignitionPass.uniforms.uRefractStrength.value = 0;
      this.ignitionPass.uniforms.uChromaAmount.value = 0;
      this.ignitionPass.uniforms.uFlashAmount.value = 0;
      this.ignitionPass.uniforms.uDimAmount.value = 0;
      this.coreLight.intensity = 10;
      this.bloomPass.strength = 0.27;
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(DEFAULT_CAMERA_POS);
      this.controls.target.set(0, 0, 0);
      for (const n of this.nodes) {
        n.pos.copy(n.layouts[this.layoutMode]);
        n.targetPos.copy(n.layouts[this.layoutMode]);
      }
      this.callbacks.onIntroComplete?.();
    }
  }

  public explodeIntro() {
    if (this.introState !== 'brain') return;
    this.scrubActive = false;
    this.introState = 'exploding';
    this.explodeTime = 0;
    this.reducedFadeT = 0;
    this.focusedNodeIndex = null;
    this.selectedNodeIndex = null;
    this.syncIgnitionDestinations();
    this.ignitionSystem.resetSimulation();
    this.baseCamPos.copy(this.camera.position);
    this.camGoalTarget = new THREE.Vector3(0, 0, 0);
    this.camGoalPos = this.reducedMotion ? DEFAULT_CAMERA_POS.clone() : new THREE.Vector3(0, 8, 56);
    this.callbacks.onIntroStart?.();
  }

  public replayIntro() {
    this.scrubActive = false;
    this.introState = 'brain';
    this.explodeTime = 0;
    this.reducedFadeT = 0;
    this.focusedNodeIndex = null;
    this.selectedNodeIndex = null;
    this.inspectorOpen = false;
    this.brainGroup.visible = true;
    this.brainGroup.scale.setScalar(1);
    this.ignitionSystem.group.visible = false;
    if (this.blackHoleCore) {
      this.blackHoleCore.visible = true;
      this.blackHoleCore.scale.setScalar(1);
    }
    if (this.photonRing) {
      this.photonRing.visible = true;
      this.photonRing.material.uniforms.uOpacity.value = 1;
      this.photonRing.material.uniforms.uCharge.value = 0;
    }
    if (this.accretionDisk) {
      this.accretionDisk.visible = true;
      this.accretionDisk.material.uniforms.uOpacity.value = 1;
      this.accretionDisk.material.uniforms.uCharge.value = 0;
      this.accretionDisk.material.uniforms.uSpinSpeed.value = 0;
    }
    for (const r of this.jarvisRings) {
      r.visible = true;
      r.material.uniforms.uOpacity.value = 1;
      r.material.uniforms.uCharge.value = 0;
    }
    this.ignitionPass.uniforms.uRefractStrength.value = 0;
    this.ignitionPass.uniforms.uChromaAmount.value = 0;
    this.ignitionPass.uniforms.uFlashAmount.value = 0;
    this.ignitionPass.uniforms.uDimAmount.value = 0;
    this.coreLight.intensity = 24;
    this.bloomPass.strength = 0.27;
    this.camera.fov = this.baseFov;
    this.camera.updateProjectionMatrix();
    this.camGoalTarget = new THREE.Vector3(0, 0, 0);
    this.camGoalPos = new THREE.Vector3(0, 5.5, 34);
    this.baseCamPos.copy(this.camGoalPos);
    for (const n of this.nodes) {
      const bp = this.brainPosMap.get(n.key);
      if (bp) n.pos.copy(bp);
      n.morphProgress = 0;
      n.coverAlpha = 0;
    }
    this.syncIgnitionDestinations();
  }

  private createAmbientDust(): THREE.Points {
    // Multi-temperature distant starfield for Milky-Way depth
    const count = 1350;
    const rng = mulberry32(4242);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const palette = [
      new THREE.Color('#CFE0FF'), // cool blue star
      new THREE.Color('#F6F2EA'), // warm white
      new THREE.Color('#FFE0B0'), // amber dust star
      new THREE.Color('#9EC5F2'), // pale cyan
    ];
    for (let i = 0; i < count; i++) {
      const r = 38 + rng() * 115;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      // Slight band concentration for Milky-Way feel
      const bandFlatten = i % 3 === 0 ? 0.36 : 0.85;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * bandFlatten;
      positions[i * 3 + 2] = r * Math.cos(phi);
      const c = palette[Math.floor(rng() * palette.length)];
      const brightness = 0.45 + rng() * 0.72;
      colors[i * 3] = c.r * brightness;
      colors[i * 3 + 1] = c.g * brightness;
      colors[i * 3 + 2] = c.b * brightness;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.62,
      map: this.dotTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      alphaTest: 0.02,
      blending: THREE.AdditiveBlending,
    });
    return new THREE.Points(geo, mat);
  }

  private computeLayouts(items: Array<{ key: string; author: string; series: string | null; palette: string[]; kind: 'book' | 'stack' }>): Map<string, Record<LayoutMode, THREE.Vector3>> {
    const n = items.length;
    const chaosMap = new Map<string, THREE.Vector3>();
    const clusterMap = new Map<string, THREE.Vector3>();
    const chromMap = new Map<string, THREE.Vector3>();

    // 1. Pure Organic Chaos (seeded 3D ellipsoid + repulsion pass)
    const chaosPts: THREE.Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const rng = mulberry32(hashString(items[i].key));
      const r = 8 + Math.cbrt(rng()) * 20;
      const theta = rng() * Math.PI * 2;
      const phi = Math.acos(2 * rng() - 1);
      const p = new THREE.Vector3(
        r * Math.sin(phi) * Math.cos(theta) * 1.32,
        r * Math.sin(phi) * Math.sin(theta) * 0.76,
        r * Math.cos(phi) * 0.96
      );
      chaosPts.push(p);
    }
    this.applyRepulsion(chaosPts, 3.6, 5);
    items.forEach((it, i) => chaosMap.set(it.key, chaosPts[i]));

    // 2. Soft-Clustered Chaos (series/author gravity + organic jitter)
    const groupCenters = new Map<string, THREE.Vector3>();
    const uniqueGroups = Array.from(
      new Set(items.map((it) => (it.kind === 'stack' ? `stack:${it.key}` : (it.series || it.author).toLowerCase())))
    );
    uniqueGroups.forEach((g, idx) => {
      const rng = mulberry32(hashString(`grp:${g}`));
      const goldenAngle = idx * 2.3999632;
      const t = (idx + 0.5) / Math.max(uniqueGroups.length, 1);
      const y = (1 - 2 * t) * 12;
      const rad = Math.sqrt(Math.max(0.05, 1 - Math.pow(1 - 2 * t, 2))) * 22;
      groupCenters.set(
        g,
        new THREE.Vector3(
          Math.cos(goldenAngle) * rad * 1.2 + (rng() - 0.5) * 6,
          y + (rng() - 0.5) * 5,
          Math.sin(goldenAngle) * rad * 0.95 + (rng() - 0.5) * 6
        )
      );
    });
    const clusterPts: THREE.Vector3[] = items.map((it) => {
      const gKey = it.kind === 'stack' ? `stack:${it.key}` : (it.series || it.author).toLowerCase();
      const center = groupCenters.get(gKey) || new THREE.Vector3();
      const rng = mulberry32(hashString(`cl:${it.key}`));
      return new THREE.Vector3(
        center.x + (rng() - 0.5) * 8.5,
        center.y + (rng() - 0.5) * 6.5,
        center.z + (rng() - 0.5) * 8.5
      );
    });
    this.applyRepulsion(clusterPts, 3.3, 4);
    items.forEach((it, i) => clusterMap.set(it.key, clusterPts[i]));

    // 3. Chromatic Nebula (hue azimuth, luminance elevation, saturation radius)
    const chromPts: THREE.Vector3[] = items.map((it) => {
      const rng = mulberry32(hashString(`ch:${it.key}`));
      const hsl = hexToHsl(it.palette[0] || '#5B667C');
      const angle = (hsl.h / 360) * Math.PI * 2 + (rng() - 0.5) * 0.35;
      const rad = 6.5 + hsl.s * 22 + (rng() - 0.5) * 4.2;
      const elev = (hsl.l - 0.45) * 26 + (rng() - 0.5) * 4.5;
      return new THREE.Vector3(Math.cos(angle) * rad * 1.18, elev, Math.sin(angle) * rad * 0.95);
    });
    this.applyRepulsion(chromPts, 3.1, 4);
    items.forEach((it, i) => chromMap.set(it.key, chromPts[i]));

    const result = new Map<string, Record<LayoutMode, THREE.Vector3>>();
    this.brainPosMap.clear();
    this.orbitMeta.clear();
    items.forEach((it, idx) => {
      result.set(it.key, {
        chaos: chaosMap.get(it.key)!,
        clustered: clusterMap.get(it.key)!,
        chromatic: chromMap.get(it.key)!,
      });
      const brng = mulberry32(hashString(`br:${it.key}`));
      const t = idx / Math.max(n, 1);
      const angle = t * Math.PI * 2 * 3 + brng() * 0.65;
      const radius = 12.0 + Math.pow(brng(), 0.78) * 16.5;
      const yOff = (brng() - 0.5) * 2.2 + Math.sin(angle * 2) * 0.55;
      // Keplerian angular velocity: inner orbits revolve gracefully faster than outer belt
      const speed = (0.36 / Math.pow(radius / 12.0, 0.75)) * (brng() > 0.15 ? 1 : 0.85);
      this.orbitMeta.set(it.key, { radius, angle, speed, yOff });
      const p = new THREE.Vector3(Math.cos(angle) * radius, yOff, Math.sin(angle) * radius);
      p.applyAxisAngle(this.orbitTiltAxis, 0.36);
      this.brainPosMap.set(it.key, p);
    });
    return result;
  }

  private applyRepulsion(pts: THREE.Vector3[], minDist: number, iterations: number) {
    const diff = new THREE.Vector3();
    for (let iter = 0; iter < iterations; iter++) {
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          diff.subVectors(pts[i], pts[j]);
          const d = diff.length();
          if (d < minDist && d > 0.0001) {
            const push = ((minDist - d) / d) * 0.42;
            pts[i].addScaledVector(diff, push);
            pts[j].addScaledVector(diff, -push);
          }
        }
      }
    }
  }

  public setData(books: Book[], stacks: BulkStack[]) {
    // Remember focus key if data refreshes
    const prevFocusKey = this.focusedNodeIndex !== null ? this.nodes[this.focusedNodeIndex]?.key : null;

    const oldMap = new Map(this.nodes.map((n) => [n.key, n]));
    const items = [
      ...books.map((b) => ({
        key: `book:${b.id}`,
        kind: 'book' as const,
        id: b.id,
        title: b.title,
        subtitle: b.series ? `${b.author} · ${b.series}${b.seriesIndex ? ` #${b.seriesIndex}` : ''}` : b.author,
        badge: b.status === 'unread' ? 'Unread slot' : b.status === 'mystery' ? 'Memory clue' : b.status === 'reading' ? 'Reading' : undefined,
        book: b,
        author: b.author,
        series: b.series,
        palette: b.palette && b.palette.length > 0 ? b.palette : ['#5B667C', '#3A4354', '#7C879C', '#1A1F2B'],
        isUnread: b.status === 'unread',
        isMystery: b.status === 'mystery',
      })),
      ...stacks.map((s) => ({
        key: `stack:${s.id}`,
        kind: 'stack' as const,
        id: s.id,
        title: s.name,
        subtitle: s.author ? `${s.author} · Footnote stack` : 'Footnote stack',
        badge: `~${s.approxMin}–${s.approxMax} read`,
        stack: s,
        author: s.author || s.name,
        series: null,
        palette: s.palette && s.palette.length > 0 ? s.palette : ['#D4A359', '#E5B842', '#4D8EB8', '#1C2230'],
        isUnread: false,
        isMystery: false,
      })),
    ];

    const layoutsMap = this.computeLayouts(items);
    const nextNodes: SceneNode[] = [];
    const aliveKeys = new Set<string>();

    for (const it of items) {
      aliveKeys.add(it.key);
      const existing = oldMap.get(it.key);
      const layouts = layoutsMap.get(it.key)!;
      const targetPos = layouts[this.layoutMode].clone();
      const loadedKey = it.kind === 'book' ? `${it.book!.coverPath || 'proc'}:${it.book!.status}:${it.book!.title}:${it.palette[0]}` : `stack:${it.stack!.name}:${it.stack!.approxMin}:${it.stack!.approxMax}`;

      const isPlanned = it.kind === 'book' && it.book!.status === 'planned';
      const nodeStatus: BookStatus | 'stack' = it.kind === 'book' ? it.book!.status : 'stack';

      if (existing) {
        existing.title = it.title;
        existing.subtitle = it.subtitle;
        existing.badge = it.badge;
        existing.book = it.kind === 'book' ? it.book : undefined;
        existing.stack = it.kind === 'stack' ? it.stack : undefined;
        existing.status = nodeStatus;
        existing.palette = it.palette;
        existing.isUnread = it.isUnread;
        existing.isPlanned = isPlanned;
        existing.isMystery = it.isMystery;
        existing.coverBorder.material.uniforms.uStatus.value = statusToCode(it.kind === 'book' ? it.book!.status : 'read');
        existing.layouts = layouts;
        existing.startPos.copy(existing.pos);
        existing.targetPos.copy(targetPos);
        if (existing.coverLoadedKey !== loadedKey) {
          this.loadNodeCoverTexture(existing, loadedKey);
        }
        nextNodes.push(existing);
      } else {
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color('#7E7E7E'),
          emissive: new THREE.Color('#FFFFFF'),
          emissiveIntensity: 0.42,
          bumpMap: this.paperPbrMaps.bumpMap,
          bumpScale: 0.015,
          roughnessMap: this.paperPbrMaps.roughnessMap,
          roughness: 0.80,
          metalness: 0.03,
          transparent: true,
          opacity: 0,
          side: THREE.DoubleSide,
          depthWrite: true,
          toneMapped: false,
        });
        const coverMesh = new THREE.Mesh(this.sharedCoverGeo, mat);
        const shadowMat = new THREE.MeshBasicMaterial({
          map: this.shadowTexture,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const coverShadow = new THREE.Mesh(this.sharedShadowGeo, shadowMat);
        coverShadow.position.z = -0.14;
        const borderMat = new THREE.ShaderMaterial({
          vertexShader: BORDER_VERTEX_SHADER,
          fragmentShader: BORDER_FRAGMENT_SHADER,
          uniforms: {
            uTime: { value: 0 },
            uOpacity: { value: 0 },
            uActive: { value: 0 },
            uStatus: { value: statusToCode(it.kind === 'book' ? it.book!.status : 'read') },
          },
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const coverBorder = new THREE.Mesh(this.sharedBorderGeo, borderMat);
        coverBorder.position.z = 0.012;
        const coverGroup = new THREE.Group();
        coverGroup.add(coverShadow);
        coverGroup.add(coverBorder);
        coverGroup.add(coverMesh);
        coverGroup.visible = false;
        this.coverGroupRoot.add(coverGroup);

        const node: SceneNode = {
          key: it.key,
          kind: it.kind,
          id: it.id,
          title: it.title,
          subtitle: it.subtitle,
          badge: it.badge,
          book: it.kind === 'book' ? it.book : undefined,
          stack: it.kind === 'stack' ? it.stack : undefined,
          status: nodeStatus,
          palette: it.palette,
          isUnread: it.isUnread,
          isPlanned,
          isMystery: it.isMystery,
          pos: this.introState === 'brain' ? (this.brainPosMap.get(it.key)?.clone() || targetPos.clone()) : targetPos.clone(),
          startPos: targetPos.clone(),
          targetPos,
          vel: new THREE.Vector3(),
          chimePlayed: false,
          layouts,
          splatStart: 0,
          splatCount: 0,
          stardustSlot: 0,
          stardustSample: null,
          coverMesh,
          coverShadow,
          coverBorder,
          coverGroup,
          coverAlpha: 0,
          morphProgress: 0,
          bringProgress: 0,
          hoverProgress: 0,
          dissolveTimer: 0,
          spreadOffset: new THREE.Vector3(),
          targetSpread: new THREE.Vector3(),
          coverLoadedKey: '',
          targetOpacity: 1,
          currentDim: 1,
          seedHash: hashString(it.key),
        };
        this.loadNodeCoverTexture(node, loadedKey);
        nextNodes.push(node);
      }
    }

    // Dispose removed nodes
    for (const [k, oldNode] of oldMap.entries()) {
      if (!aliveKeys.has(k)) {
        this.coverGroupRoot.remove(oldNode.coverGroup);
        oldNode.coverMesh.material.map?.dispose();
        oldNode.coverMesh.material.dispose();
        oldNode.coverShadow.material.dispose();
        oldNode.coverBorder.material.dispose();
      }
    }

    this.nodes = nextNodes;
    this.layoutLerpT = 1;
    this.rebuildSplats();
    this.rebuildStardust();
    this.rebuildProximityMesh();
    if (this.introState !== 'done') {
      this.syncIgnitionDestinations();
    }

    if (prevFocusKey) {
      const idx = this.nodes.findIndex((n) => n.key === prevFocusKey);
      this.focusedNodeIndex = idx >= 0 ? idx : null;
    } else {
      this.focusedNodeIndex = null;
    }
    this.recomputeKNearest();
    this.emitFocusInfo();
  }

  private loadNodeCoverTexture(node: SceneNode, loadedKey: string) {
    node.coverLoadedKey = loadedKey;
    // Render crisp procedural cover immediately so nothing is ever blank
    const procCanvas =
      node.kind === 'book' ? renderProceduralBookCover(node.book!) : renderProceduralStackCover(node.stack!);
    const procTex = new THREE.CanvasTexture(procCanvas);
    procTex.colorSpace = THREE.SRGBColorSpace;
    procTex.anisotropy = 4;
    node.coverMesh.material.map?.dispose();
    node.coverMesh.material.map = procTex;
    node.coverMesh.material.emissiveMap = procTex;
    node.coverMesh.material.needsUpdate = true;

    // Immediately sample procedural cover into stardust colors
    node.stardustSample = sampleCoverToStardust(procCanvas, node.palette);
    this.writeNodeStardustColors(node);

    // If a cached/uploaded cover image exists, load it seamlessly on top, extract palette & re-sample stardust
    if (node.kind === 'book' && node.book?.coverPath) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      const expectedKey = loadedKey;
      img.onload = () => {
        if (this.destroyed || node.coverLoadedKey !== expectedKey) return;
        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
        tex.needsUpdate = true;
        node.coverMesh.material.map?.dispose();
        node.coverMesh.material.map = tex;
        node.coverMesh.material.emissiveMap = tex;
        node.coverMesh.material.needsUpdate = true;

        // Re-sample exact real artwork pixels into this book's orbiting stardust cloud!
        node.stardustSample = sampleCoverToStardust(img, node.palette);
        this.writeNodeStardustColors(node);

        // Saturation-weighted palette extraction straight from real artwork
        const extractKey = `${node.book!.id}:${node.book!.coverPath}`;
        if (!this.extractedCache.has(extractKey)) {
          this.extractedCache.add(extractKey);
          try {
            const palette = extractPaletteFromImage(img, 4);
            if (palette.length >= 3) {
              const differs = palette.some((hex, idx) => hex.toUpperCase() !== (node.palette[idx] || '').toUpperCase());
              if (differs) {
                node.palette = palette;
                this.updateNodeSplatColors(node);
                this.callbacks.onPaletteExtracted(node.book!.id, palette);
              }
            }
          } catch {
            // ignore tainted canvas edge cases
          }
        }
      };
      img.src = node.book.coverPath;
    }
  }

  private updateNodeSplatColors(node: SceneNode) {
    if (!this.splatColorAttr) return;
    const arr = this.splatColorAttr.array as Float32Array;
    for (let i = node.splatStart; i < node.splatStart + node.splatCount; i++) {
      const hex = node.palette[i % node.palette.length] || node.palette[0];
      const c = new THREE.Color(hex);
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
      if (this.splatMeta[i]) this.splatMeta[i].color.copy(c);
    }
    this.splatColorAttr.needsUpdate = true;
  }

  private rebuildSplats() {
    if (this.splatMesh) {
      this.scene.remove(this.splatMesh);
      this.splatMesh.geometry.dispose();
      this.splatMesh.material.dispose();
    }

    this.splatMeta = [];
    for (let idx = 0; idx < this.nodes.length; idx++) {
      const node = this.nodes[idx];
      const rng = mulberry32(node.seedHash + 911);
      node.splatStart = this.splatMeta.length;

      if (node.kind === 'stack') {
        // Dense swirling knot of 26 tiny splats + 1 soft warm brass halo
        const count = 26;
        for (let k = 0; k < count; k++) {
          const theta = rng() * Math.PI * 2;
          const phi = Math.acos(2 * rng() - 1);
          const orbitRadius = 0.65 + rng() * 2.1;
          const localOffset = new THREE.Vector3(
            orbitRadius * Math.sin(phi) * Math.cos(theta),
            orbitRadius * Math.sin(phi) * Math.sin(theta) * 0.85,
            orbitRadius * Math.cos(phi)
          );
          const hex = node.palette[k % node.palette.length] || '#D4A359';
          this.splatMeta.push({
            nodeIndex: idx,
            localOffset,
            orbitSpeed: (0.18 + rng() * 0.35) * (k % 2 === 0 ? 1 : -1),
            orbitRadius,
            baseSize: 1.55 + rng() * 1.15,
            aspect: 1.25 + rng() * 0.72,
            angle: rng() * Math.PI,
            color: new THREE.Color(hex),
            isStack: true,
            isHalo: false,
          });
        }
        // Soft expansive Milky-Way halo around the knot
        this.splatMeta.push({
          nodeIndex: idx,
          localOffset: new THREE.Vector3(0, 0, 0),
          orbitSpeed: 0,
          orbitRadius: 0,
          baseSize: 10.5,
          aspect: 1.22,
          angle: rng() * Math.PI,
          color: new THREE.Color(node.palette[0] || '#D4A359'),
          isStack: true,
          isHalo: true,
        });
      } else {
        // Layer A: wide soft atmospheric nebula halo per book for true Milky-Way diffusion
        this.splatMeta.push({
          nodeIndex: idx,
          localOffset: new THREE.Vector3((rng() - 0.5) * 0.4, (rng() - 0.5) * 0.4, 0),
          orbitSpeed: 0,
          orbitRadius: 0,
          baseSize: node.isUnread ? 4.4 : node.isMystery ? 8.8 : 7.2 + rng() * 1.8,
          aspect: 1.25 + rng() * 0.45,
          angle: rng() * Math.PI,
          color: new THREE.Color(node.isUnread ? '#4D658C' : node.palette[0] || '#D4A359'),
          isStack: false,
          isHalo: true,
        });
        // Layer B: micro-cluster of 4 vivid elongated Gaussian splats sampled from cover palette
        const count = node.isUnread ? 3 : 4;
        for (let k = 0; k < count; k++) {
          const a = (k / count) * Math.PI * 2 + rng() * 0.85;
          const r = k === 0 ? 0.16 : 0.55 + rng() * 0.88;
          const localOffset = new THREE.Vector3(
            Math.cos(a) * r,
            (rng() - 0.5) * 0.85,
            Math.sin(a) * r
          );
          const hex = node.isUnread
            ? '#7490BD'
            : node.palette[k % node.palette.length] || node.palette[0];
          this.splatMeta.push({
            nodeIndex: idx,
            localOffset,
            orbitSpeed: 0.08 + rng() * 0.1,
            orbitRadius: r,
            baseSize: node.isUnread ? 1.85 + rng() * 0.55 : node.isMystery ? 2.9 + rng() * 0.85 : 2.2 + rng() * 0.95,
            aspect: 1.25 + rng() * 0.72,
            angle: rng() * Math.PI,
            color: new THREE.Color(hex),
            isStack: false,
            isHalo: false,
          });
        }
      }
      node.splatCount = this.splatMeta.length - node.splatStart;
    }

    const total = this.splatMeta.length;
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.index = baseQuad.index;
    instGeo.attributes.position = baseQuad.attributes.position;
    instGeo.attributes.uv = baseQuad.attributes.uv;
    instGeo.instanceCount = total;

    const offsets = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);
    const sizes = new Float32Array(total);
    const aspects = new Float32Array(total);
    const angles = new Float32Array(total);
    const alphas = new Float32Array(total);

    for (let i = 0; i < total; i++) {
      const m = this.splatMeta[i];
      const np = this.nodes[m.nodeIndex].pos;
      offsets[i * 3] = np.x + m.localOffset.x;
      offsets[i * 3 + 1] = np.y + m.localOffset.y;
      offsets[i * 3 + 2] = np.z + m.localOffset.z;
      colors[i * 3] = m.color.r;
      colors[i * 3 + 1] = m.color.g;
      colors[i * 3 + 2] = m.color.b;
      sizes[i] = m.baseSize;
      aspects[i] = m.aspect;
      angles[i] = m.angle;
      alphas[i] = m.isHalo ? 0.12 : 0.72;
    }

    this.splatOffsetAttr = new THREE.InstancedBufferAttribute(offsets, 3);
    this.splatColorAttr = new THREE.InstancedBufferAttribute(colors, 3);
    this.splatSizeAttr = new THREE.InstancedBufferAttribute(sizes, 1);
    this.splatAlphaAttr = new THREE.InstancedBufferAttribute(alphas, 1);

    instGeo.setAttribute('aOffset', this.splatOffsetAttr);
    instGeo.setAttribute('aColor', this.splatColorAttr);
    instGeo.setAttribute('aSize', this.splatSizeAttr);
    instGeo.setAttribute('aAspect', new THREE.InstancedBufferAttribute(aspects, 1));
    instGeo.setAttribute('aAngle', new THREE.InstancedBufferAttribute(angles, 1));
    instGeo.setAttribute('aAlpha', this.splatAlphaAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: SPLAT_VERTEX_SHADER,
      fragmentShader: SPLAT_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.splatMesh = new THREE.Mesh(instGeo, mat);
    this.splatMesh.frustumCulled = false;
    this.scene.add(this.splatMesh);

    // Custom shader glowing star anchor dots — fade cleanly to 0 when a book/stack reveals its cover
    if (this.anchorDots) {
      this.scene.remove(this.anchorDots);
      this.anchorDots.geometry.dispose();
      this.anchorDots.material.dispose();
    }
    const dotPos = new Float32Array(this.nodes.length * 3);
    const dotCol = new Float32Array(this.nodes.length * 3);
    const dotAlpha = new Float32Array(this.nodes.length);
    const dotSize = new Float32Array(this.nodes.length);
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      dotPos[i * 3] = n.pos.x;
      dotPos[i * 3 + 1] = n.pos.y;
      dotPos[i * 3 + 2] = n.pos.z;
      const c = new THREE.Color(n.isUnread ? '#9CB4D8' : n.palette[1] || n.palette[0] || '#F5EFE2');
      c.lerp(new THREE.Color('#FFF8EC'), 0.62);
      dotCol[i * 3] = c.r;
      dotCol[i * 3 + 1] = c.g;
      dotCol[i * 3 + 2] = c.b;
      dotAlpha[i] = 1.0;
      dotSize[i] = n.kind === 'stack' ? 3.8 : n.isMystery ? 3.2 : 2.6;
    }
    this.anchorDotPosAttr = new THREE.BufferAttribute(dotPos, 3);
    this.anchorDotColorAttr = new THREE.BufferAttribute(dotCol, 3);
    this.anchorDotAlphaAttr = new THREE.BufferAttribute(dotAlpha, 1);
    this.anchorDotSizeAttr = new THREE.BufferAttribute(dotSize, 1);
    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute('position', this.anchorDotPosAttr);
    dotGeo.setAttribute('aColor', this.anchorDotColorAttr);
    dotGeo.setAttribute('aAlpha', this.anchorDotAlphaAttr);
    dotGeo.setAttribute('aSize', this.anchorDotSizeAttr);
    const dotMat = new THREE.ShaderMaterial({
      vertexShader: DOT_VERTEX_SHADER,
      fragmentShader: DOT_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.anchorDots = new THREE.Points(dotGeo, dotMat);
    this.anchorDots.frustumCulled = false;
    this.scene.add(this.anchorDots);
  }

  private rebuildStardust() {
    if (this.stardustHeroPoints) {
      this.scene.remove(this.stardustHeroPoints);
      this.stardustHeroPoints.material.dispose();
      this.stardustHeroPoints = null;
    }
    if (this.stardustPoints) {
      this.scene.remove(this.stardustPoints);
      this.stardustPoints.geometry.dispose();
      this.stardustPoints.material.dispose();
    }
    if (this.stardustNodeTex) {
      this.stardustNodeTex.dispose();
    }

    const nodeCount = Math.max(1, this.nodes.length);
    this.stardustTexWidth = 1;
    while (this.stardustTexWidth < nodeCount) this.stardustTexWidth *= 2;
    this.stardustNodeData = new Float32Array(this.stardustTexWidth * 4 * 4);
    this.stardustNodeTex = new THREE.DataTexture(
      this.stardustNodeData,
      this.stardustTexWidth,
      4,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    this.stardustNodeTex.magFilter = THREE.NearestFilter;
    this.stardustNodeTex.minFilter = THREE.NearestFilter;
    this.stardustNodeTex.flipY = false;
    this.stardustNodeTex.generateMipmaps = false;

    const total = this.nodes.length * STARDUST_COUNT;
    const dummyPos = new Float32Array(total * 3);
    const nodeIdxAttr = new Float32Array(total);
    const targetXYAttr = new Float32Array(total * 2);
    const cloudOffAttr = new Float32Array(total * 3);
    const colorAttr = new Float32Array(total * 3);
    const swirlAttr = new Float32Array(total * 3);
    const weightAttr = new Float32Array(total);

    for (let nIdx = 0; nIdx < this.nodes.length; nIdx++) {
      const node = this.nodes[nIdx];
      node.stardustSlot = nIdx;
      const rng = mulberry32(node.seedHash + 3313);
      const base = nIdx * STARDUST_COUNT;

      for (let row = 0; row < STARDUST_ROWS; row++) {
        for (let col = 0; col < STARDUST_COLS; col++) {
          const k = row * STARDUST_COLS + col;
          const p = base + k;
          nodeIdxAttr[p] = nIdx;

          // Target pixel location on 3.2 x 4.8 cover face
          const u = (col + 0.5) / STARDUST_COLS - 0.5;
          const v = 0.5 - (row + 0.5) / STARDUST_ROWS;
          targetXYAttr[p * 2] = u * 3.16;
          targetXYAttr[p * 2 + 1] = v * 4.74;

          // Swirling 3D stardust orbital cloud around central anchor node
          const theta = rng() * Math.PI * 2;
          const phi = Math.acos(2 * rng() - 1);
          const rad = node.kind === 'stack' ? 0.9 + rng() * 3.1 : 0.45 + Math.pow(rng(), 0.72) * 2.25;
          cloudOffAttr[p * 3] = rad * Math.sin(phi) * Math.cos(theta);
          cloudOffAttr[p * 3 + 1] = rad * Math.sin(phi) * Math.sin(theta) * 0.82;
          cloudOffAttr[p * 3 + 2] = rad * Math.cos(phi);

          swirlAttr[p * 3] = rng(); // staggered morph delay
          swirlAttr[p * 3 + 1] = (0.14 + rng() * 0.24) * (k % 2 === 0 ? 1 : -1);
          swirlAttr[p * 3 + 2] = 0.6 + rng() * 0.9; // size variance

          if (node.stardustSample) {
            colorAttr[p * 3] = node.stardustSample.colors[k * 3];
            colorAttr[p * 3 + 1] = node.stardustSample.colors[k * 3 + 1];
            colorAttr[p * 3 + 2] = node.stardustSample.colors[k * 3 + 2];
            weightAttr[p] = node.stardustSample.weights[k];
          } else {
            colorAttr[p * 3] = 0.7;
            colorAttr[p * 3 + 1] = 0.65;
            colorAttr[p * 3 + 2] = 0.55;
            weightAttr[p] = 1.0;
          }
        }
      }
    }

    this.stardustColorAttr = new THREE.BufferAttribute(colorAttr, 3);
    this.stardustWeightAttr = new THREE.BufferAttribute(weightAttr, 1);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(dummyPos, 3));
    geo.setAttribute('aNodeIndex', new THREE.BufferAttribute(nodeIdxAttr, 1));
    geo.setAttribute('aTargetXY', new THREE.BufferAttribute(targetXYAttr, 2));
    geo.setAttribute('aCloudOffset', new THREE.BufferAttribute(cloudOffAttr, 3));
    geo.setAttribute('aColor', this.stardustColorAttr);
    geo.setAttribute('aSwirl', new THREE.BufferAttribute(swirlAttr, 3));
    geo.setAttribute('aWeight', this.stardustWeightAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: STARDUST_VERTEX_SHADER,
      fragmentShader: STARDUST_FRAGMENT_SHADER,
      uniforms: {
        uNodeTex: { value: this.stardustNodeTex },
        uTexWidth: { value: this.stardustTexWidth },
        uTime: { value: 0 },
        uHeroIndex: { value: -1 },
        uOnlyHero: { value: 0.0 },
        uReducedParticles: { value: 0.0 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.stardustPoints = new THREE.Points(geo, mat);
    this.stardustPoints.frustumCulled = false;
    // Base pass renders strictly BELOW revealed covers (20..301) so NO background node's stardust can bleed through!
    this.stardustPoints.renderOrder = 12;
    this.scene.add(this.stardustPoints);

    // Lightweight second pass sharing the exact same BufferGeometry strictly for the focused hero during assembly/border swarm
    const heroMat = mat.clone();
    heroMat.uniforms = {
      uNodeTex: { value: this.stardustNodeTex },
      uTexWidth: { value: this.stardustTexWidth },
      uTime: { value: 0 },
      uHeroIndex: { value: -1 },
      uOnlyHero: { value: 1.0 },
      uReducedParticles: { value: 0.0 },
    };
    heroMat.depthTest = false;
    this.stardustHeroPoints = new THREE.Points(geo, heroMat);
    this.stardustHeroPoints.frustumCulled = false;
    this.stardustHeroPoints.renderOrder = 305;
    this.scene.add(this.stardustHeroPoints);
  }

  private writeNodeStardustColors(node: SceneNode) {
    if (!this.stardustColorAttr || !this.stardustWeightAttr || !node.stardustSample) return;
    if (node.stardustSlot < 0 || node.stardustSlot >= this.nodes.length) return;
    const base = node.stardustSlot * STARDUST_COUNT;
    const cArr = this.stardustColorAttr.array as Float32Array;
    const wArr = this.stardustWeightAttr.array as Float32Array;
    if (base + STARDUST_COUNT > wArr.length) return;
    for (let k = 0; k < STARDUST_COUNT; k++) {
      cArr[(base + k) * 3] = node.stardustSample.colors[k * 3];
      cArr[(base + k) * 3 + 1] = node.stardustSample.colors[k * 3 + 1];
      cArr[(base + k) * 3 + 2] = node.stardustSample.colors[k * 3 + 2];
      wArr[base + k] = node.stardustSample.weights[k];
    }
    this.stardustColorAttr.needsUpdate = true;
    this.stardustWeightAttr.needsUpdate = true;
  }

  public triggerCoverDissolve(bookId: string) {
    const key = `book:${bookId}`;
    const node = this.nodes.find((n) => n.key === key);
    if (node) {
      node.dissolveTimer = 1.9;
    }
  }

  private rebuildProximityMesh() {
    if (this.meshLines) {
      this.scene.remove(this.meshLines);
      this.meshLines.geometry.dispose();
      this.meshLines.material.dispose();
    }

    const k = 3;
    const edgeSet = new Set<string>();
    const edges: Array<[number, number]> = [];
    const maxEdgeDist = 23.0;

    for (let i = 0; i < this.nodes.length; i++) {
      const pi = this.nodes[i].targetPos;
      const dists: Array<{ j: number; d: number }> = [];
      for (let j = 0; j < this.nodes.length; j++) {
        if (i === j) continue;
        const d = pi.distanceTo(this.nodes[j].targetPos);
        if (d <= maxEdgeDist) dists.push({ j, d });
      }
      dists.sort((a, b) => a.d - b.d);
      for (let m = 0; m < Math.min(k, dists.length); m++) {
        const j = dists[m].j;
        const a = Math.min(i, j);
        const b = Math.max(i, j);
        const key = `${a}:${b}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push([a, b]);
        }
      }
    }

    this.meshEdges = edges;
    const vertCount = edges.length * 2;
    const positions = new Float32Array(vertCount * 3);
    const colors = new Float32Array(vertCount * 3);
    const alphas = new Float32Array(vertCount);

    this.meshPosAttr = new THREE.BufferAttribute(positions, 3);
    this.meshColorAttr = new THREE.BufferAttribute(colors, 3);
    this.meshAlphaAttr = new THREE.BufferAttribute(alphas, 1);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.meshPosAttr);
    geo.setAttribute('aColor', this.meshColorAttr);
    geo.setAttribute('aAlpha', this.meshAlphaAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: MESH_VERTEX_SHADER,
      fragmentShader: MESH_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.meshLines = new THREE.LineSegments(geo, mat);
    this.meshLines.frustumCulled = false;
    this.scene.add(this.meshLines);
  }

  public setLayoutMode(mode: LayoutMode) {
    if (this.layoutMode === mode) return;
    this.layoutMode = mode;
    for (const node of this.nodes) {
      node.startPos.copy(node.pos);
      node.targetPos.copy(node.layouts[mode]);
    }
    this.layoutLerpT = 0;
    // Highlight matching ring on hero black hole intro
    this.jarvisHitRings.forEach((h, i) => {
      const r = this.jarvisRings[i];
      if (r) r.material.uniforms.uSelected.value = h.mode === mode ? 1 : 0;
    });
    if (this.introState !== 'done') {
      this.syncIgnitionDestinations();
    }
    this.rebuildProximityMesh();
    this.recomputeKNearest();
    this.emitFocusInfo();
  }

  public setKNeighbors(k: number) {
    this.kNeighbors = Math.max(1, Math.min(14, Math.round(k)));
    this.recomputeKNearest();
    this.emitFocusInfo();
  }

  private recomputeKNearest() {
    this.kNeighborSet.clear();
    if (this.focusedNodeIndex === null || !this.nodes[this.focusedNodeIndex]) {
      this.focusSphereRadius = 8;
      return;
    }
    const anchor = this.nodes[this.focusedNodeIndex];
    const dists: Array<{ idx: number; d: number }> = [];
    for (let i = 0; i < this.nodes.length; i++) {
      if (i === this.focusedNodeIndex) continue;
      dists.push({ idx: i, d: this.nodes[i].targetPos.distanceTo(anchor.targetPos) });
    }
    dists.sort((a, b) => a.d - b.d);
    const chosen = dists.slice(0, this.kNeighbors);
    for (const item of chosen) {
      this.kNeighborSet.add(item.idx);
    }
    const farthest = chosen.length > 0 ? chosen[chosen.length - 1].d : 7;
    this.focusSphereRadius = Math.max(6.5, farthest + 1.4);
  }

  public setSearchMatches(keys: Set<string> | null) {
    this.matchedKeys = keys;
  }

  public setSelectedEntity(entity: SelectedEntity) {
    if (!entity) {
      this.selectedNodeIndex = null;
      this.inspectorOpen = false;
      return;
    }
    const key = `${entity.kind}:${entity.id}`;
    const idx = this.nodes.findIndex((n) => n.key === key);
    this.selectedNodeIndex = idx >= 0 ? idx : null;
    this.inspectorOpen = idx >= 0;
  }

  public focusEntity(kind: 'book' | 'stack', id: string, openOffset = true) {
    const key = `${kind}:${id}`;
    const idx = this.nodes.findIndex((n) => n.key === key);
    if (idx < 0) return;
    this.focusedNodeIndex = idx;
    this.recomputeKNearest();
    const p = this.nodes[idx].targetPos;
    if (openOffset) {
      const dir = this.camera.position.clone().sub(this.controls.target).normalize();
      if (dir.lengthSq() < 0.01) dir.set(0, 0.12, 1).normalize();
      const dist = Math.max(18, this.focusSphereRadius * 2.15);
      // Compute exact world-space horizontal shift so the focused book centers in the area NOT covered by the side panel
      let shiftRight = 0;
      if (this.inspectorOpen) {
        const vw = Math.max(this.container.clientWidth, 1);
        const panelFrac = Math.min(0.48, this.inspectorWidthPx / vw);
        const visHeight = 2 * Math.tan(THREE.MathUtils.degToRad(this.baseFov * 0.5)) * dist;
        const visWidth = visHeight * this.camera.aspect;
        shiftRight = visWidth * (panelFrac * 0.5);
      }
      const rightOffset = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).multiplyScalar(shiftRight);
      this.camGoalTarget = p.clone().add(rightOffset);
      this.camGoalPos = this.camGoalTarget.clone().addScaledVector(dir, dist);
    }
    this.emitFocusInfo();
  }

  public resetView() {
    this.focusedNodeIndex = null;
    this.selectedNodeIndex = null;
    this.kNeighborSet.clear();
    this.camGoalTarget = new THREE.Vector3(0, 0, 0);
    this.camGoalPos = DEFAULT_CAMERA_POS.clone();
    this.emitFocusInfo();
  }

  private emitFocusInfo() {
    if (this.focusedNodeIndex === null || !this.nodes[this.focusedNodeIndex]) {
      this.callbacks.onFocusChange(null);
      return;
    }
    const anchor = this.nodes[this.focusedNodeIndex];
    this.callbacks.onFocusChange({ kind: anchor.kind, id: anchor.id, nearbyCount: this.kNeighborSet.size + 1 });
  }

  private bindEvents() {
    const el = this.renderer.domElement;
    el.addEventListener('pointermove', this.onPointerMove);
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('dblclick', this.onDoubleClick);
    el.addEventListener('pointerleave', this.onPointerLeave);
  }

  private onPointerMove = (e: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerScreen.x = e.clientX - rect.left;
    this.pointerScreen.y = e.clientY - rect.top;
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    // Hide hover tooltip during intro, show pointer over clickable black hole core OR layout selector rings
    if (this.introState === 'brain') {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      let overInteractive = false;
      if (this.blackHoleCore && this.raycaster.intersectObject(this.blackHoleCore, false).length > 0) {
        overInteractive = true;
      } else {
        for (const hr of this.jarvisHitRings) {
          if (this.raycaster.intersectObject(hr.mesh, false).length > 0) {
            overInteractive = true;
            break;
          }
        }
      }
      this.renderer.domElement.style.cursor = overInteractive ? 'pointer' : 'grab';
      this.callbacks.onHover(null);
      return;
    }
    const hitIdx = this.pickNode();
    if (hitIdx !== null && hitIdx !== this.lastHoverSoundIdx) {
      this.ambientAudio.playHoverTick();
    }
    this.lastHoverSoundIdx = hitIdx;
    this.hoveredNodeIndex = hitIdx;

    // Update subtle cursor wake world point on camera-facing plane through controls target
    if (!this.pointerDragging && this.introState === 'done' && !this.reducedMotion) {
      this.camForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();
      this.cursorPlane.setFromNormalAndCoplanarPoint(this.camForward, this.controls.target);
      this.raycaster.setFromCamera(this.pointer, this.camera);
      if (this.raycaster.ray.intersectPlane(this.cursorPlane, this.cursorIntersect)) {
        if (!this.cursorWorldPoint) this.cursorWorldPoint = new THREE.Vector3();
        this.cursorWorldPoint.copy(this.cursorIntersect);
        this.cursorWakeEnergy = 1.0;
      }
    }

    this.renderer.domElement.style.cursor = hitIdx !== null ? 'pointer' : 'grab';
    if (hitIdx !== null && hitIdx !== this.selectedNodeIndex) {
      const n = this.nodes[hitIdx];
      this.callbacks.onHover({
        kind: n.kind,
        id: n.id,
        title: n.title,
        subtitle: n.subtitle,
        badge: n.badge,
        x: e.clientX,
        y: e.clientY,
        color: n.palette[0] || '#D4A359',
      });
    } else {
      this.callbacks.onHover(null);
    }
  };

  private onPointerLeave = () => {
    this.hoveredNodeIndex = null;
    this.lastHoverSoundIdx = null;
    this.cursorWakeEnergy = 0;
    this.callbacks.onHover(null);
  };

  private onPointerDown = (e: PointerEvent) => {
    this.pointerDownPos.x = e.clientX;
    this.pointerDownPos.y = e.clientY;
  };

  private onPointerUp = (e: PointerEvent) => {
    const moveDist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (moveDist > 6) return; // Ignore orbit drags

    // During live explosion playback (when not scrubbing), any click skips immediately to the settled state
    if (this.introState === 'exploding' && !this.scrubActive) {
      this.skipIgnition();
      return;
    }

    if (this.introState === 'brain') {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      if (this.blackHoleCore && this.raycaster.intersectObject(this.blackHoleCore, false).length > 0) {
        this.explodeIntro();
        return;
      }
      for (const hr of this.jarvisHitRings) {
        if (this.raycaster.intersectObject(hr.mesh, false).length > 0) {
          this.setLayoutMode(hr.mode);
          this.callbacks.onLayoutChange?.(hr.mode);
          return;
        }
      }
      return;
    }
    if (this.introState !== 'done') return;

    const hitIdx = this.pickNode();
    if (hitIdx === null) return;
    const node = this.nodes[hitIdx];
    const alreadyFocused = this.focusedNodeIndex === hitIdx;
    const coverVisible = node.coverAlpha > 0.45;

    if (alreadyFocused || coverVisible) {
      // Clicking an unfolded cover or the already-anchored node opens the Inspector Drawer & centers hero nicely
      this.selectedNodeIndex = hitIdx;
      this.inspectorOpen = true;
      this.focusEntity(node.kind, node.id, true);
      this.callbacks.onHover(null);
      this.callbacks.onSelect({ kind: node.kind, id: node.id });
    } else {
      // First click anchors focus and unfolds covers around it
      this.focusEntity(node.kind, node.id, true);
    }
  };

  private onDoubleClick = () => {
    // Hide hover tooltip during intro, show pointer over clickable black hole core OR layout selector rings
    if (this.introState === 'brain') {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      let overInteractive = false;
      if (this.blackHoleCore && this.raycaster.intersectObject(this.blackHoleCore, false).length > 0) {
        overInteractive = true;
      } else {
        for (const hr of this.jarvisHitRings) {
          if (this.raycaster.intersectObject(hr.mesh, false).length > 0) {
            overInteractive = true;
            break;
          }
        }
      }
      this.renderer.domElement.style.cursor = overInteractive ? 'pointer' : 'grab';
      this.callbacks.onHover(null);
      return;
    }
    const hitIdx = this.pickNode();
    if (hitIdx === null) {
      this.resetView();
    }
  };

  private pickNode(): number | null {
    // 1. Raycast visible unfolded cover planes first so clicking an exact cover feels crisp
    const visibleCovers = this.nodes
      .map((n, idx) => ({ mesh: n.coverMesh, idx, visible: n.coverGroup.visible && n.coverAlpha > 0.25 }))
      .filter((x) => x.visible);

    if (visibleCovers.length > 0) {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const hits = this.raycaster.intersectObjects(visibleCovers.map((v) => v.mesh), false);
      if (hits.length > 0) {
        const hitMesh = hits[0].object;
        const found = visibleCovers.find((v) => v.mesh === hitMesh);
        if (found) return found.idx;
      }
    }

    // 2. Padded screen-space picking for distant micro-cluster splats
    const width = this.renderer.domElement.clientWidth;
    const height = this.renderer.domElement.clientHeight;
    let bestIdx: number | null = null;
    let bestScore = 30; // 30px generous screen-space pick radius

    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      if (this.matchedKeys && !this.matchedKeys.has(node.key)) continue;
      this.tempVec.copy(node.pos).project(this.camera);
      if (this.tempVec.z < -1 || this.tempVec.z > 1) continue;
      const sx = (this.tempVec.x * 0.5 + 0.5) * width;
      const sy = (-this.tempVec.y * 0.5 + 0.5) * height;
      const d = Math.hypot(sx - this.pointerScreen.x, sy - this.pointerScreen.y);
      const pad = node.kind === 'stack' ? 0.72 : 1.0;
      if (d * pad < bestScore) {
        bestScore = d * pad;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private handleResize() {
    if (this.destroyed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
    this.ignitionPass.uniforms.uAspect.value = width / height;
  }

  private animate = () => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.animate);

    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.elapsed += dt;

    let activeShakeOffset: THREE.Vector3 | null = null;
    let activeShakeRoll = 0;

    // Centered relativistic black hole intro -> volumetric GPGPU explosion
    if (this.introState === 'brain') {
      this.brainGroup.visible = true;
      this.ignitionSystem.group.visible = false;
      this.brainGroup.scale.setScalar(1.0 + Math.sin(this.elapsed * 2.0) * 0.018);

      if (this.blackHoleCore) {
        this.blackHoleCore.visible = true;
        this.blackHoleCore.scale.setScalar(1);
      }
      if (this.photonRing) {
        this.photonRing.visible = true;
        this.photonRing.quaternion.copy(this.camera.quaternion);
        this.photonRing.material.uniforms.uTime.value = this.elapsed;
        this.photonRing.material.uniforms.uOpacity.value = 1.0;
        this.photonRing.material.uniforms.uCharge.value = 0.05 + 0.05 * Math.sin(this.elapsed * 2.1);
      }
      if (this.accretionDisk) {
        this.accretionDisk.visible = true;
        this.accretionDisk.material.uniforms.uTime.value = this.elapsed;
        this.accretionDisk.material.uniforms.uOpacity.value = 1.0;
        this.accretionDisk.material.uniforms.uCharge.value = 0.06 + 0.06 * Math.sin(this.elapsed * 2.4);
        this.accretionDisk.material.uniforms.uSpinSpeed.value = 0;
        this.accretionDisk.material.uniforms.uCameraPos.value.copy(this.camera.position);
      }
      for (const r of this.jarvisRings) {
        r.visible = true;
        r.material.uniforms.uTime.value = this.elapsed;
        r.material.uniforms.uOpacity.value = 1.0;
        r.material.uniforms.uCharge.value = 0.04 + 0.04 * Math.sin(this.elapsed * 2.0);
        r.rotation.z += dt * (r.material.uniforms.uSpeed.value as number) * 0.42;
      }
      for (const n of this.nodes) {
        const orb = this.orbitMeta.get(n.key);
        if (orb) {
          if (!this.reducedMotion) orb.angle += orb.speed * dt;
          this.tempVec.set(
            Math.cos(orb.angle) * orb.radius,
            orb.yOff + Math.sin(this.elapsed * 0.8 + orb.angle) * 0.25,
            Math.sin(orb.angle) * orb.radius
          );
          this.tempVec.applyAxisAngle(this.orbitTiltAxis, 0.36);
          n.pos.lerp(this.tempVec, 1 - Math.exp(-dt * 5));
          this.brainPosMap.set(n.key, n.pos.clone());
        }
      }

      // Project black hole center to UV space for screen-space gravitational lensing
      this.tempVec.set(0, 0, 0).project(this.camera);
      this.ignitionPass.uniforms.uBlackHoleUv.value.set(this.tempVec.x * 0.5 + 0.5, this.tempVec.y * 0.5 + 0.5);
      this.ignitionPass.uniforms.uLensStrength.value = 0.092;
      this.ignitionPass.uniforms.uLensRadius.value = 0.088;
      this.ignitionPass.uniforms.uRefractStrength.value = 0;
      this.ignitionPass.uniforms.uChromaAmount.value = 0;
      this.ignitionPass.uniforms.uFlashAmount.value = 0;
      this.ignitionPass.uniforms.uDimAmount.value = 0;
      this.coreLight.intensity = 28;
      this.bloomPass.strength = 0.28 + Math.sin(this.elapsed * 1.9) * 0.03;
      (this.ambientPoints.material as THREE.PointsMaterial).opacity = 0.30;
    } else if (this.introState === 'exploding') {
      if (this.reducedMotion && !this.scrubActive) {
        // Accessible prefers-reduced-motion: short gentle crossfade, zero flash/shake/refraction
        this.reducedFadeT = Math.min(1, this.reducedFadeT + dt / 0.45);
        const fade = this.reducedFadeT * this.reducedFadeT * (3 - 2 * this.reducedFadeT);
        this.brainGroup.visible = fade < 0.98;
        this.ignitionSystem.group.visible = false;
        if (this.accretionDisk) this.accretionDisk.material.uniforms.uOpacity.value = 1 - fade;
        if (this.photonRing) this.photonRing.material.uniforms.uOpacity.value = 1 - fade;
        for (const r of this.jarvisRings) r.material.uniforms.uOpacity.value = 1 - fade;
        for (const n of this.nodes) {
          const bp = this.brainPosMap.get(n.key) || n.targetPos;
          n.pos.lerpVectors(bp, n.layouts[this.layoutMode], fade);
        }
        this.ignitionPass.uniforms.uLensStrength.value = 0.08 * (1 - fade);
        this.ignitionPass.uniforms.uRefractStrength.value = 0;
        this.ignitionPass.uniforms.uChromaAmount.value = 0;
        this.ignitionPass.uniforms.uFlashAmount.value = 0;
        this.ignitionPass.uniforms.uDimAmount.value = 0;
        this.coreLight.intensity = 14;
        if (fade >= 1) {
          this.introState = 'done';
          this.brainGroup.visible = false;
          this.callbacks.onIntroComplete?.();
        }
      } else {
        // Live or scrubbed volumetric GPGPU ignition timeline (0.00 -> 2.40 s)
        if (!this.scrubActive) {
          this.explodeTime = Math.min(IGNITION_DURATION, this.explodeTime + dt);
        } else {
          this.explodeTime = this.scrubTime;
        }
        const t = this.explodeTime;
        const aspect = Math.max(this.container.clientWidth, 1) / Math.max(this.container.clientHeight, 1);
        const st = this.ignitionSystem.advanceTo(t, this.camera, aspect);

        // Update black hole & rings smoothly during Implosion/Hold; vanish strictly after detonation
        this.brainGroup.visible = t < 0.55;
        this.brainGroup.scale.setScalar(1);
        if (this.blackHoleCore) {
          this.blackHoleCore.visible = st.coreScale > 0.02;
          this.blackHoleCore.scale.setScalar(Math.max(0.01, st.coreScale));
        }
        if (this.photonRing) {
          this.photonRing.visible = st.diskOpacity > 0.01;
          this.photonRing.quaternion.copy(this.camera.quaternion);
          this.photonRing.scale.setScalar(Math.max(0.1, st.coreScale));
          this.photonRing.material.uniforms.uTime.value = this.elapsed;
          this.photonRing.material.uniforms.uOpacity.value = st.diskOpacity;
          this.photonRing.material.uniforms.uCharge.value = st.diskCharge;
        }
        if (this.accretionDisk) {
          this.accretionDisk.visible = st.diskOpacity > 0.01;
          this.accretionDisk.scale.setScalar(Math.max(0.18, 0.35 + st.coreScale * 0.65));
          this.accretionDisk.material.uniforms.uTime.value = this.elapsed;
          this.accretionDisk.material.uniforms.uOpacity.value = st.diskOpacity;
          this.accretionDisk.material.uniforms.uCharge.value = st.diskCharge;
          this.accretionDisk.material.uniforms.uSpinSpeed.value = st.diskSpinSpeed;
          this.accretionDisk.material.uniforms.uCameraPos.value.copy(this.camera.position);
        }
        for (const r of this.jarvisRings) {
          r.visible = st.ringIntactOpacity > 0.01;
          r.material.uniforms.uTime.value = this.elapsed;
          r.material.uniforms.uOpacity.value = st.ringIntactOpacity;
          r.material.uniforms.uCharge.value = st.diskCharge;
          r.rotation.z += dt * (r.material.uniforms.uSpeed.value as number) * (1 + st.diskSpinSpeed * 2.2);
        }

        // Sync final node anchors so splats fade in seamlessly at exact settled coords (zero pop)
        for (const n of this.nodes) {
          n.pos.copy(n.layouts[this.layoutMode]);
        }

        // Post-processing uniforms
        this.tempVec.set(0, 0, 0).project(this.camera);
        this.ignitionPass.uniforms.uTime.value = t;
        this.ignitionPass.uniforms.uBlackHoleUv.value.set(this.tempVec.x * 0.5 + 0.5, this.tempVec.y * 0.5 + 0.5);
        this.ignitionPass.uniforms.uLensStrength.value = st.lensStrength;
        this.ignitionPass.uniforms.uLensRadius.value = st.lensRadius;
        this.ignitionPass.uniforms.uRefractStrength.value = st.refractStrength;
        this.ignitionPass.uniforms.uChromaAmount.value = st.chromaAmount;
        this.ignitionPass.uniforms.uFlashAmount.value = st.flashAmount;
        this.ignitionPass.uniforms.uDimAmount.value = st.dimAmount;

        this.coreLight.intensity = st.coreLightIntensity;
        this.bloomPass.strength = 0.27 + st.bloomBoost;

        // Trauma shake & brief FOV punch
        this.camera.fov = this.baseFov + st.fovOffset;
        this.camera.updateProjectionMatrix();
        activeShakeOffset = st.shakeOffset;
        activeShakeRoll = st.shakeRoll;

        // Store handoff weight on material loop via this.explodeTime
        (this.ambientPoints.material as THREE.PointsMaterial).opacity = 0.30 + st.handoffWeight * 0.32;
        this.callbacks.onIgnitionTick?.(t, getIgnitionPhase(t).label);

        if (!this.scrubActive && t >= IGNITION_DURATION) {
          this.introState = 'done';
          this.brainGroup.visible = false;
          this.ignitionSystem.group.visible = false;
          this.ignitionPass.uniforms.uLensStrength.value = 0;
          this.ignitionPass.uniforms.uRefractStrength.value = 0;
          this.ignitionPass.uniforms.uChromaAmount.value = 0;
          this.ignitionPass.uniforms.uFlashAmount.value = 0;
          this.ignitionPass.uniforms.uDimAmount.value = 0;
          this.coreLight.intensity = 10;
          this.bloomPass.strength = 0.27;
          this.camera.fov = this.baseFov;
          this.camera.updateProjectionMatrix();
          this.callbacks.onIntroComplete?.();
        }
      }
    } else if (this.layoutLerpT < 1) {
      this.ignitionPass.uniforms.uLensStrength.value = 0;
      this.ignitionPass.uniforms.uRefractStrength.value = 0;
      this.ignitionPass.uniforms.uChromaAmount.value = 0;
      this.ignitionPass.uniforms.uFlashAmount.value = 0;
      this.ignitionPass.uniforms.uDimAmount.value = 0;
      (this.ambientPoints.material as THREE.PointsMaterial).opacity = this.reducedParticles ? 0.36 : 0.56;
      this.ambientPoints.geometry.setDrawRange(0, this.reducedParticles ? 380 : 1350);
      this.bloomPass.strength = this.reducedParticles ? 0.17 : 0.27;
      this.layoutLerpT = Math.min(1, this.layoutLerpT + (this.reducedMotion ? 1 : dt * 1.15));
      const e = 1 - Math.pow(1 - this.layoutLerpT, 3);
      for (const n of this.nodes) {
        n.pos.lerpVectors(n.startPos, n.targetPos, e);
        n.vel.set(0, 0, 0);
      }
    } else {
      this.ignitionPass.uniforms.uLensStrength.value = 0;
      this.ignitionPass.uniforms.uRefractStrength.value = 0;
      this.ignitionPass.uniforms.uChromaAmount.value = 0;
      this.ignitionPass.uniforms.uFlashAmount.value = 0;
      this.ignitionPass.uniforms.uDimAmount.value = 0;
      (this.ambientPoints.material as THREE.PointsMaterial).opacity = this.reducedParticles ? 0.36 : 0.56;
      this.ambientPoints.geometry.setDrawRange(0, this.reducedParticles ? 380 : 1350);
      this.bloomPass.strength = this.reducedParticles ? 0.17 : 0.27;

      // Section 1: Zero-G bubble-drift soft spring + importance-scaled repulsion + idle float + cursor wake
      const activeHeroIdx =
        this.selectedNodeIndex !== null && this.nodes[this.selectedNodeIndex]
          ? this.selectedNodeIndex
          : this.focusedNodeIndex;
      if (this.reducedMotion) {
        for (const n of this.nodes) {
          n.pos.copy(n.targetPos);
          n.vel.set(0, 0, 0);
        }
      } else {
        this.cursorWakeEnergy *= Math.exp(-dt * 4.2);
        stepBubblePhysics(
          this.nodes,
          dt,
          this.elapsed,
          activeHeroIdx,
          this.hoveredNodeIndex,
          this.pointerDragging ? null : this.cursorWorldPoint,
          this.cursorWakeEnergy
        );
      }
    }

    // Gentle idle orbital drift when unfocused or during brain intro
    if (!this.reducedMotion && ((this.introState === 'brain' && !this.camGoalPos) || (this.focusedNodeIndex === null && !this.camGoalPos))) {
      this.controls.autoRotate = true;
      this.controls.autoRotateSpeed = this.introState === 'brain' ? 0.52 : 0.28;
    } else {
      this.controls.autoRotate = false;
    }

    // Smooth camera glide on click-to-anchor / reset / search warp
    if (this.camGoalPos && this.camGoalTarget) {
      const k = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 4.5);
      this.camera.position.lerp(this.camGoalPos, k);
      this.controls.target.lerp(this.camGoalTarget, k);
      if (this.camera.position.distanceTo(this.camGoalPos) < 0.08) {
        this.camGoalPos = null;
        this.camGoalTarget = null;
      }
    }

    this.controls.update();

    const anchorNode = this.focusedNodeIndex !== null ? this.nodes[this.focusedNodeIndex] : null;
    const heroIndex =
      this.selectedNodeIndex !== null && this.nodes[this.selectedNodeIndex]
        ? this.selectedNodeIndex
        : this.focusedNodeIndex;
    const heroNode = heroIndex !== null ? this.nodes[heroIndex] : null;
    const rInner = this.focusSphereRadius;
    const rOuter = this.focusSphereRadius * 1.35;

    // Camera orthonormal basis for bringing covers forward & fanning overlapping neighbors apart
    this.camRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();
    this.camUp.set(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
    this.camForward.set(0, 0, -1).applyQuaternion(this.camera.quaternion).normalize();

    // Update subtle translucent 3D geodesic sphere & direct K-nearest brass filaments
    if (anchorNode && this.introState === 'done') {
      this.focusSphere.position.copy(anchorNode.pos);
      this.focusSphere.rotation.y += dt * 0.04;
      this.focusSphere.scale.setScalar(this.focusSphereRadius);
      this.focusSphere.material.opacity = 0.045 + Math.sin(this.elapsed * 1.4) * 0.01;

      const kArr = this.kNeighborLinePosAttr.array as Float32Array;
      let seg = 0;
      for (const nIdx of this.kNeighborSet) {
        const nb = this.nodes[nIdx];
        if (!nb) continue;
        kArr[seg * 6] = anchorNode.pos.x;
        kArr[seg * 6 + 1] = anchorNode.pos.y;
        kArr[seg * 6 + 2] = anchorNode.pos.z;
        kArr[seg * 6 + 3] = nb.pos.x;
        kArr[seg * 6 + 4] = nb.pos.y;
        kArr[seg * 6 + 5] = nb.pos.z;
        seg++;
      }
      this.kNeighborLines.geometry.setDrawRange(0, seg * 2);
      this.kNeighborLinePosAttr.needsUpdate = true;
    } else {
      this.focusSphere.material.opacity *= 0.88;
      this.kNeighborLines.geometry.setDrawRange(0, 0);
    }

    // 1. Compute target cover visibility & dimming factors (strict K-nearest neighbors!)
    const revealedIndices: number[] = [];
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      const isHero = i === heroIndex;
      const isMatch = !this.matchedKeys || this.matchedKeys.has(node.key);
      node.targetOpacity = isHero || isMatch ? 1 : 0.12;
      node.currentDim += (node.targetOpacity - node.currentDim) * (1 - Math.exp(-dt * 7));

      let reveal = 0;
      if (isHero) {
        reveal = 1;
      } else if (node.dissolveTimer > 0) {
        node.dissolveTimer = Math.max(0, node.dissolveTimer - dt);
        reveal = node.dissolveTimer > 1.15 ? 1.0 : node.dissolveTimer / 1.15;
      } else if (anchorNode && this.kNeighborSet.has(i)) {
        reveal = 1;
      } else if (!anchorNode && this.matchedKeys && this.matchedKeys.has(node.key) && this.matchedKeys.size <= 5) {
        reveal = 0.92;
      }

      const targetCoverAlpha = reveal * node.currentDim;
      node.coverAlpha += (targetCoverAlpha - node.coverAlpha) * (1 - Math.exp(-dt * (node.dissolveTimer > 0 ? 7.5 : 8.5)));
      // Smoothly drive GPU stardust morph (unmistakable cover-forming assembly before solid fade-in)
      const morphSpeed = this.reducedMotion ? 10 : reveal > node.morphProgress ? 1.45 : 1.45;
      node.morphProgress += (reveal - node.morphProgress) * (1 - Math.exp(-dt * morphSpeed));
      if (node.dissolveTimer > 0 && !isHero && !anchorNode) {
        node.dissolveTimer = Math.max(0, node.dissolveTimer - 0);
      }
      node.targetSpread.set(0, 0, 0);

      if (node.coverAlpha > 0.02) revealedIndices.push(i);
    }

    // 2. Anti-overlap camera-plane fan/spread so neighbors form a breathable halo around the hero cover
    if (heroNode && revealedIndices.length > 1) {
      const neighborPos2D: Array<{ idx: number; x: number; y: number }> = [];
      for (const idx of revealedIndices) {
        if (idx === heroIndex) continue;
        const n = this.nodes[idx];
        this.tempVec.subVectors(n.pos, heroNode.pos);
        let x = this.tempVec.dot(this.camRight);
        let y = this.tempVec.dot(this.camUp);
        const dist2 = Math.hypot(x, y);
        const minHeroClearance = 5.4;
        if (dist2 < minHeroClearance) {
          if (dist2 < 0.05) {
            const ang = (n.seedHash % 360) * (Math.PI / 180);
            x = Math.cos(ang) * 0.1;
            y = Math.sin(ang) * 0.1;
          }
          const scale = (minHeroClearance - Math.max(dist2, 0.05)) / Math.max(dist2, 0.05);
          n.targetSpread.addScaledVector(this.camRight, x * scale);
          n.targetSpread.addScaledVector(this.camUp, y * scale);
          x += x * scale;
          y += y * scale;
        }
        neighborPos2D.push({ idx, x, y });
      }
      // Two light neighbor-vs-neighbor separation passes in camera XY
      const minPairX = 3.85;
      const minPairY = 5.25;
      for (let pass = 0; pass < 2; pass++) {
        for (let a = 0; a < neighborPos2D.length; a++) {
          for (let b = a + 1; b < neighborPos2D.length; b++) {
            const pa = neighborPos2D[a];
            const pb = neighborPos2D[b];
            const dx = pb.x - pa.x;
            const dy = pb.y - pa.y;
            if (Math.abs(dx) < minPairX && Math.abs(dy) < minPairY) {
              const pushX = (minPairX - Math.abs(dx)) * 0.24 * (dx >= 0 ? 1 : -1);
              const pushY = (minPairY - Math.abs(dy)) * 0.16 * (dy >= 0 ? 1 : -1);
              pa.x -= pushX;
              pb.x += pushX;
              pa.y -= pushY;
              pb.y += pushY;
              this.nodes[pa.idx].targetSpread.addScaledVector(this.camRight, -pushX);
              this.nodes[pa.idx].targetSpread.addScaledVector(this.camUp, -pushY);
              this.nodes[pb.idx].targetSpread.addScaledVector(this.camRight, pushX);
              this.nodes[pb.idx].targetSpread.addScaledVector(this.camUp, pushY);
            }
          }
        }
      }
    }

    // 3. Apply eased bring-forward animation, slight 3D editorial rotation, shadow, and renderOrder
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      const isHero = i === heroIndex;
      const isHovered = this.hoveredNodeIndex === i;

      // Linear progress clamped [0,1], then eased with ease-out cubic for silky arrival
      const bringTarget = isHero ? 1 : 0;
      const bringSpeed = this.reducedMotion ? 10 : isHero ? 2.5 : 3.4;
      node.bringProgress += Math.sign(bringTarget - node.bringProgress) * Math.min(Math.abs(bringTarget - node.bringProgress), dt * bringSpeed);
      const heroEase = 1 - Math.pow(1 - node.bringProgress, 3);

      const hoverTarget = isHovered && !isHero ? 1 : 0;
      const hoverSpeed = this.reducedMotion ? 10 : 4.6;
      node.hoverProgress += Math.sign(hoverTarget - node.hoverProgress) * Math.min(Math.abs(hoverTarget - node.hoverProgress), dt * hoverSpeed);
      const hoverEase = 1 - Math.pow(1 - node.hoverProgress, 3);

      const spreadK = this.reducedMotion ? 1 : 1 - Math.exp(-dt * 6.5);
      node.spreadOffset.lerp(node.targetSpread, spreadK);

      if (node.coverAlpha > 0.02) {
        node.coverGroup.visible = true;
        node.coverGroup.position.copy(node.pos).add(node.spreadOffset);

        // Physically pull the hero/selected (or hovered) cover forward toward the camera
        const pullForward = heroEase * 6.2 + hoverEase * 2.0;
        node.coverGroup.position.addScaledVector(this.camForward, -pullForward);

        // Subtle ease-out 3D tilt + gentle cursor parallax tilt (±3.8°) on focused hero cover
        if (isHero && !this.reducedMotion && !this.pointerDragging) {
          const px = Math.max(-1, Math.min(1, this.pointer.x > -2 ? this.pointer.x : 0));
          const py = Math.max(-1, Math.min(1, this.pointer.y > -2 ? this.pointer.y : 0));
          const pk = 1 - Math.exp(-dt * 5.5);
          this.tiltSmoothX += (px * 0.068 - this.tiltSmoothX) * pk;
          this.tiltSmoothY += (py * 0.058 - this.tiltSmoothY) * pk;
        }
        const swayY = !this.reducedMotion && isHero ? Math.sin(this.elapsed * 0.95) * 0.028 : 0;
        const parallaxY = isHero && !this.reducedMotion ? this.tiltSmoothX : 0;
        const parallaxX = isHero && !this.reducedMotion ? -this.tiltSmoothY : 0;
        const rotY = heroEase * (-0.17 + swayY + parallaxY) + (1 - heroEase) * hoverEase * -0.14;
        const rotX = heroEase * (0.055 + parallaxX) + hoverEase * 0.04;
        const rotZ = heroEase * -0.015;
        this.tiltEuler.set(rotX, rotY, rotZ, 'YXZ');
        this.tiltQuat.setFromEuler(this.tiltEuler);
        node.coverGroup.quaternion.copy(this.camera.quaternion).multiply(this.tiltQuat);

        // Optional warm chime once when focused hero crystallizes from stardust
        if (isHero && node.morphProgress >= 0.72 && !node.chimePlayed) {
          node.chimePlayed = true;
          this.ambientAudio.playCrystallizeChime();
        } else if (!isHero && node.morphProgress < 0.25) {
          node.chimePlayed = false;
        }

        const baseScale = 0.48 + 0.52 * node.coverAlpha;
        const scale = baseScale * (0.94 + heroEase * 0.42 + hoverEase * 0.16);
        node.coverGroup.scale.setScalar(scale);

        // Guarantee hero cover always renders cleanly above all overlapping neighbors
        const elevateOnTop = heroEase > 0.12;
        const hoverOnTop = !elevateOnTop && hoverEase > 0.18;
        const baseOrder = elevateOnTop ? 300 : hoverOnTop ? 180 : 20;
        node.coverShadow.renderOrder = baseOrder;
        node.coverMesh.renderOrder = baseOrder + 1;
        node.coverBorder.renderOrder = baseOrder + 2;

        const forceNoDepth = elevateOnTop || hoverOnTop;
        if (node.coverMesh.material.depthTest === forceNoDepth) {
          node.coverMesh.material.depthTest = !forceNoDepth;
          node.coverBorder.material.depthTest = !forceNoDepth;
          node.coverShadow.material.depthTest = !forceNoDepth;
        }
        node.coverMesh.material.depthWrite = !forceNoDepth;

        // Solid cover texture fades cleanly in once the stardust particles have formed its image!
        const coverSolidAlpha = smoothstep(0.58, 0.90, node.morphProgress) * node.coverAlpha;
        const neighborQuiet = heroNode && !isHero && !isHovered ? 0.86 : 1.0;
        node.coverMesh.material.opacity = (node.isUnread ? 0.84 : node.isPlanned ? 0.90 : 1.0) * coverSolidAlpha * neighborQuiet;
        // Calibrated self-illumination: dark covers read vibrantly & fully formed while white titles stay strictly < 1.02 bloom threshold
        node.coverMesh.material.emissiveIntensity = isHero ? 0.58 : isHovered ? 0.42 : 0.22;
        node.coverShadow.material.opacity = (0.28 + heroEase * 0.58 + hoverEase * 0.25) * coverSolidAlpha;

        // Animated status-based SDF border (hide on transparent fanned stack decks)
        node.coverBorder.visible = node.kind !== 'stack';
        node.coverBorder.material.uniforms.uTime.value = this.elapsed;
        node.coverBorder.material.uniforms.uOpacity.value = coverSolidAlpha * neighborQuiet;
        node.coverBorder.material.uniforms.uActive.value = isHero || isHovered ? 1.0 : 0.0;

        // Write live transform & morph state into compact GPU DataTexture for stardust particle shader
        if (this.stardustNodeData && i < this.stardustTexWidth) {
          const w = this.stardustTexWidth;
          const b0 = i * 4;
          const b1 = (w + i) * 4;
          const b2 = (w * 2 + i) * 4;
          const b3 = (w * 3 + i) * 4;
          this.stardustNodeData[b0] = node.coverGroup.position.x;
          this.stardustNodeData[b0 + 1] = node.coverGroup.position.y;
          this.stardustNodeData[b0 + 2] = node.coverGroup.position.z;
          this.stardustNodeData[b0 + 3] = node.morphProgress;

          this.tempVec.set(1, 0, 0).applyQuaternion(node.coverGroup.quaternion);
          this.stardustNodeData[b1] = this.tempVec.x;
          this.stardustNodeData[b1 + 1] = this.tempVec.y;
          this.stardustNodeData[b1 + 2] = this.tempVec.z;
          this.stardustNodeData[b1 + 3] = this.introState === 'brain' ? 0.0 : node.currentDim;

          this.tempVec.set(0, 1, 0).applyQuaternion(node.coverGroup.quaternion);
          this.stardustNodeData[b2] = this.tempVec.x;
          this.stardustNodeData[b2 + 1] = this.tempVec.y;
          this.stardustNodeData[b2 + 2] = this.tempVec.z;
          this.stardustNodeData[b2 + 3] = scale;

          this.tempVec.set(0, 0, 1).applyQuaternion(node.coverGroup.quaternion);
          this.stardustNodeData[b3] = this.tempVec.x;
          this.stardustNodeData[b3 + 1] = this.tempVec.y;
          this.stardustNodeData[b3 + 2] = this.tempVec.z;
          this.stardustNodeData[b3 + 3] = node.dissolveTimer > 0 ? Math.sin((node.dissolveTimer / 1.9) * Math.PI) : 0;
        }
      } else {
        node.coverGroup.visible = false;
        if (this.stardustNodeData && i < this.stardustTexWidth) {
          const w = this.stardustTexWidth;
          const b0 = i * 4;
          const b1 = (w + i) * 4;
          const b2 = (w * 2 + i) * 4;
          const b3 = (w * 3 + i) * 4;
          this.stardustNodeData[b0] = node.pos.x;
          this.stardustNodeData[b0 + 1] = node.pos.y;
          this.stardustNodeData[b0 + 2] = node.pos.z;
          this.stardustNodeData[b0 + 3] = node.morphProgress;
          this.stardustNodeData[b1] = this.camRight.x;
          this.stardustNodeData[b1 + 1] = this.camRight.y;
          this.stardustNodeData[b1 + 2] = this.camRight.z;
          this.stardustNodeData[b1 + 3] = this.introState === 'brain' ? 0.0 : node.currentDim;
          this.stardustNodeData[b2] = this.camUp.x;
          this.stardustNodeData[b2 + 1] = this.camUp.y;
          this.stardustNodeData[b2 + 2] = this.camUp.z;
          this.stardustNodeData[b2 + 3] = 0.94;
          this.stardustNodeData[b3] = -this.camForward.x;
          this.stardustNodeData[b3 + 1] = -this.camForward.y;
          this.stardustNodeData[b3 + 2] = -this.camForward.z;
          this.stardustNodeData[b3 + 3] = 0;
        }
      }
    }

    if (this.stardustNodeTex && this.stardustPoints) {
      this.stardustNodeTex.needsUpdate = true;
      const heroVal = heroIndex !== null ? heroIndex : -1;
      const reducedHome = this.reducedParticles && this.introState === 'done' ? 1.0 : 0.0;
      this.stardustPoints.material.uniforms.uTime.value = this.elapsed;
      this.stardustPoints.material.uniforms.uHeroIndex.value = heroVal;
      this.stardustPoints.material.uniforms.uReducedParticles.value = reducedHome;
      if (this.stardustHeroPoints) {
        this.stardustHeroPoints.material.uniforms.uTime.value = this.elapsed;
        this.stardustHeroPoints.material.uniforms.uHeroIndex.value = heroVal;
        this.stardustHeroPoints.material.uniforms.uReducedParticles.value = reducedHome;
      }
    }

    // Update instanced Gaussian splats
    if (this.splatOffsetAttr && this.splatAlphaAttr && this.splatSizeAttr) {
      const offArr = this.splatOffsetAttr.array as Float32Array;
      const alphaArr = this.splatAlphaAttr.array as Float32Array;
      const sizeArr = this.splatSizeAttr.array as Float32Array;

      for (let i = 0; i < this.splatMeta.length; i++) {
        const m = this.splatMeta[i];
        const node = this.nodes[m.nodeIndex];
        const isHovered = this.hoveredNodeIndex === m.nodeIndex;

        if (!this.reducedMotion && m.orbitSpeed !== 0) {
          const t = this.elapsed * m.orbitSpeed;
          const ox = m.localOffset.x * Math.cos(t) - m.localOffset.z * Math.sin(t);
          const oz = m.localOffset.x * Math.sin(t) + m.localOffset.z * Math.cos(t);
          offArr[i * 3] = node.pos.x + ox;
          offArr[i * 3 + 1] = node.pos.y + m.localOffset.y + Math.sin(t * 1.4) * 0.14;
          offArr[i * 3 + 2] = node.pos.z + oz;
        } else {
          offArr[i * 3] = node.pos.x + m.localOffset.x;
          offArr[i * 3 + 1] = node.pos.y + m.localOffset.y;
          offArr[i * 3 + 2] = node.pos.z + m.localOffset.z;
        }

        // Cross-fade splats out cleanly as covers materialize, and blend seamlessly from ignition particles (zero pop!)
        const splatFade = 1 - smoothstep(0.12, 0.72, node.coverAlpha);
        const lowHome = this.reducedParticles && this.introState === 'done';
        const localSplatIdx = i - node.splatStart;
        // In reduced-particles mode on home screen, thin extra micro-cluster splats & swirling stack knots
        const thinSkip = lowHome && (m.isStack ? (!m.isHalo && localSplatIdx % 4 !== 0) : (!m.isHalo && localSplatIdx > 1));
        const introQuiet = this.introState === 'brain'
          ? 0.055
          : this.introState === 'exploding'
            ? (this.reducedMotion && !this.scrubActive ? smoothstep(0.0, 1.0, this.reducedFadeT) : smoothstep(2.04, IGNITION_DURATION, this.explodeTime))
            : 1.0;
        const baseAlpha = m.isHalo
          ? m.isStack
            ? 0.11
            : node.isUnread
              ? 0.055
              : 0.105
          : m.isStack
            ? 0.25
            : node.isUnread
              ? 0.19
              : node.isMystery
                ? 0.42
                : anchorNode
                  ? 0.26
                  : 0.36;
        alphaArr[i] = thinSkip ? 0 : baseAlpha * (lowHome && m.isHalo ? 0.58 : 1.0) * splatFade * node.currentDim * introQuiet * (isHovered ? 1.25 : 1.0);
        sizeArr[i] = m.baseSize * (lowHome && m.isHalo ? 0.72 : 1.0) * (isHovered ? 1.22 : 1.0) * (1 - node.coverAlpha * 0.35) * (this.introState === 'brain' ? 0.48 : 1.0);
      }

      this.splatOffsetAttr.needsUpdate = true;
      this.splatAlphaAttr.needsUpdate = true;
      this.splatSizeAttr.needsUpdate = true;
    }

    // Update glowing anchor dots — fade each center dot cleanly out when its cover unfolds or is focused
    if (this.anchorDotPosAttr && this.anchorDotAlphaAttr && this.anchorDotSizeAttr) {
      const dArr = this.anchorDotPosAttr.array as Float32Array;
      const aArr = this.anchorDotAlphaAttr.array as Float32Array;
      const sArr = this.anchorDotSizeAttr.array as Float32Array;
      for (let i = 0; i < this.nodes.length; i++) {
        const n = this.nodes[i];
        dArr[i * 3] = n.pos.x;
        dArr[i * 3 + 1] = n.pos.y;
        dArr[i * 3 + 2] = n.pos.z;
        const hideForCover = 1 - smoothstep(0.05, 0.42, n.coverAlpha);
        const isHero = i === heroIndex;
        const dotIntroMult = this.introState === 'brain'
          ? 0.22
          : this.introState === 'exploding'
            ? (this.reducedMotion && !this.scrubActive ? this.reducedFadeT : smoothstep(2.04, IGNITION_DURATION, this.explodeTime))
            : n.isUnread
              ? 0.60
              : 0.92;
        aArr[i] = isHero ? 0 : hideForCover * n.currentDim * dotIntroMult;
        sArr[i] = (this.introState === 'brain' ? 1.15 : n.kind === 'stack' ? 3.6 : n.isMystery ? 3.0 : 2.4) * (this.hoveredNodeIndex === i ? 1.35 : 1.0);
      }
      this.anchorDotPosAttr.needsUpdate = true;
      this.anchorDotAlphaAttr.needsUpdate = true;
      this.anchorDotSizeAttr.needsUpdate = true;
    }

    // Update proximity wireframe mesh
    if (this.meshPosAttr && this.meshColorAttr && this.meshAlphaAttr) {
      const pArr = this.meshPosAttr.array as Float32Array;
      const cArr = this.meshColorAttr.array as Float32Array;
      const aArr = this.meshAlphaAttr.array as Float32Array;

      for (let e = 0; e < this.meshEdges.length; e++) {
        const [ia, ib] = this.meshEdges[e];
        const na = this.nodes[ia];
        const nb = this.nodes[ib];
        const vIdx = e * 6;
        pArr[vIdx] = na.pos.x;
        pArr[vIdx + 1] = na.pos.y;
        pArr[vIdx + 2] = na.pos.z;
        pArr[vIdx + 3] = nb.pos.x;
        pArr[vIdx + 4] = nb.pos.y;
        pArr[vIdx + 5] = nb.pos.z;

        const dim = Math.min(na.currentDim, nb.currentDim);
        // Edge tension brightness: drifting bubbles nudging closer subtly warm their link; stretched links soften
        const restDist = Math.max(0.5, na.targetPos.distanceTo(nb.targetPos));
        const liveDist = na.pos.distanceTo(nb.pos);
        const tension = Math.max(0.68, Math.min(1.42, restDist / Math.max(0.5, liveDist)));
        // Hide wireframe net during intro & explosion; keep subtly dimmed after ignition for readability
        let alpha = 0;
        if (this.introState === 'brain') {
          alpha = 0;
        } else if (this.introState === 'exploding') {
          alpha = (this.reducedMotion && !this.scrubActive ? smoothstep(0.4, 1.0, this.reducedFadeT) : smoothstep(2.08, IGNITION_DURATION, this.explodeTime)) * 0.19 * dim;
          this.tempColor.copy(this.slateEdgeColor);
        } else {
          alpha = (anchorNode ? 0.085 : 0.19) * dim * tension;
          this.tempColor.copy(this.slateEdgeColor);
        }

        if (anchorNode && this.introState === 'done') {
          const da = na.pos.distanceTo(anchorNode.pos);
          const db = nb.pos.distanceTo(anchorNode.pos);
          const near = Math.min(da, db);
          const glow = 1 - smoothstep(rInner * 0.4, rOuter * 1.15, near);
          if (glow > 0.01) {
            this.tempColor.lerp(this.brassColor, glow * 0.85);
            alpha = (0.085 + glow * 0.28) * dim * (0.85 + 0.15 * tension);
          }
        }

        cArr[vIdx] = this.tempColor.r;
        cArr[vIdx + 1] = this.tempColor.g;
        cArr[vIdx + 2] = this.tempColor.b;
        cArr[vIdx + 3] = this.tempColor.r;
        cArr[vIdx + 4] = this.tempColor.g;
        cArr[vIdx + 5] = this.tempColor.b;

        aArr[e * 2] = alpha;
        aArr[e * 2 + 1] = alpha;
      }

      this.meshPosAttr.needsUpdate = true;
      this.meshColorAttr.needsUpdate = true;
      this.meshAlphaAttr.needsUpdate = true;
    }

    // Also ensure ambient starfield resets to full 1350 count on hero intro
    if (this.introState !== 'done') {
      this.ambientPoints.geometry.setDrawRange(0, 1350);
    }
    this.ambientPoints.rotation.y += this.reducedMotion ? 0 : dt * 0.008;
    // Foreground parallax dust motes gently counter-rotate for rich depth
    this.foregroundDust.visible = this.introState === 'done' && !this.reducedMotion && !this.reducedParticles;
    if (this.foregroundDust.visible) {
      this.foregroundDust.rotation.y -= dt * 0.014;
      this.foregroundDust.rotation.x = Math.sin(this.elapsed * 0.11) * 0.03;
    }
    // Traveling synaptic light packets along proximity & K-nearest edges
    this.edgePulses.update(
      dt,
      this.introState === 'done' && !this.reducedMotion,
      this.reducedParticles,
      this.nodes,
      this.meshEdges,
      this.focusedNodeIndex,
      this.kNeighborSet
    );
    this.nebulaDome.material.uniforms.uTime.value = this.elapsed;
    this.grainPass.uniforms.uTime.value = this.elapsed;
    this.updateBackgroundCosmicEvents(dt);
    // Quiet background meteors & pulsars in reduced-particles mode on home screen
    const quietEvents = this.reducedParticles && this.introState === 'done';
    for (const m of this.meteors) m.line.visible = !quietEvents;
    for (const p of this.pulsars) p.mesh.visible = !quietEvents;

    // Apply non-destructive trauma shake + roll around the live OrbitControls pose
    if (activeShakeOffset && (activeShakeOffset.lengthSq() > 0.00001 || Math.abs(activeShakeRoll) > 0.00001)) {
      const savedPos = this.camera.position.clone();
      const savedQuat = this.camera.quaternion.clone();
      this.camera.position.addScaledVector(this.camRight, activeShakeOffset.x);
      this.camera.position.addScaledVector(this.camUp, activeShakeOffset.y);
      this.camera.rotateZ(activeShakeRoll);
      this.composer.render();
      this.camera.position.copy(savedPos);
      this.camera.quaternion.copy(savedQuat);
    } else {
      this.composer.render();
    }
  };

  public destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener('pointermove', this.onPointerMove);
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('dblclick', this.onDoubleClick);
    el.removeEventListener('pointerleave', this.onPointerLeave);
    this.controls.dispose();
    if (this.anchorDots) {
      this.anchorDots.geometry.dispose();
      this.anchorDots.material.dispose();
    }
    if (this.stardustHeroPoints) {
      this.stardustHeroPoints.material.dispose();
    }
    if (this.stardustPoints) {
      this.stardustPoints.geometry.dispose();
      this.stardustPoints.material.dispose();
    }
    if (this.stardustNodeTex) {
      this.stardustNodeTex.dispose();
    }
    this.nebulaDome.geometry.dispose();
    this.nebulaDome.material.dispose();
    if (this.blackHoleCore) {
      this.blackHoleCore.geometry.dispose();
      this.blackHoleCore.material.dispose();
    }
    if (this.photonRing) {
      this.photonRing.geometry.dispose();
      this.photonRing.material.dispose();
    }
    if (this.accretionDisk) {
      this.accretionDisk.geometry.dispose();
      this.accretionDisk.material.dispose();
    }
    for (const r of this.jarvisRings) {
      r.geometry.dispose();
      r.material.dispose();
    }
    for (const h of this.jarvisHitRings) {
      h.mesh.geometry.dispose();
      h.mesh.material.dispose();
    }
    this.ignitionSystem.dispose();
    this.envMap.dispose();
    this.focusSphere.geometry.dispose();
    this.focusSphere.material.dispose();
    this.kNeighborLines.geometry.dispose();
    this.kNeighborLines.material.dispose();
    this.composer.dispose();
    this.paperPbrMaps.bumpMap.dispose();
    this.paperPbrMaps.roughnessMap.dispose();
    this.asteroidPbrMaps.map.dispose();
    this.asteroidPbrMaps.normalMap.dispose();
    this.asteroidPbrMaps.roughnessMap.dispose();
    this.asteroidPbrMaps.aoMap.dispose();
    for (const ast of this.asteroids) {
      ast.mesh.geometry.dispose();
      (ast.mesh.material as THREE.Material).dispose();
    }
    for (const m of this.meteors) {
      m.line.geometry.dispose();
      m.line.material.dispose();
    }
    for (const p of this.pulsars) {
      p.mesh.geometry.dispose();
      p.mesh.material.dispose();
    }
    this.foregroundDust.geometry.dispose();
    this.foregroundDust.material.dispose();
    this.edgePulses.dispose();
    this.ambientAudio.dispose();
    this.sharedCoverGeo.dispose();
    this.sharedShadowGeo.dispose();
    this.sharedBorderGeo.dispose();
    this.dotTexture.dispose();
    this.shadowTexture.dispose();
    this.renderer.dispose();
    if (el.parentNode) el.parentNode.removeChild(el);
  }
}
