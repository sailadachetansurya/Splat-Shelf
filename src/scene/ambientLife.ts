import * as THREE from 'three';

export interface BubbleNodeState {
  pos: THREE.Vector3;
  targetPos: THREE.Vector3;
  vel: THREE.Vector3;
  kind: 'book' | 'stack';
  isUnread: boolean;
  isPlanned: boolean;
  seedHash: number;
}

export const BUBBLE_PHYSICS_DEFAULTS = {
  kHome: 2.4,
  kRepel: 6.0,
  padding: 0.8,
  damping: 3.6,
  floatAmp: 0.28,
  maxOffset: 3.2,
  cursorWakeRadius: 7.5,
  cursorWakeStrength: 10.5,
};

// Module-level scratch vectors so per-frame physics performs ZERO allocations
const _diff = new THREE.Vector3();
const _toWake = new THREE.Vector3();
const _accX = new Float32Array(512);
const _accY = new Float32Array(512);
const _accZ = new Float32Array(512);
const _radii = new Float32Array(512);

export function getBubbleRadius(node: BubbleNodeState, isHeroOrHovered: boolean): number {
  if (isHeroOrHovered) return 3.8;
  if (node.kind === 'stack') return 2.6;
  if (node.isUnread || node.isPlanned) return 1.35;
  return 1.7;
}

/**
 * Steps zero-G bubble-drift spring + importance-scaled repulsion + seeded idle float + cursor wake.
 * Mutates only `node.pos` and `node.vel`. Leaves `node.targetPos` strictly immutable.
 */
