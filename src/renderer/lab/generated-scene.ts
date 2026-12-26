/**
 * 场景 DSL → Three.js（fix6）。
 *
 * 只做一件事：把校验过的声明式场景变成可渲染的物体，并在每帧用当前参数/状态
 * 重新求值位置、朝向、尺寸。所有数值都来自 `lab-sim` 的表达式环境，不读 DOM、不碰 IPC。
 *
 * 几何策略：box / plane / sphere / cylinder 都用**单位几何 + scale**，
 * 这样尺寸写成表达式（随参数变化）时不用每帧重建 BufferGeometry，只改 scale。
 * line / arrow 的顶点确实依赖状态，逐帧更新（点数上限 120，代价可接受）。
 */
import * as THREE from 'three';
import type { LabObjectSpec, LabSceneSpec, Vec3Like } from '../../shared/lab-scene';
import { compileExpr } from '../../shared/lab-expr';
import {
  resolveDrag3D,
  defaultDragTrack,
  dragHandleAt,
  type LabDrag3DResolved,
  type DragVec3,
  type DragExprVec3,
} from '../../shared/lab-drag3d';
import { initialSceneState, sceneEnv } from '../../shared/lab-sim';
import type { LabParams } from '../../shared/lab-spec';

export interface GeneratedSceneHandle {
  root: THREE.Group;
  distance: number;
  dynamic: boolean;
  /**
   * Vbeta-fix1：3D 拖动手柄。Raycaster 只拾取这组对象，
   * 老师拖原子/键时不会误中背景网格或普通物体而变成转视角。
   */
  pickables: THREE.Object3D[];
  update(params: LabParams, state: readonly number[], t: number): void;
  dispose(): void;
}

/**
 * 从 Raycaster 命中的对象反查它的数值化拖动轨道。
 * 手柄是 Group（球 + 轨道线），命中的可能是子 Mesh，所以沿 parent 链向上找。
 */
export function dragSpecOf(hit: THREE.Object3D | null | undefined): LabDrag3DResolved | null {
  let cur: THREE.Object3D | null | undefined = hit;
  while (cur) {
    const r = cur.userData?.labDrag as LabDrag3DResolved | undefined;
    if (r) return r;
    cur = cur.parent;
  }
  return null;
}

type Env = Record<string, number>;
type Updater = (env: Env) => void;

const DEG = Math.PI / 180;

/**
 * 预编译的求值器。
 *
 * 为什么不在 `update` 里直接调 `evalLike`：那是每帧 × 每个坐标分量 × 每个物体，
 * 一帧上千次 Map 查找，3D 场景里这种热路径不该有字符串 key 的开销。
 * 构建物体时把表达式编译一次（走 `compileExpr` 的缓存），之后只闭包调用。
 */
type Evaluator = (env: Env) => number;

/**
 * 表达式求值出 NaN / Infinity（变量名拼错、除零、切会话时参数还没到位）时，
 * 绝不能把非有限值写进 position / scale / BufferAttribute：
 * Three.js 会算出 NaN 的包围球半径，控制台每帧刷 computeBoundingSphere 警告，
 * 视锥剔除也会失效。统一回退到安全值，并让该物体隐藏（各分支自己判 bad）。
 */
function fin(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

function makeEval(v: number | string | undefined, fallback: number): Evaluator {
  if (v === undefined) return () => fallback;
  if (typeof v === 'number') return () => v;
  const c = compileExpr(v);
  if (!c.ok) return () => Number.NaN;
  return (env) => {
    try {
      return c.expr.eval(env);
    } catch {
      return Number.NaN;
    }
  };
}

function vecEval(
  v: readonly (number | string)[] | undefined,
  fallback: readonly [number, number, number],
): [Evaluator, Evaluator, Evaluator] {
  return [
    makeEval(v?.[0], fallback[0]),
    makeEval(v?.[1], fallback[1]),
    makeEval(v?.[2], fallback[2]),
  ];
}

function material(color: string, opacity: number, emissive = false): THREE.MeshStandardMaterial {
  const c = new THREE.Color(color);
  return new THREE.MeshStandardMaterial({
    color: c,
    roughness: 0.55,
    metalness: 0.15,
    transparent: opacity < 0.999,
    opacity,
    emissive: emissive ? c.clone().multiplyScalar(0.25) : new THREE.Color(0x000000),
  });
}

/** 文字用 canvas 贴图做成 Sprite：WebGL 里能截到图，也不用引入字体文件 */
function makeLabel(text: string, color: string): THREE.Sprite {
  // Valpha-fix15：真机化学题「109.5°」、数学题「A₁ / D₁」的字号大过几何本身，
  // 一堆标签叠在原点就成了糊字。字号整体收小，长文本再按比例缩，让实体露出来。
  const fontPx = 42;
  const pad = 12;
  const probe = document.createElement('canvas');
  const pctx = probe.getContext('2d');
  const font = `600 ${fontPx}px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif`;
  if (pctx) pctx.font = font;
  const textW = pctx ? Math.ceil(pctx.measureText(text).width) : text.length * fontPx * 0.6;
  const w = Math.min(1024, Math.max(64, textW + pad * 2));
  const h = fontPx + pad * 2;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, w, h);
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(text, w / 2, h / 2);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  const k = 0.0048 * Math.min(1, 4 / Math.max(1, text.length));
  sprite.scale.set(w * k, h * k, 1);
  sprite.renderOrder = 20;
  return sprite;
}

