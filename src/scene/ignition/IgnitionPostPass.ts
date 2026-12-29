import * as THREE from 'three';

// Combined screen-space post-processing pass for:
// 1. Black hole gravitational lensing (hero intro only, smoothly collapses to zero)
// 2. Faint noise-broken refraction turbulence during detonation/expansion (never a visible circle)
// 3. Short chromatic aberration burst decaying smoothly to zero
// 4. Single soft HDR flash lift (non-strobing)
export const IGNITION_POST_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAspect: { value: 1.77 },
    uBlackHoleUv: { value: new THREE.Vector2(0.5, 0.5) },
    uLensRadius: { value: 0.08 },
    uLensStrength: { value: 0.0 },
    uRefractStrength: { value: 0.0 },
    uChromaAmount: { value: 0.0 },
    uFlashAmount: { value: 0.0 },
    uFlashColor: { value: new THREE.Color('#FFE9C8') },
    uDimAmount: { value: 0.0 },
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
    uniform float uAspect;
    uniform vec2 uBlackHoleUv;
    uniform float uLensRadius;
    uniform float uLensStrength;
    uniform float uRefractStrength;
    uniform float uChromaAmount;
    uniform float uFlashAmount;
    uniform vec3 uFlashColor;
    uniform float uDimAmount;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    float noise(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
        mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
        f.y
      );
    }

    float fbm(vec2 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 3; i++) {
        v += a * noise(p);
        p = p * 2.07 + vec2(13.2, 7.9);
        a *= 0.5;
      }
      return v;
    }

    void main() {
      vec2 uv = vUv;

      // 1. Screen-space gravitational lensing around the black hole shadow
      if (uLensStrength > 0.0005) {
        vec2 delta = uv - uBlackHoleUv;
        delta.x *= uAspect;
        float dist = length(delta);
        // Deflect background light outward smoothly just outside the photon radius
        float safeR = max(uLensRadius, 0.008);
        if (dist > safeR * 0.72) {
          float falloff = smoothstep(safeR * 4.4, safeR * 0.92, dist);
          float bend = (safeR * safeR) / max(dist * dist + 0.0012, 0.002);
          vec2 dir = delta / max(dist, 0.0001);
          vec2 offset = -dir * bend * uLensStrength * falloff;
          offset.x /= uAspect;
          uv = clamp(uv + offset, vec2(0.001), vec2(0.999));
        }
      }

      // 2. Faint noise-broken turbulence refraction (explicitly NO circular ring outline)
      if (uRefractStrength > 0.0002) {
        vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
        // Multi-directional irregular noise flow field broken across the entire frame
        float n1 = fbm(p * 3.8 + vec2(uTime * 1.4, -uTime * 1.1));
        float n2 = fbm(p * 6.5 - vec2(uTime * 2.1, uTime * 1.6));
        float patchMask = smoothstep(0.32, 0.78, fbm(p * 2.1 - vec2(uTime * 0.6, uTime * 0.45)));
        vec2 turb = vec2(n1 - 0.5, n2 - 0.5) * 2.0 * patchMask;
        uv = clamp(uv + turb * uRefractStrength, vec2(0.001), vec2(0.999));
      }

      // 3. Short radial chromatic aberration during detonation burst
      vec3 col;
      if (uChromaAmount > 0.0001) {
        vec2 fromCenter = uv - 0.5;
        vec2 caOffset = fromCenter * uChromaAmount;
        float r = texture2D(tDiffuse, clamp(uv + caOffset, 0.0, 1.0)).r;
        float g = texture2D(tDiffuse, uv).g;
        float b = texture2D(tDiffuse, clamp(uv - caOffset, 0.0, 1.0)).b;
        col = vec3(r, g, b);
      } else {
        col = texture2D(tDiffuse, uv).rgb;
      }

      // Hold phase near-black silence dimming (0.45 - 0.55 s)
      col *= (1.0 - clamp(uDimAmount, 0.0, 0.96));

      // 4. Single soft HDR flash lift (never strobes)
      if (uFlashAmount > 0.001) {
        vec2 d = (vUv - 0.5) * vec2(uAspect, 1.0);
        float coreFalloff = 0.55 + 0.45 * exp(-dot(d, d) * 1.8);
        col += uFlashColor * uFlashAmount * coreFalloff;
      }

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};