export function stepBubblePhysics(
  nodes: BubbleNodeState[],
  dt: number,
  elapsed: number,
  heroIndex: number | null,
  hoveredIndex: number | null,
  cursorWorldPoint: THREE.Vector3 | null,
  cursorWakeEnergy: number
) {
  const count = nodes.length;
  if (count === 0 || count > _radii.length) return;

  const { kHome, kRepel, padding, damping, floatAmp, maxOffset, cursorWakeRadius, cursorWakeStrength } =
    BUBBLE_PHYSICS_DEFAULTS;

  for (let i = 0; i < count; i++) {
    const n = nodes[i];
    _radii[i] = getBubbleRadius(n, i === heroIndex || i === hoveredIndex);

    // Seeded unique per-node idle float (never pinned in place)
    const s = n.seedHash * 0.00017;
    const freqX = 0.26 + ((n.seedHash & 0x1f) / 31) * 0.28;
    const freqY = 0.24 + (((n.seedHash >> 5) & 0x1f) / 31) * 0.27;
    const freqZ = 0.22 + (((n.seedHash >> 10) & 0x1f) / 31) * 0.25;
    const amp = floatAmp * (0.68 + (((n.seedHash >> 15) & 0x1f) / 31) * 0.64);
    const floatX = Math.sin(elapsed * freqX + s) * amp;
    const floatY = Math.cos(elapsed * freqY + s * 1.37) * amp * 1.08;
    const floatZ = Math.sin(elapsed * freqZ + s * 0.79) * amp * 0.85;

    // 1. Soft home spring pulling toward targetPos + gentle sinusoidal float offset
    _accX[i] = (n.targetPos.x + floatX - n.pos.x) * kHome;
    _accY[i] = (n.targetPos.y + floatY - n.pos.y) * kHome;
    _accZ[i] = (n.targetPos.z + floatZ - n.pos.z) * kHome;
  }

  // 2. Pairwise soft bubble repulsion (smooth push proportional to overlap)
  for (let i = 0; i < count; i++) {
    const na = nodes[i];
    const ra = _radii[i];
    const aLocked = i === heroIndex;
    for (let j = i + 1; j < count; j++) {
      const nb = nodes[j];
      const rb = _radii[j];
      const bLocked = j === heroIndex;
      const minDist = ra + rb + padding;
      const dx = nb.pos.x - na.pos.x;
      const dy = nb.pos.y - na.pos.y;
      const dz = nb.pos.z - na.pos.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq >= minDist * minDist || dSq < 0.00001) continue;

      const dist = Math.sqrt(dSq);
      const overlap = (minDist - dist) / minDist;
      const invD = 1 / dist;
      const force = overlap * kRepel;
      const fx = dx * invD * force;
      const fy = dy * invD * force;
      const fz = dz * invD * force;

      // Focused hero gently parts neighbors without getting shoved around itself
      if (!aLocked) {
        _accX[i] -= fx * (bLocked ? 1.55 : 0.8);
        _accY[i] -= fy * (bLocked ? 1.55 : 0.8);
        _accZ[i] -= fz * (bLocked ? 1.55 : 0.8);
      }
      if (!bLocked) {
        _accX[j] += fx * (aLocked ? 1.55 : 0.8);
        _accY[j] += fy * (aLocked ? 1.55 : 0.8);
        _accZ[j] += fz * (aLocked ? 1.55 : 0.8);
      }
    }
  }

  // 3. Subtle cursor wake repulsion when pointer sweeps over the galaxy (not dragging)
  if (cursorWorldPoint && cursorWakeEnergy > 0.01) {
    const rSq = cursorWakeRadius * cursorWakeRadius;
    for (let i = 0; i < count; i++) {
      if (i === heroIndex) continue;
      const n = nodes[i];
      _toWake.subVectors(n.pos, cursorWorldPoint);
      const dSq = _toWake.lengthSq();
      if (dSq >= rSq || dSq < 0.001) continue;
      const dist = Math.sqrt(dSq);
      const falloff = 1 - dist / cursorWakeRadius;
      const push = falloff * falloff * cursorWakeStrength * cursorWakeEnergy;
      _accX[i] += (_toWake.x / dist) * push;
      _accY[i] += (_toWake.y / dist) * push;
      _accZ[i] += (_toWake.z / dist) * push;
    }
  }

  // 4. Integrate with viscous exponential damping & soft clamp from targetPos
  const dampFactor = Math.exp(-damping * dt);
  for (let i = 0; i < count; i++) {
    const n = nodes[i];
    n.vel.x = (n.vel.x + _accX[i] * dt) * dampFactor;
    n.vel.y = (n.vel.y + _accY[i] * dt) * dampFactor;
    n.vel.z = (n.vel.z + _accZ[i] * dt) * dampFactor;

    n.pos.x += n.vel.x * dt;
    n.pos.y += n.vel.y * dt;
    n.pos.z += n.vel.z * dt;

    // Hard soft-clamp so clusters never drift away from their layout shape
    _diff.subVectors(n.pos, n.targetPos);
    const offLen = _diff.length();
    if (offLen > maxOffset) {
      const pull = maxOffset / offLen;
      n.pos.set(
        n.targetPos.x + _diff.x * pull,
        n.targetPos.y + _diff.y * pull,
        n.targetPos.z + _diff.z * pull
      );
      n.vel.multiplyScalar(0.5);
    }
  }
}

/**
 * Sparse foreground parallax dust motes (~220 specks) orbiting softly between camera and galaxy.
 */
export function createForegroundDustMotes(dotTexture: THREE.Texture): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
  const count = 220;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let seed = 9157 >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const palette = [
    new THREE.Color('#D8E6FF'),
    new THREE.Color('#FFE4BD'),
    new THREE.Color('#A7D2FF'),
  ];
  for (let i = 0; i < count; i++) {
    const r = 14 + rand() * 34;
    const th = rand() * Math.PI * 2;
    const ph = Math.acos(2 * rand() - 1);
    positions[i * 3] = r * Math.sin(ph) * Math.cos(th) * 1.25;
    positions[i * 3 + 1] = r * Math.sin(ph) * Math.sin(th) * 0.72;
    positions[i * 3 + 2] = r * Math.cos(ph) + 12; // biased slightly foreground toward camera
    const c = palette[i % palette.length];
    const b = 0.25 + rand() * 0.42;
    colors[i * 3] = c.r * b;
    colors[i * 3 + 1] = c.g * b;
    colors[i * 3 + 2] = c.b * b;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.78,
    map: dotTexture,
    vertexColors: true,
    transparent: true,
    opacity: 0.24,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.renderOrder = 3;
  return pts;
}