function unitGeometry(kind: LabObjectSpec['kind']): THREE.BufferGeometry {
  switch (kind) {
    case 'sphere':
      return new THREE.SphereGeometry(1, 28, 20);
    case 'cylinder':
      return new THREE.CylinderGeometry(1, 1, 1, 24);
    case 'plane':
    case 'box':
    default:
      return new THREE.BoxGeometry(1, 1, 1);
  }
}

function buildObject(ob: LabObjectSpec): { node: THREE.Object3D; update: Updater; dispose: () => void } {
  const opacity = ob.opacity ?? 1;
  const color = ob.color ?? '#9fd2ff';
  const rot = ob.rot;

  if (ob.kind === 'line') {
    const pts = ob.points ?? [];
    const geo = new THREE.BufferGeometry();
    const arr = new Float32Array(Math.max(2, pts.length) * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const mat = new THREE.LineBasicMaterial({
      color: new THREE.Color(color),
      transparent: opacity < 0.999,
      opacity,
    });
    const line = new THREE.Line(geo, mat);
    // 顶点依赖状态，包围球每帧变；直接关掉视锥剔除，比每帧重算包围球便宜也更稳
    line.frustumCulled = false;
    // 折线顶点在构建期预编译，逐帧只做纯数值调用
    const ptsEval = pts.map((p) => vecEval(p, [0, 0, 0]));
    const update: Updater = (env) => {
      const count = pts.length;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      if (pos.count !== count) return;
      let bad = false;
      for (let i = 0; i < count; i += 1) {
        const [fx, fy, fz] = ptsEval[i]!;
        const x = fx(env);
        const y = fy(env);
        const z = fz(env);
        const ok = Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z);
        if (!ok) bad = true;
        // 即便这一帧要隐藏，也不能把 NaN 写进顶点缓冲 —— 包围球照样会算出 NaN
        pos.setXYZ(i, ok ? x : 0, ok ? y : 0, ok ? z : 0);
      }
      pos.needsUpdate = true;
      line.visible = !bad;
    };
    return {
      node: line,
      update,
      dispose: () => {
        geo.dispose();
        mat.dispose();
      },
    };
  }

  if (ob.kind === 'arrow') {
    const from = ob.from ?? ([0, 0, 0] as const);
    const to = ob.to ?? ([1, 0, 0] as const);
    const arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, new THREE.Color(color), 0.28, 0.16);
    const lineMat = arrow.line.material as THREE.LineBasicMaterial;
    lineMat.transparent = opacity < 0.999;
    lineMat.opacity = opacity;
    const coneMat = arrow.cone.material as THREE.MeshBasicMaterial;
    coneMat.transparent = opacity < 0.999;
    coneMat.opacity = opacity;
    const [fFx, fFy, fFz] = vecEval(from, [0, 0, 0]);
    const [tFx, tFy, tFz] = vecEval(to, [1, 0, 0]);
    const update: Updater = (env) => {
      const a: [number, number, number] = [fFx(env), fFy(env), fFz(env)];
      const b: [number, number, number] = [tFx(env), tFy(env), tFz(env)];
      // 端点算不出有限值就直接藏起来：把 1 当长度画一根假箭头比不画更误导
      if (![...a, ...b].every((c) => Number.isFinite(c))) {
        arrow.visible = false;
        return;
      }
      const dir = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const len = dir.length();
      if (!Number.isFinite(len) || len < 1e-6) {
        arrow.visible = false;
        return;
      }
      arrow.visible = true;
      arrow.position.set(a[0], a[1], a[2]);
      arrow.setDirection(dir.normalize());
      arrow.setLength(len, Math.min(0.4, len * 0.28), Math.min(0.24, len * 0.16));
    };
    return {
      node: arrow,
      update,
      dispose: () => {
        arrow.line.geometry.dispose();
        (arrow.line.material as THREE.Material).dispose();
        arrow.cone.geometry.dispose();
        (arrow.cone.material as THREE.Material).dispose();
      },
    };
  }

  if (ob.kind === 'axes') {
    const geo = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(18), 3);
    geo.setAttribute('position', pos);
    // 三根轴固定配色：X 红 / Y 绿 / Z 蓝
    const colors = new THREE.BufferAttribute(
      new Float32Array([1, 0.35, 0.35, 1, 0.35, 0.35, 0.4, 1, 0.45, 0.4, 1, 0.45, 0.45, 0.55, 1, 0.45, 0.55, 1]),
      3,
    );
    geo.setAttribute('color', colors);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true });
    const line = new THREE.LineSegments(geo, mat);
    line.frustumCulled = false;
    const at = ob.at ?? [0, 0, 0];
    const fLen = makeEval(ob.len ?? 3, 3);
    const [ax, ay, az] = vecEval(at, [0, 0, 0]);
    const update: Updater = (env) => {
      const rawLen = fLen(env);
      const L = Number.isFinite(rawLen) ? Math.min(20, Math.max(0.1, rawLen)) : 3;
      pos.setXYZ(0, 0, 0, 0);
      pos.setXYZ(1, L, 0, 0);
      pos.setXYZ(2, 0, 0, 0);
      pos.setXYZ(3, 0, L, 0);
      pos.setXYZ(4, 0, 0, 0);
      pos.setXYZ(5, 0, 0, L);
      pos.needsUpdate = true;
      line.position.set(fin(ax(env), 0), fin(ay(env), 0), fin(az(env), 0));
    };
    return {
      node: line,
      update,
      dispose: () => {
        geo.dispose();
        mat.dispose();
      },
    };
  }

  if (ob.kind === 'label') {
    const sprite = makeLabel(ob.text ?? '', color);
    const at = ob.at ?? [0, 0, 0];
    const [lx, ly, lz] = vecEval(at, [0, 0, 0]);
    const update: Updater = (env) => {
      sprite.position.set(fin(lx(env), 0), fin(ly(env), 0), fin(lz(env), 0));
    };
    return {
      node: sprite,
      update,
      dispose: () => {
        const m = sprite.material as THREE.SpriteMaterial;
        m.map?.dispose();
        m.dispose();
      },
    };
  }

  // box / plane / sphere / cylinder：单位几何 + scale
  const geo = unitGeometry(ob.kind);
  const mat = material(color, opacity, ob.kind === 'plane');
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  const size = ob.size;
  const at = ob.at ?? [0, 0, 0];

  const [ax, ay, az] = vecEval(at, [0, 0, 0]);
  const [rx, ry, rz] = vecEval(rot, [0, 0, 0]);
  const [sx, sy, sz] = vecEval(size, [1, 1, 1]);
  const fR = makeEval(ob.r, ob.kind === 'sphere' ? 0.5 : 0.3);
  const fH = makeEval(ob.h, 1);

  // 「取不到有限值就隐藏」，比显示一个跑到天外的怪形状诚实（fin 定义见文件顶部）。
  const update: Updater = (env) => {
    const px = ax(env);
    const py = ay(env);
    const pz = az(env);
    let bad = !Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz);
    mesh.position.set(fin(px, 0), fin(py, 0), fin(pz, 0));
    if (rot) {
      mesh.rotation.set(fin(rx(env), 0) * DEG, fin(ry(env), 0) * DEG, fin(rz(env), 0) * DEG);
    }
    if (ob.kind === 'sphere') {
      const r = fR(env);
      if (!Number.isFinite(r) || r <= 0) bad = true;
      const rr = Math.max(1e-3, fin(r, 0.5));
      mesh.scale.set(rr, rr, rr);
    } else if (ob.kind === 'cylinder') {
      const r = fR(env);
      const h = fH(env);
      if (!Number.isFinite(r) || r <= 0 || !Number.isFinite(h) || h <= 0) bad = true;
      mesh.scale.set(Math.max(1e-3, fin(r, 0.3)), Math.max(1e-3, fin(h, 1)), Math.max(1e-3, fin(r, 0.3)));
    } else {
      const a = sx(env);
      const b = sy(env);
      const c = sz(env);
      if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || a <= 0 || b <= 0 || c <= 0) bad = true;
      mesh.scale.set(Math.max(1e-3, fin(a, 1)), Math.max(1e-3, fin(b, 1)), Math.max(1e-3, fin(c, 1)));
    }
    mesh.visible = !bad;
  };

  return {
    node: mesh,
    update,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}

