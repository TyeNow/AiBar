/**
 * scenes.ts —— 11 个实验的 Three.js 场景构建器。
 *
 * 职责边界（重要）：本文件**只把 lab-physics.ts 算出来的数字变成几何与变换**，
 * 不自己实现任何物理规律、不自己生成动画曲线。参数一变就 rebuild，时间推进就 update。
 * 所以「改摆长 → 周期变」「开阻力 → 轨迹变形」是同一份公式驱动，不是两套假动画。
 *
 * 性能约定：
 *  - 静态实验（折射 / 曲面 / 圆锥 / 分子）只在 rebuild 时建几何；
 *  - 动态实验每帧只改 transform 或 position attribute，不重建 Mesh；
 *  - 干涉波面 48×48 顶点每帧更新（2304 个点，远低于 WebGL 预算）；
 *  - 所有 geometry / material 在 dispose 里显式释放，反复切实验不会漏显存。
 */

import * as THREE from 'three';
import type { LabExperimentId, LabParams } from '../../shared/lab-spec';
import type { LabState, Vec3 } from '../../shared/lab-physics';
import {
  conicSection,
  dnaModel,
  inclineGeometry,
  labSurfaceData,
  moleculeModel,
  pendulumBob,
  projectileBall,
  projectilePath,
  refractionRays,
  springShape,
  wireLoopPhysics,
} from '../../shared/lab-physics';
import type { WireLoopPhysics } from '../../shared/lab-physics';

export interface LabSceneHandle {
  root: THREE.Group;
  /** 参数或实验变化时重建几何 */
  rebuild(params: LabParams): void;
  /** 每帧：dt 已由内核推进过，这里只更新变换 */
  update(params: LabParams, state: LabState, t: number): void;
  dispose(): void;
  /** 该实验建议的相机距离 */
  distance: number;
}

const C = {
  axis: 0x39506e,
  cyan: 0x4fd1c5,
  blue: 0x6aa9ff,
  amber: 0xffc46b,
  rose: 0xff7a90,
  violet: 0xb28bff,
  white: 0xe8f1ff,
  dim: 0x28374f,
};

function lineFrom(points: readonly Vec3[], color: number, opacity = 1): THREE.Line {
  const g = new THREE.BufferGeometry();
  const arr = new Float32Array(points.length * 3);
  points.forEach((p, i) => {
    arr[i * 3] = p[0];
    arr[i * 3 + 1] = p[1];
    arr[i * 3 + 2] = p[2];
  });
  g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  // 建完就算包围球：否则 Three.js 首帧自己算的时候会拿到 NaN 半径
  // （顶点全 0 的占位线，如速度矢量初值），控制台刷「Computed radius is NaN」并让视锥剔除失效。
  g.computeBoundingSphere();
  const m = new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  return new THREE.Line(g, m);
}

function setLine(line: THREE.Line, points: readonly Vec3[]): void {
  const attr = line.geometry.getAttribute('position') as THREE.BufferAttribute;
  if (attr.count === points.length) {
    for (let i = 0; i < points.length; i += 1) attr.setXYZ(i, points[i][0], points[i][1], points[i][2]);
    attr.needsUpdate = true;
    line.geometry.computeBoundingSphere();
    return;
  }
  line.geometry.dispose();
  const arr = new Float32Array(points.length * 3);
  points.forEach((p, i) => {
    arr[i * 3] = p[0];
    arr[i * 3 + 1] = p[1];
    arr[i * 3 + 2] = p[2];
  });
  line.geometry.setAttribute('position', new THREE.BufferAttribute(arr, 3));
}

function ball(radius: number, color: number, emissive = 0.35): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.SphereGeometry(radius, 24, 18),
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: emissive, roughness: 0.35 }),
  );
}

function box(w: number, h: number, d: number, color: number, opacity = 1): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshStandardMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      roughness: 0.55,
      metalness: 0.1,
      side: THREE.DoubleSide,
    }),
  );
}