interface PulseSlot {
  active: boolean;
  fromIdx: number;
  toIdx: number;
  t: number;
  speed: number;
  isFocus: boolean;
}

const PULSE_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aSize;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = aColor;
    vAlpha = aAlpha;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * (180.0 / max(-mvPos.z, 1.0)), 1.0, 20.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PULSE_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.01) discard;
    vec2 d = (gl_PointCoord - 0.5) * 2.0;
    float r2 = dot(d, d);
    if (r2 > 1.0) discard;
    float g = exp(-r2 * 6.5) + exp(-r2 * 2.2) * 0.35;
    gl_FragColor = vec4(vColor * g, clamp(g * vAlpha, 0.0, 1.0));
  }
`;

/**
 * Traveling synaptic light packets along proximity edges and K-nearest focus filaments.
 */
export class EdgePulseSystem {
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly maxPulses = 28;
  private slots: PulseSlot[] = [];
  private posAttr: THREE.BufferAttribute;
  private colAttr: THREE.BufferAttribute;
  private alphaAttr: THREE.BufferAttribute;
  private sizeAttr: THREE.BufferAttribute;
  private spawnTimer = 0.2;
  private brassPulse = new THREE.Color('#FFD996');
  private idlePulse = new THREE.Color('#8ABFFF');

  constructor() {
    const pos = new Float32Array(this.maxPulses * 3);
    const col = new Float32Array(this.maxPulses * 3);
    const alpha = new Float32Array(this.maxPulses);
    const size = new Float32Array(this.maxPulses);

    this.posAttr = new THREE.BufferAttribute(pos, 3);
    this.colAttr = new THREE.BufferAttribute(col, 3);
    this.alphaAttr = new THREE.BufferAttribute(alpha, 1);
    this.sizeAttr = new THREE.BufferAttribute(size, 1);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aColor', this.colAttr);
    geo.setAttribute('aAlpha', this.alphaAttr);
    geo.setAttribute('aSize', this.sizeAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: PULSE_VERTEX_SHADER,
      fragmentShader: PULSE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 14;

    for (let i = 0; i < this.maxPulses; i++) {
      this.slots.push({ active: false, fromIdx: 0, toIdx: 0, t: 0, speed: 0.6, isFocus: false });
    }
  }

  public update(
    dt: number,
    active: boolean,
    reducedParticles: boolean,
    nodes: Array<{ pos: THREE.Vector3; currentDim: number }>,
    meshEdges: Array<[number, number]>,
    focusedIdx: number | null,
    kNeighbors: Set<number>
  ) {
    if (!active || nodes.length === 0) {
      this.points.visible = false;
      return;
    }
    this.points.visible = true;

    const maxAllowed = reducedParticles ? 8 : this.maxPulses;
    const activeCount = this.slots.reduce((s, p) => s + (p.active ? 1 : 0), 0);

    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0 && activeCount < maxAllowed) {
      const slot = this.slots.find((p) => !p.active);
      if (slot) {
        if (focusedIdx !== null && kNeighbors.size > 0 && Math.random() < 0.72) {
          const list = Array.from(kNeighbors);
          slot.active = true;
          slot.fromIdx = focusedIdx;
          slot.toIdx = list[Math.floor(Math.random() * list.length)];
          slot.t = 0;
          slot.speed = 0.55 + Math.random() * 0.45;
          slot.isFocus = true;
        } else if (meshEdges.length > 0) {
          const [a, b] = meshEdges[Math.floor(Math.random() * meshEdges.length)];
          const flip = Math.random() > 0.5;
          slot.active = true;
          slot.fromIdx = flip ? b : a;
          slot.toIdx = flip ? a : b;
          slot.t = 0;
          slot.speed = 0.35 + Math.random() * 0.35;
          slot.isFocus = false;
        }
      }
      this.spawnTimer = focusedIdx !== null ? (reducedParticles ? 0.42 : 0.16) : (reducedParticles ? 0.65 : 0.28);
    }

    const pArr = this.posAttr.array as Float32Array;
    const cArr = this.colAttr.array as Float32Array;
    const aArr = this.alphaAttr.array as Float32Array;
    const sArr = this.sizeAttr.array as Float32Array;

    for (let i = 0; i < this.maxPulses; i++) {
      const slot = this.slots[i];
      if (!slot.active || !nodes[slot.fromIdx] || !nodes[slot.toIdx]) {
        aArr[i] = 0;
        slot.active = false;
        continue;
      }
      slot.t += dt * slot.speed;
      if (slot.t >= 1) {
        slot.active = false;
        aArr[i] = 0;
        continue;
      }
      const na = nodes[slot.fromIdx];
      const nb = nodes[slot.toIdx];
      const ease = slot.t;
      pArr[i * 3] = na.pos.x + (nb.pos.x - na.pos.x) * ease;
      pArr[i * 3 + 1] = na.pos.y + (nb.pos.y - na.pos.y) * ease;
      pArr[i * 3 + 2] = na.pos.z + (nb.pos.z - na.pos.z) * ease;

      const c = slot.isFocus ? this.brassPulse : this.idlePulse;
      cArr[i * 3] = c.r;
      cArr[i * 3 + 1] = c.g;
      cArr[i * 3 + 2] = c.b;

      const fade = Math.sin(slot.t * Math.PI);
      const dim = Math.min(na.currentDim, nb.currentDim);
      aArr[i] = fade * (slot.isFocus ? 0.78 : 0.36) * dim;
      sArr[i] = slot.isFocus ? 2.6 : 1.75;
    }

    this.posAttr.needsUpdate = true;
    this.colAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.sizeAttr.needsUpdate = true;
  }

  public dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

/**
 * Tiny opt-in procedural Web Audio synthesizer (muted by default, zero audio asset files).
 */
export class AmbientAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private droneOscA: OscillatorNode | null = null;
  private droneOscB: OscillatorNode | null = null;
  private enabled = false;
  private lastTickMs = 0;

  public setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (enabled) {
      this.ensureContext();
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
        this.masterGain.gain.setTargetAtTime(0.08, this.ctx.currentTime, 0.35);
      }
    } else if (this.masterGain && this.ctx) {
      this.masterGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.masterGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.18);
    }
  }

  private ensureContext() {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const master = ctx.createGain();
    master.gain.value = 0.0001;
    master.connect(ctx.destination);

    // Faint warm low-pass space bed
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 180;
    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.16;
    filter.connect(bedGain);
    bedGain.connect(master);

    const oscA = ctx.createOscillator();
    oscA.type = 'sine';
    oscA.frequency.value = 65.41; // C2
    oscA.connect(filter);
    oscA.start();

    const oscB = ctx.createOscillator();
    oscB.type = 'triangle';
    oscB.frequency.value = 98.0; // G2
    oscB.connect(filter);
    oscB.start();

    this.ctx = ctx;
    this.masterGain = master;
    this.droneOscA = oscA;
    this.droneOscB = oscB;
  }

  public playHoverTick() {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const nowMs = performance.now();
    if (nowMs - this.lastTickMs < 95) return;
    this.lastTickMs = nowMs;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1046 + Math.random() * 140, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.065);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  public playCrystallizeChime() {
    if (!this.enabled || !this.ctx || !this.masterGain || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    // Soft warm major-9th harmonic chord
    const freqs = [261.63, 329.63, 392.0, 587.33];
    freqs.forEach((f, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.032);
      g.gain.setValueAtTime(0.0001, now + idx * 0.032);
      g.gain.linearRampToValueAtTime(0.09 / (idx * 0.4 + 1), now + idx * 0.032 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.032 + 0.95);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now + idx * 0.032);
      osc.stop(now + idx * 0.032 + 1.0);
    });
  }

  public dispose() {
    try {
      this.droneOscA?.stop();
      this.droneOscB?.stop();
      this.ctx?.close().catch(() => {});
    } catch {
      // ignore teardown errors
    }
    this.ctx = null;
  }
}