/** 用初值状态估一个相机距离：物体摊得越开，镜头越远 */
function estimateDistance(spec: LabSceneSpec, params: LabParams): number {
  // 同样要用真实初值，否则坐标里引用了状态的物体会被当成原点，镜头贴得太近
  const env = sceneEnv(spec, params, initialSceneState(spec, params), 0);
  let maxAbs = 1;
  for (const ob of spec.objects) {
    const pts: Array<readonly (number | string)[]> = [];
    if (ob.at) pts.push(ob.at);
    if (ob.from) pts.push(ob.from);
    if (ob.to) pts.push(ob.to);
    if (ob.points) pts.push(...ob.points);
    for (const p of pts) {
      const [fx, fy, fz] = vecEval(p, [0, 0, 0]);
      for (const c of [fx(env), fy(env), fz(env)]) {
        if (Number.isFinite(c)) maxAbs = Math.max(maxAbs, Math.abs(c));
      }
    }
  }
  // fix15：下限 7 会把「主体只占 1~2 个单位」的生成场景推得太远，符号阵列更糊。
  // 收紧到 5.5 并略增系数，兼顾「小场景看得清」与「大正方体不被裁切」。
  return Math.min(34, Math.max(5.5, maxAbs * 2.3));
}

export function createGeneratedScene(spec: LabSceneSpec, params: LabParams): GeneratedSceneHandle {
  const root = new THREE.Group();
  const updaters: Updater[] = [];
  const disposers: Array<() => void> = [];

  /**
   * Valpha-fix15：真机化学题把同一处原子标注写了两遍——`polyhedron.labels` 自动展开一组
   * C/H，模型又在 objects 里手写一组 C/H，坐标几乎重合，画面中央就糊成一团蓝字。
   * 提示词管不住模型的手，所以在渲染层做学科中立的去重：
   * 同文本 + 初始位置极近 + 无条件显隐的 label，只保留第一个。
   * 带 when 的（glyph 展开的 × / ⊙ 互斥符号组）一律不动，避免把条件显隐弄坏。
   */
  const env0 = sceneEnv(spec, params, initialSceneState(spec, params), 0);
  const keptLabels: Array<{ text: string; p: [number, number, number] }> = [];
  const isDuplicateLabel = (ob: LabObjectSpec): boolean => {
    if (ob.kind !== 'label' || ob.when) return false;
    const at = ob.at ?? [0, 0, 0];
    const p: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < 3; i += 1) {
      const v = at[i];
      let n = 0;
      if (typeof v === 'number') n = v;
      else if (typeof v === 'string') {
        const c = compileExpr(v);
        if (c.ok) { try { n = c.expr.eval(env0); } catch { n = 0; } }
      }
      p[i] = Number.isFinite(n) ? n : 0;
    }
    const text = ob.text ?? '';
    const hit = keptLabels.some(
      (k) => k.text === text && Math.hypot(k.p[0] - p[0], k.p[1] - p[1], k.p[2] - p[2]) < 0.45,
    );
    if (!hit) keptLabels.push({ text, p });
    return hit;
  };

  for (const ob of spec.objects) {
    if (isDuplicateLabel(ob)) continue;
    try {
      const built = buildObject(ob);
      root.add(built.node);
      /**
       * fix14：条件显隐。
       *
       * 复合原语 glyph 把「I>0 显示 ×、I<0 显示 ⊙」展开成两组带互斥 when 的 label；
       * 模型也能给任意物体写 when 做「拖参数时辅助线出现/消失」。
       * 编译一次、每帧只闭包求值；cond 表达式非法或算不出有限值时按「显示」处理，
       * 免得一个坏条件把整片组件藏掉（结构层宽容）。
       */
      const cond = ob.when ? compileExpr(ob.when, 'cond') : null;
      if (cond?.ok) {
        const c = cond.expr;
        updaters.push((env) => {
          // 复位到可见再求值：label / axes 的 update 不碰 visible，
          // 若不复位，上一帧被条件藏掉的组件这帧就再也回不来了。
          built.node.visible = true;
          built.update(env);
          let on = 1;
          try {
            on = c.eval(env);
          } catch {
            on = 1;
          }
          if (Number.isFinite(on) && on <= 0) built.node.visible = false;
        });
      } else {
        updaters.push(built.update);
      }
      disposers.push(built.dispose);
    } catch (e) {
      // 单个物体建不出来不该毁掉整场实验：跳过并继续
      console.warn('[lab] 跳过无法构建的物体', ob.kind, e);
    }
  }

  /**
   * Vbeta-fix1：3D 图上的可拖手柄。
   *
   * 只认 LabSceneSpec 顶层的 drags，不看 objects —— 复合原语展开后 objects 下标会漂移，
   * 挂在物体上的拖动声明根本活不到渲染层。手柄自带世界坐标轨道，拖它只做一件事：
   * 把射线与相机朝向平面的交点投影到轨道，换算成参数值写回；物体坐标表达式引用
   * 同一个参数，下一帧自然跟着动（化学键长、键角、动点都是这个机制）。
   */
  const pickables: THREE.Object3D[] = [];
  const evalDragVec = (v: DragExprVec3 | undefined, fb: DragVec3): DragVec3 => {
    if (!v) return fb;
    try {
      const e = vecEval(v as Vec3Like, [fb[0], fb[1], fb[2]]);
      return [e[0](env0), e[1](env0), e[2](env0)];
    } catch {
      return fb;
    }
  };
  for (const d of spec.drags ?? []) {
    const ps = spec.params.find((p) => p.key === d.param);
    if (!ps) continue;
    const at = evalDragVec(d.at, [0, 0, 0]);
    const track =
      d.from && d.to
        ? { from: evalDragVec(d.from, [0, 0, 0]), to: evalDragVec(d.to, [1, 0, 0]) }
        : defaultDragTrack(at, d.axis ?? 'x', d.span ?? 2.2);
    const resolved = resolveDrag3D({
      param: d.param,
      label: d.label,
      at,
      ...track,
      min: ps.min,
      max: ps.max,
      step: ps.step,
    });
    if (!resolved) continue;
    try {
      const group = new THREE.Group();
      group.userData.labDrag = resolved;

      // 轨道：让老师一眼看出能往哪个方向拖
      const trackGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(resolved.from[0], resolved.from[1], resolved.from[2]),
        new THREE.Vector3(resolved.to[0], resolved.to[1], resolved.to[2]),
      ]);
      const trackMat = new THREE.LineBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.38 });
      const trackLine = new THREE.Line(trackGeo, trackMat);
      trackLine.frustumCulled = false;
      group.add(trackLine);

      // 手柄：亮黄色球 + 自发光，深色背景上和原子球区分得开
      const handleGeo = new THREE.SphereGeometry(0.26, 20, 14);
      const handleMat = new THREE.MeshStandardMaterial({
        color: 0xffd166,
        emissive: 0x8a5a00,
        emissiveIntensity: 0.55,
        roughness: 0.35,
      });
      const handle = new THREE.Mesh(handleGeo, handleMat);
      handle.userData.labDrag = resolved;
      group.add(handle);
      root.add(group);
      pickables.push(handle);
      disposers.push(() => {
        trackGeo.dispose();
        trackMat.dispose();
        handleGeo.dispose();
        handleMat.dispose();
      });

      // 每帧按当前参数值摆手柄；与 LabWindow 的 projectDragValue 用的是同一条轨道
      updaters.push((env) => {
        const v = env[d.param];
        const p = dragHandleAt(resolved, Number.isFinite(v) ? v : ps.def);
        handle.position.set(p[0], p[1], p[2]);
      });
    } catch (e) {
      // 单个手柄建不出来不该毁掉整场实验
      console.warn('[lab] 跳过无法构建的 3D 拖动手柄', d.param, e);
    }
  }

  const dynamic = Boolean(spec.motion && spec.motion.state.length > 0);
  const distance = estimateDistance(spec, params);

  // 首帧先摆一次，避免打开瞬间所有物体挤在原点。
  // 注意：必须传**真实初值**而不是空数组——坐标里引用了状态变量（如 s），
  // 空数组会让 s 变成未知变量求值出 NaN，进而写出 NaN 顶点、boundingSphere 半径变 NaN、
  // 视锥剔除失效（物体在不在视口里都被判为可见），控制台还会刷
  // "Computed radius is NaN"。这是实际踩过的坑，不是理论担忧。
  const initState = initialSceneState(spec, params);
  const initEnv = sceneEnv(spec, params, initState, 0);
  for (const u of updaters) {
    try {
      u(initEnv);
    } catch {
      /* 单个物体求值失败不影响其余 */
    }
  }

  return {
    root,
    distance,
    dynamic,
    pickables,
    update(nextParams, state, t) {
      const env = sceneEnv(spec, nextParams, state, t);
      for (const u of updaters) {
        try {
          u(env);
        } catch {
          /* 同上 */
        }
      }
    },
    dispose() {
      for (const d of disposers) {
        try {
          d();
        } catch {
          /* ignore */
        }
      }
      root.clear();
    },
  };
}