/** 两点之间画一根圆柱（键 / 横档 / 杆） */
function bondMesh(a: Vec3, b: Vec3, radius: number, color: number, opacity = 1): THREE.Mesh {
  const va = new THREE.Vector3(a[0], a[1], a[2]);
  const vb = new THREE.Vector3(b[0], b[1], b[2]);
  const dir = new THREE.Vector3().subVectors(vb, va);
  const len = dir.length();
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, Math.max(0.001, len), 10),
    new THREE.MeshStandardMaterial({ color, transparent: opacity < 1, opacity, roughness: 0.4 }),
  );
  mesh.position.copy(va).add(vb).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return mesh;
}

/** 线段末端加一个小箭头（用圆锥），让矢量方向真的看得见 */
function arrowHead(from: Vec3, to: Vec3, color: number): THREE.Mesh {
  const dir = new THREE.Vector3(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const len = dir.length();
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(0.1, Math.min(0.32, Math.max(0.14, len * 0.22)), 10),
    new THREE.MeshBasicMaterial({ color }),
  );
  cone.position.set(to[0], to[1], to[2]);
  if (len > 1e-6) cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  return cone;
}

function disposeGroup(root: THREE.Group): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    // THREE.Sprite 的 geometry 是整个 three 模块共享的一份：dispose 它会影响别的 Sprite，
    // 反复切实验还会不断触发 GPU buffer 重建。材质照常释放，几何体留给 three 自己管。
    if (mesh.geometry && !(obj as THREE.Sprite).isSprite) mesh.geometry.dispose();
    const mat = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else if (mat) mat.dispose();
  });
  root.clear();
}

