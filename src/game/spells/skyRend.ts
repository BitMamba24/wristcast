// A tilted plane breaks through the valley. The gold sight-line, open rift and cut
// faces all share a basis, so an intact roof lifts off along the line the player saw.
import * as THREE from 'three';
import type { Piece } from '../destructibles';
import { runeCircleMaterial } from '../runes';
import type { Aim, Spell, SpellContext } from './types';

const HALF_WIDTH = 58;
const HALF_DEPTH = 12;
const STRIKE = 0.75;
const LIFE = 3.55;
const TILT = 0.31;
const UP = new THREE.Vector3(0, 1, 0);
const GOLD = '#ffc66a';

function riftMesh() {
  const geo = new THREE.PlaneGeometry(2, 2, 112, 8);
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: { uAge: { value: 0 }, uOpen: { value: 0 }, uFade: { value: 1 } },
    vertexShader: `
      uniform float uOpen, uAge;
      varying vec2 vP;
      void main() {
        vec2 p = position.xy;
        vP = p;
        float taper = pow(max(0.0, 1.0 - p.x*p.x), 0.72);
        float edge = 0.84 + 0.09 * sin(13.0*p.x + uAge) + 0.07 * sin(31.0*p.x-uAge*1.3);
        float width = 0.115 + 4.7 * uOpen * taper * edge;
        float centre = taper * uOpen * (0.33*sin(p.x*7.0) + 0.14*sin(p.x*17.0));
        // Fold the interior away from the caster: the lips stand proud of the star field.
        float depth = uOpen * taper * (2.2 * abs(p.y) - 2.8 * (1.0-p.y*p.y));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x*${HALF_WIDTH.toFixed(1)}, centre+p.y*width, depth, 1.0);
      }`,
    fragmentShader: `
      uniform float uOpen, uAge, uFade;
      varying vec2 vP;
      float hash(vec2 p) { return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453); }
      float stars(vec2 p) {
        vec2 cell = floor(p);
        vec2 centre = 0.16 + 0.68 * vec2(hash(cell),hash(cell+5.7));
        float rp = length(fract(p)-centre);
        return (1.0-smoothstep(0.018,0.10,rp))*step(0.80,hash(cell+15.0));
      }
      void main() {
        float draw = smoothstep(0.0,0.54,uAge);
        if (vP.x > draw*2.15-1.0) discard;
        float rim = abs(vP.y);
        float head = exp(-24.0*abs(vP.x-(draw*2.15-1.0)));
        vec2 space = vec2(vP.x*6.8, vP.y);
        float drift = uAge*0.14;
        float fold = vP.y + 0.39*sin(2.4*space.x-drift) + 0.19*sin(4.0*space.x+drift);
        float veil = exp(-5.3*abs(fold)) * (0.55 + 0.45*cos(8.0*space.x+drift));
        float lights = stars(space*vec2(6.0,4.0)+vec2(drift,0.12*drift));
        vec3 inside = vec3(0.010,0.007,0.053) + vec3(0.012,0.21,0.40)*veil;
        inside += vec3(0.55,0.83,1.35)*lights;
        float lip = smoothstep(0.66,0.93,rim);
        vec3 edge = vP.y > 0.0 ? vec3(2.9,1.2,0.26) : vec3(0.13,1.8,2.25);
        vec3 opening = mix(inside,edge,lip*lip) + vec3(1.0,0.88,0.60)*smoothstep(0.91,0.98,rim);
        vec3 seam = vec3(2.7,1.15,0.27) + vec3(head*3.0);
        vec3 col = mix(seam,opening,smoothstep(0.015,0.12,uOpen));
        gl_FragColor = vec4(col, uFade*(1.0-smoothstep(0.92,1.0,rim)));
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; // The vertex shader expands the template mesh to valley scale.
  mesh.renderOrder = 8;
  return mesh;
}

// Fragments of the two lips peel away like sheets of glass. Their facets catch
// light from inside the wound and become thin silhouettes as they turn edge-on.
function glassSplinters() {
  const pos: number[] = [];
  const anchors: number[] = [];
  const facet: number[] = [];
  for (let i = 0; i < 38; i++) {
    const seed = Math.sin(i * 83.19 + 1.7) * 43758.5;
    const k = seed - Math.floor(seed);
    const x = ((i + k) / 38 * 2 - 1) * HALF_WIDTH;
    const side = i % 2 === 0 ? 1 : -1;
    const size = 0.26 + k * k * 1.8;
    const points = [[-1.6, 0, 0], [1.9, 0.5 * side, 0], [0.18, 1.0 * side, 0.2], [0.1, 0.5 * side, 0.75]];
    for (const [a, b, c, value] of [[0, 1, 3, 0.18], [1, 2, 3, 0.85], [2, 0, 3, 0.48], [2, 1, 0, 0.04]]) {
      for (const j of [a, b, c]) {
        pos.push(...points[j].map(v => v * size));
        anchors.push(x, side, k);
        facet.push(value);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aAnchor', new THREE.Float32BufferAttribute(anchors, 3));
  geo.setAttribute('aFacet', new THREE.Float32BufferAttribute(facet, 1));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: { uOpen: { value: 0 }, uAge: { value: 0 } },
    vertexShader: `
      attribute vec3 aAnchor; attribute float aFacet;
      uniform float uOpen, uAge;
      varying vec3 vTint;
      void main() {
        float s = aAnchor.z;
        float turn = s * 6.28 + uAge * (0.8+s) * aAnchor.y;
        vec3 p = position;
        p.yz = mat2(cos(turn),sin(turn),-sin(turn),cos(turn))*p.yz;
        p *= uOpen;
        float span = aAnchor.x / ${HALF_WIDTH.toFixed(1)};
        float taper = max(0.0,1.0-span*span);
        p += vec3(aAnchor.x+uOpen*sin(turn),aAnchor.y*uOpen*taper*(5.2+6.6*s),0.7+uOpen*s*2.7);
        vec3 rim = aAnchor.y>0.0 ? vec3(2.4,1.0,0.2) : vec3(0.24,1.5,2.1);
        vTint = mix(vec3(0.016,0.023,0.070),rim,aFacet*(0.68+0.32*cos(turn)));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.0);
      }`,
    fragmentShader: `varying vec3 vTint; void main() { gl_FragColor=vec4(vTint,0.95); }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  return mesh;
}

