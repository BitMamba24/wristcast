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

const GradeShader = {
  name: 'WristcastGrade',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uAberration: { value: 0 },
    uVignette: { value: 0.32 },
    uTime: { value: 0 },
    uGrain: { value: 0.025 },
    uFlash: { value: new THREE.Vector3(0, 0, 0) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAberration, uVignette, uTime, uGrain;
    uniform vec3 uFlash;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 c = vUv - 0.5;
      vec3 col;
      if (uAberration > 0.0005) {
        vec2 off = c * uAberration;
        col = vec3(texture2D(tDiffuse, vUv - off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + off).b);
      } else col = texture2D(tDiffuse, vUv).rgb;
      // Gentle S-curve and warm, saturated stylized grade (display space).
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.28);
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(l), col, 1.14);
      col *= vec3(1.03, 1.0, 0.95);
      col += vec3(0.012, 0.006, 0.0) * (1.0 - l); // lifted, warm shadows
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
  aoEnabled = false;

  constructor(renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, settings: QualitySettings) {
    const rt = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: settings.msaa });
    this.composer = new EffectComposer(renderer, rt);
    this.renderPass = new RenderPass(scene, camera);
    this.gtao = new GTAOPass(scene, camera, 2, 2);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 0.85;
    this.gtao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.6, thickness: 1.2, scale: 1, samples: 12, distanceFallOff: 1 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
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
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.55, 0.55, 0.92);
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

  render(dt: number, time: number) {
    this.aberration = Math.max(0, this.aberration - dt * 2.5);
    this.flash.multiplyScalar(Math.max(0, 1 - dt * 7));
    const u = this.grade.uniforms;
    u.uAberration.value = this.aberration * 0.012;
    u.uTime.value = time % 100;
    u.uFlash.value.copy(this.flash);
    this.composer.render(dt);
  }

  dispose() {
    this.composer.dispose();
  }
}