/** 由 z 网格生成水平波面（x-z 平面，y = 高度），可每帧更新 y 分量 */
function surfaceMesh(data: ReturnType<typeof labSurfaceData>, color: number): THREE.Mesh {
  const { n, size, z } = data;
  const g = new THREE.BufferGeometry();
  const positions = new Float32Array(n * n * 3);
  const half = size / 2;
  for (let iy = 0; iy < n; iy += 1) {
    for (let ix = 0; ix < n; ix += 1) {
      const k = (iy * n + ix) * 3;
      positions[k] = (ix / (n - 1) - 0.5) * size;
      positions[k + 1] = z[iy * n + ix];
      positions[k + 2] = (iy / (n - 1) - 0.5) * size;
    }
  }
  const indices: number[] = [];
  for (let iy = 0; iy < n - 1; iy += 1) {
    for (let ix = 0; ix < n - 1; ix += 1) {
      const a = iy * n + ix;
      indices.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  }
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.18,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.86,
    roughness: 0.35,
    metalness: 0.05,
    flatShading: false,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.userData.surfaceN = n;
  return mesh;
}

function updateSurfaceY(mesh: THREE.Mesh, data: ReturnType<typeof labSurfaceData>): void {
  const attr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  if (attr.count !== data.n * data.n) return;
  for (let i = 0; i < data.z.length; i += 1) attr.setY(i, data.z[i]);
  attr.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
}

/** 通用骨架：所有实验共享一个 root，rebuild 时整组清空重建 */
abstract class BaseScene implements LabSceneHandle {
  readonly root = new THREE.Group();
  distance = 9;
  abstract rebuild(params: LabParams): void;
  abstract update(params: LabParams, state: LabState, t: number): void;
  protected clear(): void {
    disposeGroup(this.root);
  }
  dispose(): void {
    disposeGroup(this.root);
  }
  /** 子类复用：加地面参考线 */
  protected ground(y = -3): void {
    const line = lineFrom([[-6, y, 0], [6, y, 0]], C.axis, 0.8);
    this.root.add(line);
  }
}

// ============ 1. 单摆 ============
class PendulumScene extends BaseScene {
  distance = 8;
  private rod!: THREE.Line;
  private bob!: THREE.Mesh;
  private trail!: THREE.Line;
  private trailPts: Vec3[] = [];
  private readonly TRAIL_MAX = 150;
  rebuild(): void {
    this.clear();
    this.trailPts = [];
    const beam = box(3.2, 0.12, 0.12, C.axis);
    beam.position.y = 0.15;
    this.root.add(beam);
    this.root.add(ball(0.1, C.white, 0.1));
    this.rod = lineFrom([[0, 0, 0], [0, -2, 0]], C.cyan);
    this.bob = ball(0.28, C.amber, 0.5);
    const trailArr = new Float32Array(this.TRAIL_MAX * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(trailArr, 3));
    g.setDrawRange(0, 0);
    this.trail = new THREE.Line(g, new THREE.LineBasicMaterial({ color: C.rose, transparent: true, opacity: 0.75 }));
    this.root.add(this.rod, this.bob, this.trail);
  }
  update(p: LabParams, s: LabState): void {
    const pos = pendulumBob(p, s);
    setLine(this.rod, [[0, 0, 0], pos]);
    this.bob.position.set(pos[0], pos[1], pos[2]);
    const last = this.trailPts[this.trailPts.length - 1];
    if (!last || Math.hypot(last[0] - pos[0], last[1] - pos[1]) > 0.012) {
      this.trailPts.push(pos);
      if (this.trailPts.length > this.TRAIL_MAX) this.trailPts.shift();
      const attr = this.trail.geometry.getAttribute('position') as THREE.BufferAttribute;
      this.trailPts.forEach((pt, i) => attr.setXYZ(i, pt[0], pt[1], pt[2] - 0.02));
      attr.needsUpdate = true;
      this.trail.geometry.setDrawRange(0, this.trailPts.length);
      this.trail.geometry.computeBoundingSphere();
    }
  }
}

// ============ 2. 抛体 ============
class ProjectileScene extends BaseScene {
  distance = 11;
  private path!: THREE.Line;
  private shot!: THREE.Mesh;
  private vel!: THREE.Line;
  private velHead!: THREE.Mesh;
  rebuild(p: LabParams): void {
    this.clear();
    this.ground(0);
    const pts = projectilePath(p);
    this.path = lineFrom(pts, C.cyan, 0.9);
    this.shot = ball(0.22, C.amber, 0.6);
    this.vel = lineFrom([[0, 0, 0], [0, 0, 0]], C.rose);
    this.velHead = arrowHead([0, 0, 0], [0, 1, 0], C.rose);
    this.root.add(this.path, this.shot, this.vel, this.velHead);
  }
  update(p: LabParams, s: LabState): void {
    const pos = projectileBall(p, s);
    this.shot.position.set(pos[0], pos[1], pos[2]);
    const to: Vec3 = [pos[0] + s[2] * 0.14, pos[1] + s[3] * 0.14, 0];
    setLine(this.vel, [pos, to]);
    this.velHead.position.set(to[0], to[1], to[2]);
    const dir = new THREE.Vector3(s[2], s[3], 0);
    if (dir.length() > 1e-6) {
      this.velHead.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    }
  }
}

// ============ 3. 弹簧振子 ============
class SpringScene extends BaseScene {
  distance = 9;
  private coil!: THREE.Line;
  private block!: THREE.Mesh;
  rebuild(): void {
    this.clear();
    const ceiling = box(2, 0.14, 1, C.axis);
    ceiling.position.y = 2.7;
    this.coil = lineFrom(springShape({ amplitude: 1 } as LabParams, [0, 0]), C.cyan);
    this.block = box(1.15, 0.72, 1.15, C.blue, 0.95);
    const eq = lineFrom([[-2.6, -2.2, 0], [2.6, -2.2, 0]], C.axis, 0.55);
    this.root.add(ceiling, this.coil, this.block, eq);
  }
  update(p: LabParams, s: LabState): void {
    setLine(this.coil, springShape(p, s));
    this.block.position.set(0, -2.2 - s[0] * 0.9, 0);
  }
}

// ============ 4. 斜面 ============
class InclineScene extends BaseScene {
  distance = 10;
  private plane!: THREE.Mesh;
  private block!: THREE.Mesh;
  rebuild(p: LabParams): void {
    this.clear();
    this.ground(-2.75);
    const g = inclineGeometry(p, [0, 0]);
    this.plane = box(6.2, 0.16, 2.2, C.axis, 0.95);
    this.plane.position.set((g.start[0] + g.end[0]) / 2, (g.start[1] + g.end[1]) / 2 - 0.08, 0);
    this.plane.rotation.z = -g.angleRad;
    this.block = box(0.72, 0.56, 0.72, C.amber, 0.98);
    // 三条矢量：重力（下）、法向（垂直斜面）、摩擦（沿斜面向上）
    const c: Vec3 = [0, 0.2, 0];
    const down: Vec3 = [0, -1.7, 0];
    const normal: Vec3 = [Math.sin(g.angleRad) * 1.2, Math.cos(g.angleRad) * 1.2, 0];
    const friction: Vec3 = [Math.cos(g.angleRad) * 1.0, -Math.sin(g.angleRad) * 1.0, 0];
    this.root.add(
      this.plane,
      this.block,
      lineFrom([c, down], C.rose),
      arrowHead(c, down, C.rose),
      lineFrom([c, normal], C.cyan),
      arrowHead(c, normal, C.cyan),
      lineFrom([c, friction], C.violet),
      arrowHead(c, friction, C.violet),
    );
  }
  update(p: LabParams, s: LabState): void {
    const g = inclineGeometry(p, s);
    this.block.position.set(g.block[0], g.block[1], g.block[2]);
    this.block.rotation.z = -g.angleRad;
  }
}

// ============ 5. 折射 ============
class RefractionScene extends BaseScene {
  distance = 10;
  rebuild(p: LabParams): void {
    this.clear();
    const up = new THREE.Mesh(
      new THREE.PlaneGeometry(9, 9),
      new THREE.MeshStandardMaterial({ color: C.blue, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false }),
    );
    up.rotation.x = -Math.PI / 2;
    up.position.y = 0.001;
    const down = up.clone();
    down.position.y = -0.001;
    (down.material as THREE.MeshStandardMaterial) = new THREE.MeshStandardMaterial({
      color: C.violet, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false,
    });
    const border = lineFrom([[-4.5, 0, 0], [4.5, 0, 0]], C.white, 0.65);
    const r = refractionRays(p);
    this.root.add(up, down, border);
    this.root.add(lineFrom(r.normal, C.white, 0.45));
    this.addRay(r.incoming, C.amber);
    this.addRay(r.reflected, C.cyan);
    if (r.refracted) this.addRay(r.refracted, C.rose);
    else {
      // 全反射时给一条明确的提示线：沿界面向右的倏逝示意
      this.addRay([[0, 0, 0], [1.5, 0, 0]], C.rose);
    }
  }
  private addRay(pair: readonly [Vec3, Vec3], color: number): void {
    this.root.add(lineFrom(pair, color), arrowHead(pair[0], pair[1], color));
  }
  update(): void { /* 静态：参数变化走 rebuild */ }
}

// ============ 6. 水波干涉 ============
class InterferenceScene extends BaseScene {
  distance = 12;
  private mesh!: THREE.Mesh;
  rebuild(p: LabParams): void {
    this.clear();
    const d = labSurfaceData('interference', p, 0);
    this.mesh = surfaceMesh(d, C.cyan);
    this.root.add(this.mesh);
    const half = Math.max(0.1, p.separation) / 2;
    for (const x of [-half, half]) {
      const src = ball(0.16, C.amber, 0.8);
      src.position.set(x, 0.45, -d.size / 2);
      this.root.add(src);
    }
  }
  update(p: LabParams, _s: LabState, t: number): void {
    updateSurfaceY(this.mesh, labSurfaceData('interference', p, t));
  }
}

// ============ 7. 函数曲面 ============
class SurfaceScene extends BaseScene {
  distance = 11;
  private mesh!: THREE.Mesh;
  rebuild(p: LabParams): void {
    this.clear();
    const d = labSurfaceData('surface', p, 0);
    this.mesh = surfaceMesh(d, C.blue);
    this.root.add(this.mesh);
    const wire = new THREE.Mesh(
      this.mesh.geometry.clone(),
      new THREE.MeshBasicMaterial({ color: C.cyan, wireframe: true, transparent: true, opacity: 0.16 }),
    );
    this.root.add(wire);
    this.root.add(lineFrom([[-5, 0, 0], [5, 0, 0]], C.axis, 0.7));
    this.root.add(lineFrom([[0, 0, -5], [0, 0, 5]], C.axis, 0.7));
  }
  update(): void { /* 静态 */ }
}

// ============ 8. 圆锥截面 ============
class ConicScene extends BaseScene {
  distance = 11;
  rebuild(p: LabParams): void {
    this.clear();
    const c = conicSection(p);
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(c.cone.radius, c.cone.height, 48, 1, true),
      new THREE.MeshStandardMaterial({
        color: C.blue, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false,
      }),
    );
    cone.position.y = c.cone.height / 2;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(2 * c.plane.half, 2 * c.plane.half),
      new THREE.MeshStandardMaterial({
        color: C.violet, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
      }),
    );
    plane.rotation.x = -Math.PI / 2;
    plane.rotation.y = 0;
    // 平面方程 y = h + x·tanβ ⇒ 绕 z 轴转 β
    plane.rotation.set(-Math.PI / 2, 0, -c.plane.tiltRad);
    plane.position.set(0, c.plane.height, 0);
    this.root.add(cone, plane);
    if (c.upper.length > 1) this.root.add(lineFrom(c.upper, C.amber));
    if (c.lower.length > 1) this.root.add(lineFrom(c.lower, C.amber));
  }
  update(): void { /* 静态 */ }
}