export class SkyRend implements Spell {
  readonly id = 'skyrend';
  readonly name = 'Sky Rend';
  readonly color = GOLD;
  readonly color2 = '#68eafa';
  readonly gesture = 'point';
  readonly style = 'instant';
  readonly hint = { hand: 'Swipe your hand across the target to cut along your stroke', mouse: 'Click to cut across the target', ready: 'Swipe across the target' };

  private readonly root = new THREE.Group();
  private readonly rift = riftMesh();
  private readonly glass = glassSplinters();
  private readonly seal = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), runeCircleMaterial(new THREE.Color(2.3, 1.2, 0.32), 42, 8));
  private readonly plane = new THREE.Plane();
  private readonly across = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly scratch = new THREE.Vector3();
  private directed = false;
  private age = Infinity;
  private cooldown = 0;
  private cuts: Piece[] = [];

  constructor() {
    this.seal.renderOrder = 9;
    this.root.add(this.rift, this.glass, this.seal);
    this.root.visible = false;
  }

  warmUp(ctx: SpellContext) {
    ctx.scene.add(this.root);
    this.root.visible = true;
    return [];
  }

  cooldownLeft() {
    return this.cooldown;
  }

  cast(ctx: SpellContext, aim: Aim) {
    if (this.cooldown > 0) return;
    if (!this.root.parent) ctx.scene.add(this.root);
    const range = Math.min(96, aim.point.distanceTo(aim.eye));
    this.directed = !!aim.skyRendStroke;
    const normal = this.scratch;
    if (aim.skyRendStroke) {
      // Unproject at equal clip depth. This gives the signed stroke tangent in camera
      // space, including projection aspect, roll and pitch. The eye and both stroke
      // rays span the physical cut plane all the way through the wall.
      ctx.camera.updateWorldMatrix(true, false);
      const { start, end } = aim.skyRendStroke;
      const eye = ctx.camera.getWorldPosition(new THREE.Vector3());
      const a = new THREE.Vector3(start.x, start.y, 0).unproject(ctx.camera);
      const b = new THREE.Vector3(end.x, end.y, 0).unproject(ctx.camera);
      this.across.subVectors(b, a).normalize();
      normal.crossVectors(this.across, a.sub(eye)).normalize();
      if (normal.lengthSq() < 0.5) return;
      this.forward.crossVectors(normal, this.across).normalize();
      this.plane.setFromNormalAndCoplanarPoint(normal, eye);
      this.point.copy(aim.point).sub(eye).clampLength(0, 96).add(eye);
      this.plane.projectPoint(this.point, this.point);
      // Pull the seam slightly out of the hit surface along the same plane.
      this.root.position.copy(this.point).addScaledVector(this.forward, -0.15);
    } else {
      this.point.copy(aim.eye).addScaledVector(aim.dir, range);
      this.point.y = Math.max(this.point.y, ctx.groundHeight(this.point.x, this.point.z) + 1.3);
      this.forward.set(aim.dir.x, 0, aim.dir.z);
      if (this.forward.lengthSq() < 0.0001) {
        ctx.camera.getWorldDirection(this.forward);
        this.forward.y = 0;
        if (this.forward.lengthSq() < 0.0001) this.forward.set(0, 0, -1);
      }
      this.forward.normalize();
      this.across.crossVectors(this.forward, UP).multiplyScalar(Math.cos(TILT)).addScaledVector(UP, Math.sin(TILT));
      normal.crossVectors(this.across, this.forward);
      this.plane.setFromNormalAndCoplanarPoint(normal, this.point);
      const inset = Math.max(-0.5, 12 - Math.hypot(this.point.x - aim.eye.x, this.point.z - aim.eye.z));
      this.root.position.copy(this.point).addScaledVector(this.forward, inset);
    }
    this.root.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(this.across, normal, this.forward.clone().negate()));
    this.seal.position.set(0, 0, 0.65);
    this.root.visible = true;
    this.age = 0;
    this.cooldown = 17;
    this.draw();
    ctx.bolts.add(aim.origin, this.point, { width: 0.03, jag: 0.008, branches: 0, life: 0.24, color: GOLD, intensity: 1.6 });
    ctx.sfx.skyRendCall(this.point);
    ctx.stats.skyrends++;
  }

  private draw() {
    const t = this.age;
    const spread = THREE.MathUtils.smoothstep(t, STRIKE, 1.10);
    const close = THREE.MathUtils.smoothstep(t, 2.05, 2.95);
    const u = this.rift.material.uniforms;
    u.uAge.value = t;
    u.uOpen.value = spread * (1 - close);
    this.glass.material.uniforms.uOpen.value = u.uOpen.value;
    this.glass.material.uniforms.uAge.value = t;
    u.uFade.value = 1 - THREE.MathUtils.smoothstep(t, 2.95, LIFE);
    const seal = this.seal.material.uniforms;
    seal.uReveal.value = Math.min(1, t / 0.60);
    seal.uSpin.value = t * 0.82;
    seal.uFade.value = (1 - THREE.MathUtils.smoothstep(t, STRIKE, 1.72)) * 0.92;
    // The seal starts facing the caster and falls onto the cut plane at impact.
    this.seal.rotation.x = -spread * 1.25;
    this.seal.scale.setScalar(1.2 + 5.4 * THREE.MathUtils.smoothstep(t, 0, STRIKE) + spread * 10);
  }

  private strike(ctx: SpellContext) {
    ctx.sfx.skyRendCut(this.point);
    ctx.impact(this.point, 1.1, [1, 0.86, 0.52]);
    ctx.addShake(0.9, this.point, 115);
    ctx.fovKick(0.48);
    const candidates: Piece[] = [];
    const nearest = new Map<number, number>();
    for (const piece of ctx.destructibles.pieces.values()) {
      if (piece.dieAt !== Infinity) continue;
      const offset = this.scratch.copy(piece.mesh.position).sub(this.point);
      if (Math.abs(offset.dot(this.across)) > HALF_WIDTH + piece.radius || Math.abs(offset.dot(this.forward)) > HALF_DEPTH + piece.radius) continue;
      if (Math.abs(this.plane.distanceToPoint(piece.mesh.position)) > piece.radius) continue;
      nearest.set(piece.building, Math.min(nearest.get(piece.building) ?? Infinity, offset.lengthSq()));
      candidates.push(piece);
    }
    // A dense village can span the whole screen. Budget the actual convex mesh cuts over several frames.
    const buildingIds = [...nearest.keys()].sort((a, b) => nearest.get(a)! - nearest.get(b)!).slice(0, 3);
    this.cuts = candidates.filter(p => buildingIds.includes(p.building))
      .sort((a, b) => a.mesh.position.distanceToSquared(this.point) - b.mesh.position.distanceToSquared(this.point)).slice(0, 42);
    // Keep roof sections moving as one until gravity pulls them apart.
    for (const id of buildingIds) ctx.destructibles.activateBuilding(id);
    for (const p of ctx.destructibles.pieces.values()) {
      if (!buildingIds.includes(p.building) || p.dieAt !== Infinity) continue;
      const offset = this.plane.distanceToPoint(p.mesh.position);
      if ((this.directed ? Math.abs(offset) : offset) <= p.radius * 0.45) continue;
      ctx.destructibles.makeDynamic(p);
      const m = p.body.mass();
      if (this.directed) {
        // Uncut wall and roof sections peel apart on their own side of the swipe.
        const outward = this.scratch.copy(this.plane.normal).multiplyScalar(Math.sign(offset) * 5);
        outward.y = Math.max(0, outward.y) + 1;
        p.body.applyImpulse(outward.multiplyScalar(m), true);
      } else {
        p.body.applyImpulse({ x: (this.across.x * 5 + this.plane.normal.x * 4) * m, y: 6.8 * m, z: (this.across.z * 5 + this.plane.normal.z * 4) * m }, true);
      }
    }
    for (const m of ctx.monsters) {
      const offset = this.scratch.copy(m.pos).sub(this.point);
      if (!m.alive || Math.abs(offset.dot(this.across)) > HALF_WIDTH + m.radius || Math.abs(offset.dot(this.forward)) > HALF_DEPTH + m.radius) continue;
      if (Math.abs(this.plane.distanceToPoint(m.pos)) <= m.radius + 2.5) m.damage(540, 'arcane', this.point, 24);
    }
    for (let i = -7; i <= 7; i++) {
      const at = this.scratch.copy(this.point).addScaledVector(this.across, i * 7.3);
      const ground = ctx.groundHeight(at.x, at.z);
      if (Math.abs(at.y - ground) < 5) {
        ctx.smash(at, 4.5, 14);
        ctx.grass.burn(at.x, at.z, 3.5, 0.9);
        ctx.fx.dust.emit({ pos: at, count: 6, spread: 1.1, life: 1.9, size: 0.9, grow: 1.6, speed: 3, drag: 1.4, color: '#b89772', color2: '#514961' });
      }
      ctx.fx.sparks.emit({ pos: at, count: 7, spread: 0.7, life: 1.5, size: 0.12, speed: 8, gravity: 3, drag: 1, color: '#ffcb65', color2: '#85f5ff', intensity: 2.8 });
    }
  }

  update(ctx: SpellContext, dt: number) {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (!Number.isFinite(this.age) || dt <= 0) return;
    const previous = this.age;
    this.age += dt;
    if (previous < STRIKE && this.age >= STRIKE) this.strike(ctx);
    for (let i = 0; i < 3 && this.cuts.length; i++) {
      const piece = this.cuts.shift()!;
      if (ctx.destructibles.pieces.has(piece.id)) ctx.destructibles.slicePiece(piece, this.plane, { forceDynamic: true, separate: 4.8 });
    }
    if (this.age >= LIFE) {
      this.age = Infinity;
      this.root.visible = false;
      this.cuts.length = 0;
      return;
    }
    this.draw();
    ctx.light(this.point, '#ffc477', 7 + 11 * this.rift.material.uniforms.uOpen.value, 32);
  }

  reset() {
    this.age = Infinity;
    this.cooldown = 0;
    this.cuts.length = 0;
    this.root.visible = false;
  }
}
