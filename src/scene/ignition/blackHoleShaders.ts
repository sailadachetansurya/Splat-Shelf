// Custom emissive shaders for the relativistic black hole accretion disk,
// thin photon ring, and interactive HUD selector rings.

export const ACCRETION_DISK_VERTEX = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const ACCRETION_DISK_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uCharge;
  uniform float uSpinSpeed;
  uniform vec3 uCameraPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * vnoise(p);
      p = rot * p * 2.05 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  // Approximate blackbody ramp (0 = cool deep red -> 0.5 = amber/gold -> 1.0 = incandescent white-blue)
  vec3 blackbody(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 darkRed = vec3(0.45, 0.05, 0.015);
    vec3 ember   = vec3(1.12, 0.30, 0.06);
    vec3 amber   = vec3(1.52, 0.78, 0.24);
    vec3 hot     = vec3(1.88, 1.48, 0.96);
    vec3 white   = vec3(2.15, 2.05, 1.95);
    if (t < 0.28) return mix(darkRed, ember, t / 0.28);
    if (t < 0.58) return mix(ember, amber, (t - 0.28) / 0.30);
    if (t < 0.84) return mix(amber, hot, (t - 0.58) / 0.26);
    return mix(hot, white, (t - 0.84) / 0.16);
  }

  void main() {
    if (uOpacity <= 0.004) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    if (r < 0.25 || r > 1.0) discard;

    // Keplerian differential angular shear (inner orbits whip around faster)
    float ang = atan(p.y, p.x);
    float kepler = 1.0 / max(pow(r, 1.15), 0.22);
    float flowAngle = ang - uTime * (0.28 + uSpinSpeed) * kepler * 0.42;

    // Domain-warped flowing plasma filaments
    vec2 polar = vec2(cos(flowAngle) * r * 5.2, sin(flowAngle) * r * 5.2);
    vec2 warp = vec2(
      fbm(polar + vec2(0.0, uTime * 0.35)),
      fbm(polar + vec2(4.7, -uTime * 0.28))
    );
    float d1 = fbm(polar * 1.45 + warp * 1.85);
    float streaks = fbm(vec2(r * 18.0 - uTime * 0.25, ang * 4.0 + r * 9.0 - uTime * (0.55 + uSpinSpeed)));
    float filament = clamp(d1 * 0.62 + streaks * 0.52, 0.0, 1.0);

    // Radial density envelope: sharp inner cutoff, smooth smoky outer tail
    float innerEdge = smoothstep(0.265, 0.335, r);
    float outerFade = 1.0 - smoothstep(0.46, 0.96, r);
    float density = innerEdge * outerFade * (0.28 + 0.98 * filament * filament);

    // Relativistic Doppler beaming: approaching tangent side is hotter & brighter
    vec3 radialDir = normalize(vec3(p.x, 0.0, p.y));
    vec3 tangent = normalize(vec3(-p.y, 0.0, p.x));
    vec3 toCam = normalize(uCameraPos - vWorldPos);
    float approach = dot(tangent, toCam);
    float doppler = mix(0.46, 1.62, smoothstep(-0.85, 0.85, approach));
    // Slight blue-shift boost on approaching side, red-shift on receding side
    float temp = clamp((1.0 - smoothstep(0.27, 0.92, r)) * 0.88 + filament * 0.34 + uCharge * 0.35, 0.0, 1.0);
    temp = clamp(temp + approach * 0.16, 0.0, 1.0);

    vec3 col = blackbody(temp) * doppler;
    // Slight cool-white relativistic glint on the approaching edge
    col += vec3(0.28, 0.48, 0.72) * max(0.0, approach) * (1.0 - smoothstep(0.28, 0.62, r)) * 0.42;

    // Fine incandescent inner rim right outside the event horizon
    float innerRim = exp(-pow((r - 0.292) * 38.0, 2.0));
    col += vec3(2.2, 1.72, 1.15) * innerRim * (0.85 + uCharge * 1.4);

    // Scale up softly with charge during implosion
    col *= (0.95 + uCharge * 1.15);
    float alpha = clamp((density * 0.88 + innerRim * 0.85) * uOpacity, 0.0, 1.0);

    // Suppress warning about unused radialDir
    alpha *= (1.0 + 0.0 * radialDir.x);

    gl_FragColor = vec4(col, alpha);
  }
`;

export const PHOTON_RING_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const PHOTON_RING_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uCharge;

  void main() {
    if (uOpacity <= 0.004) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = atan(p.y, p.x);

    // Razor-thin primary photon ring + ultra-faint gravitational halo
    float ring = exp(-pow((r - 0.68) * 46.0, 2.0));
    float secondary = exp(-pow((r - 0.715) * 20.0, 2.0)) * 0.28;
    float shimmer = 0.88 + 0.12 * sin(ang * 2.0 - uTime * 0.9);
    // Subtle Doppler asymmetry matching the disk plane
    float beam = 0.78 + 0.34 * cos(ang + 0.35);

    vec3 innerCol = vec3(2.2, 1.82, 1.32);
    vec3 outerCol = vec3(0.98, 0.56, 0.24);
    vec3 col = mix(outerCol, innerCol, ring) * (0.9 + uCharge * 1.55) * shimmer * beam;

    float alpha = clamp((ring * 0.95 + secondary) * uOpacity, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha);
  }
`;

export const HUD_RING_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const HUD_RING_FRAGMENT = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime;
  uniform float uOpacity;
  uniform float uCharge;
  uniform float uSelected;
  uniform vec3 uColor;
  uniform float uInner;
  uniform float uOuter;
  uniform float uSegs;
  uniform float uSpeed;

  void main() {
    if (uOpacity <= 0.004) discard;
    vec2 p = (vUv - 0.5) * 2.0;
    float r = length(p);
    float ang = (atan(p.y, p.x) + 3.14159265) / 6.2831853;
    float widthBoost = mix(0.0, 0.006, uSelected);
    float band = smoothstep(uInner - widthBoost - 0.006, uInner - widthBoost, r)
               * (1.0 - smoothstep(uOuter + widthBoost, uOuter + widthBoost + 0.006, r));

    // Precision segmented arc ticks + sweeping radar arc
    float ticks = smoothstep(0.38, 0.56, fract((ang + uTime * uSpeed * 0.12) * uSegs));
    float bigArc = smoothstep(0.18, 0.36, sin((ang * 6.2831853) * 2.0 + uTime * uSpeed * 2.0));
    float thinLine = smoothstep(uOuter + 0.018, uOuter + 0.022, r)
                   * (1.0 - smoothstep(uOuter + 0.025, uOuter + 0.029, r));

    float mask = max(band * max(ticks * 0.45, bigArc * mix(0.75, 1.0, uSelected)), thinLine * mix(0.22, 0.45, uSelected));
    if (mask <= 0.01) discard;

    float bright = mix(0.88, 1.42, uSelected) + uCharge * 1.4;
    vec3 hdr = uColor * bright;
    gl_FragColor = vec4(hdr, mask * mix(0.58, 0.92, uSelected) * uOpacity);
  }
`;