// ============ 9. 分子 ============
class MoleculeScene extends BaseScene {
  distance = 8;
  rebuild(p: LabParams): void {
    this.clear();
    const m = moleculeModel(p);
    for (const [i, j, order] of m.bonds) {
      const a = m.atoms[i];
      const b = m.atoms[j];
      if (!a || !b) continue;
      const offset = order === 2 ? 0.09 : 0;
      this.root.add(bondMesh([a.pos[0], a.pos[1], a.pos[2] + offset], [b.pos[0], b.pos[1], b.pos[2] + offset], 0.055, C.white, 0.85));
      if (order === 2) {
        this.root.add(bondMesh([a.pos[0], a.pos[1], a.pos[2] - offset], [b.pos[0], b.pos[1], b.pos[2] - offset], 0.045, C.white, 0.7));
      }
    }
    for (const a of m.atoms) {
      const s = ball(a.radius, a.color, 0.3);
      s.position.set(a.pos[0], a.pos[1], a.pos[2]);
      this.root.add(s);
    }
  }
  update(): void { /* 静态，自转由 LabWindow 统一施加 */ }
}

// ============ 10. DNA ============
class DnaScene extends BaseScene {
  distance = 11;
  rebuild(p: LabParams): void {
    this.clear();
    const d = dnaModel(p);
    for (const [idx, pts] of [d.strandA, d.strandB].entries()) {
      const curve = new THREE.CatmullRomCurve3(pts.map((v) => new THREE.Vector3(v[0], v[1], v[2])));
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, Math.max(80, d.pairs * 8), 0.07, 8, false),
        new THREE.MeshStandardMaterial({ color: idx === 0 ? C.cyan : C.violet, emissive: idx === 0 ? C.cyan : C.violet, emissiveIntensity: 0.3 }),
      );
      this.root.add(tube);
    }
    for (const [a, b, kind] of d.rungs) {
      this.root.add(bondMesh(a, b, 0.035, kind === 0 ? C.amber : C.rose, 0.9));
      for (const end of [a, b]) {
        const s = ball(0.09, kind === 0 ? C.amber : C.rose, 0.5);
        s.position.set(end[0], end[1], end[2]);
        this.root.add(s);
      }
    }
  }
  update(p: LabParams, _s: LabState, t: number): void {
    this.root.rotation.y = t * Math.max(0, p.spin);
  }
}

