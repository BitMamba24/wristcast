// Post-processing: HDR scene -> ambient occlusion (High) -> bloom -> tone mapping ->
// colour grade, vignette and chromatic aberration. Bloom uses a threshold near 1, so only
// things brighter than white (spell effects, the sun disc, glowing windows) bloom.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import type { Pass } from 'three/addons/postprocessing/Pass.js';
import type { QualitySettings } from './quality';
import type { Grade } from './reaction';

const GradeShader = {
  name: 'WristcastGrade',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uAberration: { value: 0 },
    uVignette: { value: 0.32 },
    uTime: { value: 0 },
    uGrain: { value: 0.025 },
    uFlash: { value: new THREE.Vector3(0, 0, 0) },
    uTint: { value: new THREE.Vector3(1, 1, 1) },
    uSat: { value: 1 },
    uHaze: { value: 0 },
    /** Centre (uv), strength, aspect. */
    uLens: { value: new THREE.Vector4(0.5, 0.5, 0, 1) },
    /** Centre (uv), amount. */
    uBlur: { value: new THREE.Vector3(0.5, 0.5, 0) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAberration, uVignette, uTime, uGrain;
    uniform vec3 uFlash, uTint, uBlur;
    uniform float uSat, uHaze;
    uniform vec4 uLens;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    float vnoise(vec2 p) {
      vec2 i = floor(p), f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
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
      vec3 col;
      if (uAberration > 0.0005) {
        vec2 off = c * uAberration;
        col = vec3(texture2D(tDiffuse, uv - off).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv + off).b);
      } else col = texture2D(tDiffuse, uv).rgb;
      // Radial blur toward a point: the blink after a big impact.
      if (uBlur.z > 0.002) {
        vec2 to = (uBlur.xy - uv) * uBlur.z * 0.16;
        vec3 acc = col;
        for (int i = 1; i <= 5; i++) acc += texture2D(tDiffuse, uv + to * (float(i) / 5.0)).rgb;
        col = acc / 6.0;
      }
      // Gentle S-curve and warm, saturated stylized grade (display space).
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.28);
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, 1.1);
      col *= vec3(1.03, 1.0, 0.95);
      col += vec3(0.012, 0.006, 0.0) * (1.0 - l); // lifted, warm shadows
      // The spell mood: tint, exposure (folded into the tint) and saturation.
      col *= uTint;
      col = mix(vec3(dot(col, vec3(0.2126, 0.7152, 0.0722))), col, uSat);
      if (uHaze > 0.001) {
        float streak = vnoise(vec2(vUv.x * 2.5 - uTime * 1.6, vUv.y * 46.0)) * vnoise(vec2(vUv.x * 5.0 - uTime * 2.3, vUv.y * 9.0));
        col = mix(col, vec3(0.74, 0.68, 0.62), streak * 0.3 * uHaze);
      }
      col += uFlash;
      // Vignette
      float v = smoothstep(0.85, 0.2, length(c * vec2(1.15, 1.0)));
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
  private output: OutputPass;
  private grade: ShaderPass;
  private bokeh: Pass | null = null;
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
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.38, 0.95);
    this.output = new OutputPass();
    this.grade = new ShaderPass(GradeShader);
    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.gtao);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.output);
    this.composer.addPass(this.grade);
    this.apply(settings);
  }

  apply(s: QualitySettings) {
    this.aoEnabled = s.ao;
    this.gtao.enabled = s.ao;
    this.bloom.enabled = s.bloom;
    this.grade.uniforms.uGrain.value = s.fancyGrade ? 0.022 : 0;
    this.fancy = s.fancyGrade;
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
    u.uTint.value.set(g.tint[0] * g.exposure, g.tint[1] * g.exposure, g.tint[2] * g.exposure);
    u.uSat.value = g.saturation;
    u.uHaze.value = this.fancy ? g.haze : 0;
    const k = focus ? focus.strength : 0;
    u.uLens.value.set(focus?.u ?? 0.5, focus?.v ?? 0.5, g.lens * k, this.camera.aspect);
    this.moodBlur = g.blur * k;
    if (focus) this.moodAt.set(focus.u, focus.v);
  }
  private moodBlur = 0;
  private moodAt = new THREE.Vector2(0.5, 0.5);

  /** Clears every transient (R key, respawn). */
  calm() {
    this.aberration = 0;
    this.punchAmount = 0;
    this.flash.set(0, 0, 0);
  }

  render(dt: number, time: number) {
    this.aberration = Math.max(0, this.aberration - dt * 2.5);
    this.flash.multiplyScalar(Math.max(0, 1 - dt * 7));
    this.punchAmount = Math.max(0, this.punchAmount - dt * 2.2);
    const u = this.grade.uniforms;
    // Low skips the extra taps; the flash and the shake carry the impact there.
    const punch = this.fancy ? this.punchAmount * this.punchAmount : 0;
    const mood = this.fancy ? this.moodBlur : 0;
    if (punch >= mood) u.uBlur.value.set(this.punchAt.x, this.punchAt.y, punch);
    else u.uBlur.value.set(this.moodAt.x, this.moodAt.y, mood);
    u.uAberration.value = this.aberration * 0.012;
    u.uTime.value = time % 100;
    u.uFlash.value.copy(this.flash);
    this.composer.render(dt);
  }

  dispose() {
    this.composer.dispose();
  }
}
