// Post-processing: HDR scene -> ambient occlusion (High) -> bloom -> one final pass: sun
// shafts, a soft ceiling on brightness, tone mapping (Khronos Neutral, which keeps colours
// saturated), the colour grade, speed lines, impact frames, vignette. Bloom uses a threshold
// of 1, so only things brighter than white (spell effects, the sun, lit windows) glow.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import type { Pass } from 'three/addons/postprocessing/Pass.js';
import type { QualitySettings } from './quality';
import type { Grade } from './reaction';
import { ShockPass } from './shockpass';

const GradeShader = {
  name: 'WristcastFinal',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uAberration: { value: 0 },
    uVignette: { value: 0.27 },
    uTime: { value: 0 },
    uGrain: { value: 0.02 },
    uFlash: { value: new THREE.Vector3(0, 0, 0) },
    uTint: { value: new THREE.Vector3(1, 1, 1) },
    uSat: { value: 1 },
    uHaze: { value: 0 },
    /** Centre (uv), strength, aspect. */
    uLens: { value: new THREE.Vector4(0.5, 0.5, 0, 1) },
    /** Centre (uv), amount. */
    uBlur: { value: new THREE.Vector3(0.5, 0.5, 0) },
    uExposure: { value: 1 },
    /** How far above white a pixel may go before the tone curve (keeps spells from whiting out). */
    uCap: { value: 1.1 },
    /** Impact frame: amount (0..1), 1 = inverted. */
    uImpact: { value: new THREE.Vector2(0, 0) },
    uStrikeUV: { value: new THREE.Vector2(0.5, 0.5) },
    uStrikeColor: { value: new THREE.Vector3(1, 0.8, 0.5) },
    /** Speed lines at the screen edges (0..1). */
    uSpeed: { value: 0 },
    /** The sun on screen (uv) and how strongly its shafts show. */
    uSun: { value: new THREE.Vector3(0.5, 0.5, 0) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAberration, uVignette, uTime, uGrain, uExposure, uCap, uSpeed;
    uniform vec3 uFlash, uTint, uBlur, uSun;
    uniform vec2 uImpact, uStrikeUV;
    uniform vec3 uStrikeColor;
    uniform float uSat, uHaze;
    uniform vec4 uLens;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    // Khronos PBR Neutral: keeps hue and saturation up to bright values, unlike ACES.
    vec3 neutral(vec3 color) {
      const float startCompression = 0.76;
      const float desaturation = 0.15;
      float x = min(color.r, min(color.g, color.b));
      float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
      color -= offset;
      float peak = max(color.r, max(color.g, color.b));
      if (peak < startCompression) return color;
      float d = 1.0 - startCompression;
      float newPeak = 1.0 - d * d / (peak + d - startCompression);
      color *= newPeak / peak;
      float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
      return mix(color, vec3(newPeak), g);
    }
    vec3 toDisplay(vec3 hdr) {
      hdr = max(hdr, 0.0) * uExposure;
      // Soft ceiling: however bright a spell burns, it keeps its colour instead of going white.
      float p = max(hdr.r, max(hdr.g, hdr.b));
      if (p > 1.0) hdr *= (1.0 + (p - 1.0) / (1.0 + (p - 1.0) / uCap)) / p;
      vec3 c = neutral(hdr);
      return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
    }
    void main() {
      vec2 c = vUv - 0.5;
      vec2 uv = vUv;
      // Lens pull: the picture bends and twists round a point, as light does near a black hole.
      if (uLens.z > 0.001) {
        vec2 d = uv - uLens.xy;
        d.x *= uLens.w;
        float k = 0.02 / (dot(d, d) + 0.02);
        float a = uLens.z * 0.55 * k;
        d = mat2(cos(a), -sin(a), sin(a), cos(a)) * d * (1.0 - uLens.z * 0.42 * k);
        d.x /= uLens.w;
        uv = uLens.xy + d;
      }
      // Wind haze: the air shimmers sideways.
      if (uHaze > 0.001) uv.x += (vnoise(vec2(uv.y * 26.0, uTime * 3.0 + uv.x * 2.0)) - 0.5) * 0.004 * uHaze;
      vec3 hdr;
      if (uAberration > 0.0005) {
        vec2 off = c * uAberration;
        hdr = vec3(texture2D(tDiffuse, uv - off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv + off).b);
      } else hdr = texture2D(tDiffuse, uv).rgb;
      // Radial blur toward a point: the blink after a big impact.
      if (uBlur.z > 0.002) {
        vec2 to = (uBlur.xy - uv) * uBlur.z * 0.16;
        vec3 acc = hdr;
        for (int i = 1; i <= 5; i++) acc += texture2D(tDiffuse, uv + to * (float(i) / 5.0)).rgb;
        hdr = acc / 6.0;
      }
      // Sun shafts: bright sky smeared away from the sun, blocked by whatever stands in it.
      if (uSun.z > 0.003) {
        vec2 to = (uSun.xy - uv);
        float fall = 1.0 - smoothstep(0.0, 0.95, length(to * vec2(uLens.w, 1.0)));
        vec3 rays = vec3(0.0);
        float jitter = hash(vUv * 311.0) * 0.03;
        for (int i = 0; i < 10; i++) {
          vec3 s = texture2D(tDiffuse, uv + to * ((float(i) + jitter * 10.0) / 10.0) * 0.9).rgb;
          rays += max(s - 1.15, 0.0) * (1.0 - float(i) / 12.0);
        }
        hdr += rays * 0.11 * fall * uSun.z * vec3(1.0, 0.93, 0.78);
      }
      vec3 col = toDisplay(hdr);
      // A painted grade (display space): a soft S-curve for depth, colour a touch richer than
      // the scene gives, shadows leaning cool and lights leaning warm.
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.3);
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, 1.1);
      col *= mix(vec3(0.95, 0.985, 1.05), vec3(1.035, 1.0, 0.95), smoothstep(0.1, 0.8, l));
      // The spell mood: tint, exposure (folded into the tint) and saturation.
      col *= uTint;
      col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, uSat);
      if (uHaze > 0.001) {
        float streak = vnoise(vec2(vUv.x * 2.5 - uTime * 1.6, vUv.y * 46.0)) * vnoise(vec2(vUv.x * 5.0 - uTime * 2.3, vUv.y * 9.0));
        col = mix(col, vec3(0.74, 0.68, 0.62), streak * 0.3 * uHaze);
      }
      col += uFlash;
      // Speed lines: white wedges streaking in from the screen edges, redrawn 20 times a second.
      if (uSpeed > 0.003) {
        vec2 p = c * vec2(uLens.w, 1.0);
        float ang = atan(p.y, p.x);
        float r = length(p);
        float tick = floor(uTime * 20.0);
        float cells = 64.0;
        float id = floor(ang / 6.2832 * cells);
        float n = hash(vec2(id, tick));
        float n2 = hash(vec2(id + 31.0, tick * 1.7));
        float across = abs(fract(ang / 6.2832 * cells) - 0.5) * 2.0;
        float reach = 0.34 + n2 * 0.3 - uSpeed * 0.1;
        float taper = smoothstep(reach, reach + 0.42, r);
        float line = step(0.62, n) * smoothstep(taper * 0.9, taper * 0.9 - 0.25, across) * taper;
        col = mix(col, vec3(1.0), clamp(line, 0.0, 1.0) * uSpeed);
      }
      // Stamp an ink burst at contact. Keep the surrounding valley visible for scale.
      if (uImpact.x > 0.003) {
        vec2 delta = (vUv - uStrikeUV) * vec2(uLens.w, 1.0);
        float radius = length(delta);
        float angle = atan(delta.y, delta.x + 0.00001);
        float sector = (angle / 6.283185 + 0.5) * 32.0;
        float seed = hash(vec2(floor(sector), 7.0));
        float taper = 1.0 - smoothstep(0.035, 0.18 + 0.22 * seed, radius);
        float edge = abs(fract(sector) - 0.5);
        float ray = (1.0 - smoothstep(0.035 * taper, 0.12 * taper + 0.01, edge)) * taper;
        float cut = smoothstep(0.5, 0.58, l);
        if (uImpact.y > 0.5) cut = 1.0 - cut;
        vec3 paper = mix(vec3(1.0), uStrikeColor, 0.40);
        vec3 ink = mix(uStrikeColor * 0.11, paper, max(cut, ray));
        float weight = max(1.0 - smoothstep(0.12, 0.46, radius), ray);
        col = mix(col, ink, uImpact.x * weight);
      }
      // Vignette
      float v = smoothstep(0.9, 0.25, length(c * vec2(1.15, 1.0)));
      col *= mix(1.0 - uVignette, 1.0, v);
      col += (hash(vUv * 913.0 + uTime) - 0.5) * uGrain;
      gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
    }`,
};

export class PostFX {
  readonly composer: EffectComposer;
  private renderPass: RenderPass;
  private gtao: GTAOPass;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private bokeh: Pass | null = null;
  private shock = new ShockPass();
  private aberration = 0;
  private flash = new THREE.Vector3();
  private punchAmount = 0;
  private punchAt = new THREE.Vector2(0.5, 0.5);
  private fancy = true;
  aoEnabled = false;

  constructor(renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, settings: QualitySettings) {
    const rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: settings.msaa });
    this.composer = new EffectComposer(renderer, rt);
    this.renderPass = new RenderPass(scene, camera);
    this.gtao = new GTAOPass(scene, camera, 2, 2);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.6, thickness: 1.2, scale: 1, samples: 8, distanceFallOff: 1 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 8 });
    // GTAO draws the scene again with one override material, which ignores transparency
    // and alpha cut-outs. Keep sprites, particles, additive effects and leaf cards out of
    // that pass, or they cast square dark halos.
    const gtao = this.gtao as unknown as { _overrideVisibility: () => void; _visibilityCache: THREE.Object3D[] };
    gtao._overrideVisibility = () => {
      const cache = gtao._visibilityCache;
      scene.traverse((o) => {
        if (!o.visible) return;
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        const skip =
          (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite || o.userData.noAO ||
          (m && !Array.isArray(m) && (m.transparent || !m.depthWrite || m.alphaTest > 0));
        if (skip) {
          o.visible = false;
          cache.push(o);
        }
      });
    };
    // The AO pass renders the scene again; without this it would also redraw the shadow
    // map, which the main pass has already updated this frame.
    const gtaoRender = this.gtao.render.bind(this.gtao);
    this.gtao.render = (r, w, rd, dt, mask) => {
      const auto = r.shadowMap.autoUpdate;
      r.shadowMap.autoUpdate = false;
      try {
        gtaoRender(r, w, rd, dt, mask);
      } finally {
        r.shadowMap.autoUpdate = auto;
      }
    };
    // AO at half resolution: it is soft anyway, and this quarters the extra scene render.
    const gtaoSetSize = this.gtao.setSize.bind(this.gtao);
    this.gtao.setSize = (w: number, h: number) => gtaoSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
    // Bloom is a soft halo on things brighter than white, not a white-out: a low strength,
    // and the bright pass never sees more than a little above white.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.3, 0.32, 1.0);
    const hp = (this.bloom as unknown as { materialHighPassFilter: THREE.ShaderMaterial }).materialHighPassFilter;
    hp.fragmentShader = hp.fragmentShader.replace('gl_FragColor = mix( outputColor, texel, alpha );', 'float pk = max( texel.r, max( texel.g, texel.b ) );\n\t\t\tif ( pk > 2.4 ) texel.rgb *= 2.4 / pk;\n\t\t\tgl_FragColor = mix( outputColor, texel, alpha );');
    hp.needsUpdate = true;
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.gtao);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.shock);
    this.composer.addPass(this.grade);
    this.apply(settings);
  }

  apply(s: QualitySettings) {
    this.aoEnabled = s.ao;
    this.gtao.enabled = s.ao;
    this.bloom.enabled = s.bloom;
    this.grade.uniforms.uGrain.value = s.fancyGrade ? 0.016 : 0;
    this.fancy = s.fancyGrade;
    this.shock.allowed = s.fancyGrade;
    this.rays = s.rays;
    const rt = this.composer.renderTarget1;
    if (rt.samples !== s.msaa) {
      rt.samples = s.msaa;
      this.composer.renderTarget2.samples = s.msaa;
      rt.dispose();
      this.composer.renderTarget2.dispose();
    }
  }

  setSize(w: number, h: number, pixelRatio: number) {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(w, h);
  }

  /** Optional depth of field, off by default (?dof in the URL). Loaded on demand. */
  async enableDof(focus = 30) {
    if (this.bokeh) return;
    const { BokehPass } = await import('three/addons/postprocessing/BokehPass.js');
    this.bokeh = new BokehPass(this.scene, this.camera, { focus, aperture: 0.0006, maxblur: 0.006 });
    this.composer.insertPass(this.bokeh, 2);
  }

  /** Brief chromatic aberration on spell impacts (0..1). */
  kick(amount: number) {
    this.aberration = Math.min(1, this.aberration + amount);
  }

  /** Full-screen additive flash (linear display colour), decays quickly. */
  flashColor(r: number, g: number, b: number) {
    this.flash.set(Math.max(this.flash.x, r), Math.max(this.flash.y, g), Math.max(this.flash.z, b));
  }

  /** Brief radial blur toward a screen point (uv 0..1) on a big impact. */
  punch(amount: number, u = 0.5, v = 0.5) {
    if (amount >= this.punchAmount) this.punchAt.set(THREE.MathUtils.clamp(u, -0.3, 1.3), THREE.MathUtils.clamp(v, -0.3, 1.3));
    this.punchAmount = Math.min(1, Math.max(this.punchAmount, amount));
  }

  /**
   * The eased spell mood for this frame. `focus` is where the lens pull and the mood's own
   * blur are centred on screen (uv), with `strength` 0 when that point is out of view.
   */
  setGrade(g: Grade, focus: { u: number; v: number; strength: number } | null) {
    const u = this.grade.uniforms;
    const lit = 1 - 0.94 * this.dark;
    // In the dark what is left is violet, not grey.
    u.uTint.value.set(g.tint[0] * g.exposure * lit, g.tint[1] * g.exposure * lit * (1 - 0.25 * this.dark), g.tint[2] * g.exposure * (lit + 0.05 * this.dark));
    this.sat = g.saturation;
    u.uHaze.value = this.fancy ? g.haze : 0;
    const k = focus ? focus.strength : 0;
    u.uLens.value.set(focus?.u ?? 0.5, focus?.v ?? 0.5, g.lens * k, this.camera.aspect);
    this.moodBlur = g.blur * k;
    if (focus) this.moodAt.set(focus.u, focus.v);
  }
  private moodBlur = 0;
  private dark = 0;
  /** Puts the light out for a moment (0..1): the frame a singularity closes on. Comes back by itself in about a quarter of a second. */
  blackout(amount: number) {
    this.dark = Math.max(this.dark, Math.min(1, amount));
  }
  private moodAt = new THREE.Vector2(0.5, 0.5);

  private impactAmount = 0;
  private impactInverted = false;
  private sat = 1;
  /** 0..1 after an impact frame: the picture is washed pale, then stays a little drained for two seconds. */
  private hush = 0;
  private speed = 0;
  private sunU = 0.5;
  private sunV = 0.5;
  private sunK = 0;
  private rays = true;

  /** Anchor the ink drawing to the hit that triggered it, even if another blast fires during the freeze. */
  aimImpact(u: number, v: number, color: [number, number, number]) {
    this.grade.uniforms.uStrikeUV.value.set(u, v);
    this.grade.uniforms.uStrikeColor.value.set(...color);
  }

  /** The impact frame for this render: `amount` 0..1, black on white or white on black. */
  setImpact(amount: number, inverted: boolean) {
    // The ink frame has just ended: a short pale wash, then the colour comes back slowly.
    if (this.impactAmount > 0 && amount <= 0) {
      this.hush = 1;
      this.flash.addScalar(0.24);
    }
    this.impactAmount = amount;
    this.impactInverted = inverted;
  }

  get speedAmount() {
    return this.speed;
  }

  /** Speed lines at the screen edges (0..1), set every frame. */
  setSpeed(amount: number) {
    this.speed = THREE.MathUtils.clamp(amount, 0, 1);
  }

  /** Where the sun is on screen (uv) and how much of its shafts to draw (0 = off screen). */
  setSun(u: number, v: number, strength: number) {
    this.sunU = u;
    this.sunV = v;
    this.sunK = strength;
  }

  /** A pressure wave that bends the picture, out from a place in the world (off on Low). */
  shockwave(at: THREE.Vector3, radius: number, power = 1, life = 0.5) {
    this.shock.pulse(at, radius, power, life);
  }

  /** Clears every transient (R key, respawn). */
  calm() {
    this.shock.calm();
    this.aberration = 0;
    this.punchAmount = 0;
    this.flash.set(0, 0, 0);
    this.dark = 0;
    this.hush = 0;
    this.impactAmount = 0;
  }

  render(dt: number, time: number) {
    this.aberration = Math.max(0, this.aberration - dt * 2.5);
    this.dark = Math.max(0, this.dark - dt * 4.5);
    this.flash.multiplyScalar(Math.max(0, 1 - dt * 7));
    this.punchAmount = Math.max(0, this.punchAmount - dt * 2.2);
    this.hush = Math.max(0, this.hush - dt * 0.5);
    const u = this.grade.uniforms;
    u.uSat.value = this.sat * (1 - 0.3 * this.hush * this.hush * (3 - 2 * this.hush));
    // Low skips the extra taps; the flash and the shake carry the impact there.
    const punch = this.fancy ? this.punchAmount * this.punchAmount : 0;
    const mood = this.fancy ? this.moodBlur : 0;
    if (punch >= mood) u.uBlur.value.set(this.punchAt.x, this.punchAt.y, punch);
    else u.uBlur.value.set(this.moodAt.x, this.moodAt.y, mood);
    u.uAberration.value = this.aberration * 0.012;
    u.uTime.value = time % 100;
    u.uFlash.value.copy(this.flash);
    u.uImpact.value.set(this.impactAmount, this.impactInverted ? 1 : 0);
    u.uSpeed.value = this.fancy ? this.speed : this.speed * 0.6;
    u.uSun.value.set(this.sunU, this.sunV, this.rays ? this.sunK : 0);
    this.shock.tick(dt, this.camera);
    this.composer.render(dt);
  }

  dispose() {
    this.composer.dispose();
  }
}