// ============ 11. 通电直导线磁场 · 线框电磁感应（Valpha-fix13 富实验） ============
//
// 老师给的参考图里有什么，这里就真的画什么：中央电流箭头、左 × 右 ⊙ 的磁场符号阵列、
// 可平移的实线 / 虚线两个线框、r₁ / r₂ 距离标注、感应电流方向箭头。
// 所有方向都读 wireLoopPhysics() 的同一份符号（电流反向 → 整片 × / ⊙ 翻面），
// 所有数值都来自 lab-physics 的公式，不在这里另算一套，也不留「只是文字」的假组件。

/** 物理单位（m）→ 场景单位 */
const WIRE_SCALE = 20;

/** 字形贴图缓存：× / ⊙ / 顶点标签共用，避免每次 rebuild 重画 canvas */
const GLYPH_TEXTURES = new Map<string, THREE.CanvasTexture>();

function glyphTexture(text: string, color: string): THREE.CanvasTexture {
  const key = `${text}|${color}`;
  const hit = GLYPH_TEXTURES.get(key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = color;
    ctx.font = 'bold 90px "Segoe UI Symbol", "Noto Sans Symbols 2", "DejaVu Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 64, 68);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  GLYPH_TEXTURES.set(key, tex);
  return tex;
}

function glyph(text: string, color: string, size = 0.5, opacity = 1): THREE.Sprite {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: glyphTexture(text, color), transparent: true, opacity, depthWrite: false }),
  );
  s.scale.set(size, size, 1);
  return s;
}

/** 闭合矩形点集（五点，首末重合） */
function loopCorners(x1: number, x2: number, y1: number, y2: number): Vec3[] {
  return [[x1, y1, 0], [x2, y1, 0], [x2, y2, 0], [x1, y2, 0], [x1, y1, 0]];
}

class WireLoopScene extends BaseScene {
  distance = 15;
  private loopGroup!: THREE.Group;
  private induced!: THREE.Group;
  private measure1!: THREE.Line;
  private measure2!: THREE.Line;
  private label1!: THREE.Sprite;
  private label2!: THREE.Sprite;

  rebuild(p: LabParams): void {
    this.clear();
    // 与读数 HUD 同源：场景里的 r₁ / r₂ / 方向都取这一份物理结果
    const f = wireLoopPhysics(p, [0, 0]);
    const x1 = f.r1 * WIRE_SCALE;
    const x2 = f.r2 * WIRE_SCALE;
    const h = p.loopHeight * WIRE_SCALE;
    const y1 = -h / 2;
    const y2 = h / 2;
    const midX = (x1 + x2) / 2;

    // 纸面：让「× 入纸面 / ⊙ 出纸面」有明确的参照平面
    const paper = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 9),
      new THREE.MeshBasicMaterial({
        color: 0x0e1a33, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false,
      }),
    );
    paper.position.z = -0.6;
    this.root.add(paper);

    // 直导线（沿 y）+ 电流箭头：方向跟着参数真的翻转，不是换一行文字
    this.root.add(bondMesh([0, -4.2, 0], [0, 4.2, 0], 0.075, C.white));
    const from: Vec3 = [0, f.currentSign > 0 ? -3.2 : 3.2, 0.14];
    const to: Vec3 = [0, f.currentSign > 0 ? 3.2 : -3.2, 0.14];
    this.root.add(lineFrom([from, to], C.blue), arrowHead(from, to, C.blue));
    const iLabel = glyph('I', '#6aa9ff', 0.62);
    iLabel.position.set(0.55, 3.5, 0.2);
    this.root.add(iLabel);

    // 环绕导线的磁感线（xz 平面同心圆）：转视角就能看出磁场是绕着导线的，不是平面贴图
    for (const R of [1.4, 2.6, 3.8]) {
      const pts: Vec3[] = [];
      for (let i = 0; i <= 64; i += 1) {
        const a = (i / 64) * Math.PI * 2;
        pts.push([R * Math.cos(a), 0, R * Math.sin(a)]);
      }
      this.root.add(lineFrom(pts, C.violet, 0.22));
    }

    // × / ⊙ 磁场方向符号阵列：大小与亮度按 B ∝ 1/r 衰减，靠近导线更密更亮
    const cols = [1.05, 2.15, 3.25, 4.35];
    const rows = [-2.8, -1.4, 0, 1.4, 2.8];
    for (const side of [-1, 1]) {
      const sign = side > 0 ? f.rightSign : f.leftSign;
      const mark = sign > 0 ? '⊙' : '×';
      const color = sign > 0 ? '#6aa9ff' : '#b28bff';
      for (const cx of cols) {
        for (const cy of rows) {
          const rMeters = cx / WIRE_SCALE;
          const strength = Math.min(1, 0.14 / rMeters);
          const g = glyph(mark, color, 0.34 + 0.3 * strength, 0.4 + 0.6 * strength);
          g.position.set(side * cx, cy, -0.1);
          this.root.add(g);
        }
      }
    }

    // 起始位置 abcd（虚线感：半透明细线 + 角标），播放时留在原处作为对照
    this.root.add(lineFrom(loopCorners(x1, x2, y1, y2), C.amber, 0.42));
    const ghostLabels: ReadonlyArray<readonly [number, number, string]> = [
      [x1, y1, 'a'], [x2, y1, 'b'], [x2, y2, 'c'], [x1, y2, 'd'],
    ];
    for (const [lx, ly, name] of ghostLabels) {
      const g = glyph(name, '#ffc46b', 0.42, 0.85);
      g.position.set(lx + (lx < midX ? -0.32 : 0.32), ly + (ly < 0 ? -0.3 : 0.3), 0.1);
      this.root.add(g);
    }

    // 当前线框 a′b′c′d′（实线）：整体装进 group，每帧只平移 x，不重建几何
    this.loopGroup = new THREE.Group();
    this.loopGroup.add(lineFrom(loopCorners(x1, x2, y1, y2), C.cyan));
    const liveLabels: ReadonlyArray<readonly [number, number, string]> = [
      [x1, y1, 'a′'], [x2, y1, 'b′'], [x2, y2, 'c′'], [x1, y2, 'd′'],
    ];
    for (const [lx, ly, name] of liveLabels) {
      const dot = ball(0.075, C.cyan, 0.6);
      dot.position.set(lx, ly, 0.08);
      this.loopGroup.add(dot);
      const g = glyph(name, '#4fd1c5', 0.44);
      g.position.set(lx + (lx < midX ? -0.34 : 0.34), ly + (ly < 0 ? -0.3 : 0.3), 0.12);
      this.loopGroup.add(g);
    }
    // 感应电流方向箭头（跟着线框一起平移）
    this.induced = new THREE.Group();
    this.loopGroup.add(this.induced);
    if (Math.abs(f.emf) > 1e-15) this.addInducedArrows(f, x1, x2, y1, y2);
    this.root.add(this.loopGroup);

    // r₁ / r₂ 距离线：右端点每帧跟着线框更新，读数 HUD 给精确数值
    this.measure1 = lineFrom([[0, -3.35, 0.1], [x1, -3.35, 0.1]], C.amber, 0.75);
    this.measure2 = lineFrom([[0, -3.9, 0.1], [x2, -3.9, 0.1]], C.white, 0.5);
    this.label1 = glyph('r₁', '#ffc46b', 0.5);
    this.label2 = glyph('r₂', '#e8f1ff', 0.5);
    this.root.add(this.measure1, this.measure2, this.label1, this.label2);
    this.update(p, [0, 0]);
  }

  /** 四条边中点各一个方向箭头：ε>0 逆时针（从 +z 俯视），ε<0 顺时针 */
  private addInducedArrows(f: WireLoopPhysics, x1: number, x2: number, y1: number, y2: number): void {
    const ccw = f.emf > 0;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const L = Math.min(0.45, (x2 - x1) / 4);
    const seg = (a: Vec3, b: Vec3): void => {
      this.induced.add(lineFrom([a, b], C.rose), arrowHead(a, b, C.rose));
    };
    const z = 0.16;
    if (ccw) {
      seg([mx - L, y1, z], [mx + L, y1, z]);
      seg([x2, my - L, z], [x2, my + L, z]);
      seg([mx + L, y2, z], [mx - L, y2, z]);
      seg([x1, my + L, z], [x1, my - L, z]);
    } else {
      seg([mx + L, y1, z], [mx - L, y1, z]);
      seg([x2, my + L, z], [x2, my - L, z]);
      seg([mx - L, y2, z], [mx + L, y2, z]);
      seg([x1, my - L, z], [x1, my + L, z]);
    }
  }

  update(p: LabParams, state: LabState): void {
    const d = (state[1] ?? 0) * WIRE_SCALE;
    this.loopGroup.position.x = d;
    const x1 = p.r1 * WIRE_SCALE + d;
    const x2 = (p.r1 + p.loopWidth) * WIRE_SCALE + d;
    setLine(this.measure1, [[0, -3.35, 0.1], [x1, -3.35, 0.1]]);
    setLine(this.measure2, [[0, -3.9, 0.1], [x2, -3.9, 0.1]]);
    this.label1.position.set(x1 / 2, -3.05, 0.2);
    this.label2.position.set(x2 / 2, -4.2, 0.2);
  }
}

const FACTORY: Record<LabExperimentId, () => LabSceneHandle> = {
  pendulum: () => new PendulumScene(),
  projectile: () => new ProjectileScene(),
  spring: () => new SpringScene(),
  incline: () => new InclineScene(),
  refraction: () => new RefractionScene(),
  interference: () => new InterferenceScene(),
  surface: () => new SurfaceScene(),
  conic: () => new ConicScene(),
  molecule: () => new MoleculeScene(),
  dna: () => new DnaScene(),
  'wire-loop-induction': () => new WireLoopScene(),
};

export function createLabScene(id: LabExperimentId, params: LabParams): LabSceneHandle {
  const scene = FACTORY[id]();
  scene.rebuild(params);
  return scene;
}

/** 相机预设：视角按钮直接套用球坐标，保证「点一下就真的转过去」 */
export const LAB_CAMERA_PRESETS: Readonly<Record<string, { theta: number; phi: number }>> = {
  '等轴测': { theta: Math.PI / 4, phi: Math.PI / 3.1 },
  '正视': { theta: Math.PI / 2, phi: Math.PI / 2 },
  '侧视': { theta: 0, phi: Math.PI / 2 },
  '俯视': { theta: Math.PI / 2, phi: 0.12 },
  '仰视': { theta: Math.PI / 2, phi: Math.PI - 0.12 },
};

/** 把球坐标转成相机位置（供渲染层与自动验收共用一份算法） */
export function cameraPosition(theta: number, phi: number, distance: number, target: THREE.Vector3): THREE.Vector3 {
  const sinPhi = Math.sin(phi);
  return new THREE.Vector3(
    target.x + distance * sinPhi * Math.sin(theta),
    target.y + distance * Math.cos(phi),
    target.z + distance * sinPhi * Math.cos(theta),
  );
}
