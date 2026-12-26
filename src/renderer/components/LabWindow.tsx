/**
 * LabWindow.tsx —— Valpha-fix5「3D 可互动实验台」窗口根组件。
 *
 * 老师要的不是一张会动的图，是**能上手玩的实验**：
 *  - 左键拖拽转视角、滚轮缩放、右键/Shift 拖拽平移（自实现轨道控制，不依赖 examples 包）；
 *  - 每条参数都是滑块 / 下拉，改动立刻驱动 `rebuild()` 重建几何或 `update()` 改变换；
 *  - 读数区是 `labReadouts()` 从真实状态向量算出来的数值，不是写死的文案；
 *  - 播放 / 暂停 / 单步 / 复位 / 变速，时间只由 rAF 的 dt 推进，物理用 RK4 积分；
 *  - 11 个实验一键切换，切错、WebGL 不可用、模型失败都有中文可读的兜底，不白屏。
 *
 * 首帧规格三保险：主进程 showLab 推送 + did-finish-load 补发 + 这里 `lab.current()` 主动拉一次。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import {
  LAB_CAMERA_PRESETS,
  cameraPosition,
  createLabScene,
  type LabSceneHandle,
} from '../lab/scenes';
import { createGeneratedScene, type GeneratedSceneHandle } from '../lab/generated-scene';
import { composeSnapshotBlob } from '../lab/snapshot';
import {
  LAB_EXPERIMENTS,
  defaultLabParams,
  getLabExperiment,
  optionIndexOf,
  optionValueAt,
  type LabExperiment,
  type LabExperimentId,
  type LabParams,
  type LabSession,
} from '../../shared/lab-spec';
import {
  advanceLab,
  initialLabState,
  labReadouts,
  type LabReadout,
  type LabState,
} from '../../shared/lab-physics';
import { type LabSceneSpec, validateLabSceneSpec } from '../../shared/lab-scene';
import {
  advanceScene,
  initialSceneState,
  sceneIsDynamic,
  sceneReadouts,
  sceneStopped,
} from '../../shared/lab-sim';
import './LabWindow.css';

/** 只有这四类实验随时间演化；静态实验的播放键改为「自动旋转」 */
const STATIC_IDS = new Set<LabExperimentId>(['refraction', 'surface', 'conic', 'molecule']);
const SPEEDS = [0.25, 0.5, 1, 2] as const;

const SUBJECT_LABELS: Readonly<Record<string, string>> = {
  math: '数学',
  physics: '物理',
  chemistry: '化学',
  biology: '生物',
};

/** 生成场景的默认参数：取 spec 里每个参数的 def，保证滑块初值一定在范围内 */
function sceneDefaultParams(spec: LabSceneSpec): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of spec.params) out[p.key] = p.def;
  return out;
}

interface Probe {
  ready: boolean;
  webgl: boolean;
  experiment: LabExperimentId;
  params: Record<string, number>;
  t: number;
  camera: { x: number; y: number; z: number };
  theta: number;
  phi: number;
  distance: number;
  playing: boolean;
  frame: number;
  drawCalls: number;
  triangles: number;
  readouts: LabReadout[];
  error: string | null;
  /** fix6：当前是不是「AI 按题生成」的场景 */
  generated: boolean;
  sceneTitle: string | null;
  sceneObjects: number;
}

function formatReadout(r: LabReadout): string {
  if (typeof r.value !== 'number') return r.value;
  if (!Number.isFinite(r.value)) return '—';
  return `${r.value.toFixed(r.digits ?? 2)}${r.unit ? ` ${r.unit}` : ''}`;
}

function subjectClass(subject: string): string {
  return `lab-subject lab-subject-${subject}`;
}

export function LabWindow(): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [experimentId, setExperimentId] = useState<LabExperimentId>('pendulum');
  const [params, setParams] = useState<LabParams>(() => defaultLabParams('pendulum'));
  const [session, setSession] = useState<LabSession | null>(null);
  /** 非 null = 正在展示「AI 按题生成」的场景；null = 内置实验 */
  const [sceneSpec, setSceneSpec] = useState<LabSceneSpec | null>(null);
  const [note, setNote] = useState('正在载入实验…');
  const [source, setSource] = useState<'local' | 'ai'>('local');
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(1);
  const [autoRotate, setAutoRotate] = useState(true);
  const [gridOn, setGridOn] = useState(true);
  const [preset, setPreset] = useState('等轴测');
  const [t, setT] = useState(0);
  const [readouts, setReadouts] = useState<LabReadout[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // —— rAF 循环读的是 ref，否则每次 setState 都会重建渲染循环 ——
  const paramsRef = useRef<LabParams>(params);
  const stateRef = useRef<LabState>(initialLabState('pendulum', params));
  const tRef = useRef(0);
  const playingRef = useRef(playing);
  const speedRef = useRef<number>(speed);
  const autoRotateRef = useRef(autoRotate);
  const stepOnceRef = useRef(false);
  const frameRef = useRef(0);
  const sceneRef = useRef<LabSceneHandle | null>(null);
  const genRef = useRef<GeneratedSceneHandle | null>(null);
  const specRef = useRef<LabSceneSpec | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const gridRef = useRef<THREE.GridHelper | null>(null);
  const readoutsRef = useRef<LabReadout[]>([]);
  const orbitRef = useRef({
    theta: LAB_CAMERA_PRESETS['等轴测'].theta,
    phi: LAB_CAMERA_PRESETS['等轴测'].phi,
    distance: 9,
    target: new THREE.Vector3(0, 0, 0),
  });
  const errorRef = useRef<string | null>(null);
  /** fix16：叉掉题解后 rAF 循环空转，不再渲染 / 推进物理；下次点球由 applySession 复位 */
  const stoppedRef = useRef(false);

  paramsRef.current = params;
  playingRef.current = playing;
  speedRef.current = speed;
  autoRotateRef.current = autoRotate;
  errorRef.current = error;

  /**
   * 标题区 / 参数区展示的「实验说明」。
   * AI 按题生成时没有内置实验条目，这里把场景 spec 适配成同样的形状，
   * 界面代码不用为两条链路各写一套渲染分支。
   */
  const viewSpec: LabExperiment = useMemo(() => {
    if (sceneSpec) {
      return {
        id: experimentId,
        title: sceneSpec.title,
        subject: sceneSpec.subject,
        subjectLabel: SUBJECT_LABELS[sceneSpec.subject] ?? '综合',
        brief: sceneSpec.brief,
        principle: sceneSpec.principle || '（模型未给出公式，请对照题目核对）',
        hint: sceneSpec.hint || '拖参数滑块看规律；左键拖动画布转视角，滚轮缩放。',
        params: sceneSpec.params,
        dynamic: sceneIsDynamic(sceneSpec),
      };
    }
    const base = getLabExperiment(experimentId) ?? LAB_EXPERIMENTS[0];
    // Valpha-fix14：不再有 `overrides` 题文覆盖。按题生成的标题/题文来自
    // `sceneSpec`（模型实时 DSL，见上方分支）；内置实验就用它自己的说明，
    // 不贴一层模板文案冒充「这道题」。
    return base;
  }, [sceneSpec, experimentId, session]);

  /**
   * 切换实验时把相机送回等轴测。
   *
   * 这不是「顺手优化」：老师上一个实验可能停在俯视，切到分子 / DNA 时若沿用俯视，
   * 水分子会被压成一条直线、双螺旋会被看成一个同心圆——学生会以为分子是线性的。
   * 每个实验都以能看出三维结构的默认视角开场，之后老师再自己转。
   */
  function resetView(): void {
    const p = LAB_CAMERA_PRESETS['等轴测'];
    const o = orbitRef.current;
    o.theta = p.theta;
    o.phi = p.phi;
    o.target.set(0, 0, 0);
    setPreset('等轴测');
    const cam = cameraRef.current;
    if (cam) {
      cam.position.copy(cameraPosition(o.theta, o.phi, o.distance, o.target));
      cam.lookAt(o.target);
    }
  }

  /** 套用一次主进程推来的会话：可能带回「AI 按题生成」的场景，也可能是内置实验 */
  const applySession = useCallback((s: LabSession) => {
    // fix16：主进程重新下发题解 = 新的一次点球，解除上一次「叉掉」的停止态
    stoppedRef.current = false;
    if (s.scene) {
      // 主进程已经校验过一遍，这里再校验一次：跨进程传过来的数据不能默认可信
      const v = validateLabSceneSpec(s.scene, { strictVars: true });
      if (!v.ok) {
        setNote(`AI 生成的场景校验未通过（${v.reason}），已保留当前实验。`);
        return;
      }
      const merged = { ...sceneDefaultParams(v.spec), ...s.params };
      specRef.current = v.spec;
      // 先把状态复位再让场景重建：重建时首帧要用初值摆物体，
      // 顺序反了就会用上一个实验的状态去求值（变量名对不上 → NaN 顶点）
      stateRef.current = initialSceneState(v.spec, merged);
      tRef.current = 0;
      setT(0);
      // 上一场实验停在终点（如「木块滑到底自动暂停」）不应把新场景也冻住，
      // 否则老师点球换来一道新题，画面却一动不动。
      playingRef.current = true;
      setPlaying(true);
      // 播放速度也归 1×：老师上一场调过 4×，新题直接飞到底就白生成了
      speedRef.current = 1;
      setSpeed(1);
      setSceneSpec(v.spec);
      setSession(s);
      setParams(merged);
      paramsRef.current = merged;
      setSource('ai');
      setNote(s.note);
      resetView();
      return;
    }

    const found = getLabExperiment(s.experiment);
    if (!found) {
      setNote(`收到了未知实验「${String(s.experiment).slice(0, 24)}」，已保留当前实验。`);
      return;
    }
    const merged = { ...defaultLabParams(found.id), ...s.params };
    specRef.current = null;
    setSceneSpec(null);
    setSession(s);
    setExperimentId(found.id);
    setParams(merged);
    paramsRef.current = merged;
    stateRef.current = initialLabState(found.id, merged);
    tRef.current = 0;
    setT(0);
    // 重新打开的题解要从头演示，不能沿用上一次「叉掉」时的暂停态
    playingRef.current = true;
    setPlaying(true);
    setSource(s.source);
    setNote(s.note);
    resetView();
  }, []);

  // 首帧拉 + 订阅推送（两条路互补，任一条通就不白屏）
  useEffect(() => {
    let alive = true;
    const off = window.aibar.lab.onSpec((s) => {
      if (alive && s && typeof s.experiment === 'string') applySession(s);
    });
    // fix16：主进程「叉掉题解」→ 停播放 / 停动画 / 停生成等待态
    const offStop = window.aibar.lab.onStop(() => {
      if (!alive) return;
      stoppedRef.current = true;
      playingRef.current = false;
      setPlaying(false);
      setAiBusy(false);
      setToast(null);
      setNote('已停止题解（球还在，再点一次会按当前屏幕重新生成）');
    });
    void window.aibar.lab
      .current()
      .then((s) => {
        if (alive && s && typeof s.experiment === 'string') applySession(s);
        else if (alive) setNote('已载入内置实验（可直接在左侧切换）');
      })
      .catch((e: unknown) => {
        if (alive) setNote(`读取实验配置失败，已使用内置实验：${e instanceof Error ? e.message : String(e)}`);
      });
    return () => {
      alive = false;
      off();
      offStop();
    };
  }, [applySession]);

  /** 相机球坐标 → 位置，供视角预设与鼠标拖拽共用 */
  const applyCamera = useCallback(() => {
    const cam = cameraRef.current;
    if (!cam) return;
    const o = orbitRef.current;
    cam.position.copy(cameraPosition(o.theta, o.phi, o.distance, o.target));
    cam.lookAt(o.target);
  }, []);

  // —— Three.js 生命周期：只在切换实验时重建 ——
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        // 截图要能读到画布内容；关掉它会得到一张全黑的 PNG
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
    } catch (e) {
      setError(
        `WebGL 初始化失败，3D 实验无法渲染。${e instanceof Error ? e.message : String(e)}` +
          ' 常见原因：显卡驱动过旧、系统关闭了硬件加速。请在「设置 → 通用」确认后重启应用，或更新显卡驱动。',
      );
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x0a1020, 1);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x0a1020, 22, 46);
    scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(6, 10, 8);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x6aa9ff, 0.7);
    fill.position.set(-7, -3, -6);
    scene.add(fill);
    scene.add(new THREE.HemisphereLight(0x9fc4ff, 0x101828, 0.6));

    const grid = new THREE.GridHelper(16, 16, 0x35507a, 0x1e2b42);
    grid.position.y = -3.2;
    grid.visible = gridOn;
    scene.add(grid);
    gridRef.current = grid;
    const axes = new THREE.AxesHelper(3.2);
    axes.position.y = -3.18;
    scene.add(axes);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    cameraRef.current = camera;
    // fix6：有生成场景就走生成场景，否则回内置实验。两条链路共用同一套相机 / 光照 / 轨道控制。
    let labScene: LabSceneHandle | null = null;
    let gen: GeneratedSceneHandle | null = null;
    if (sceneSpec) {
      gen = createGeneratedScene(sceneSpec, paramsRef.current);
      scene.add(gen.root);
      genRef.current = gen;
      orbitRef.current.distance = gen.distance;
    } else {
      labScene = createLabScene(experimentId, paramsRef.current);
      scene.add(labScene.root);
      sceneRef.current = labScene;
      orbitRef.current.distance = labScene.distance;
    }
    applyCamera();

    const resize = (): void => {
      const w = Math.max(1, stage.clientWidth);
      const h = Math.max(1, stage.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);

    // —— 自实现轨道控制：左键转、滚轮缩放、右键/Shift 平移 ——
    let dragging = false;
    let panning = false;
    let lastX = 0;
    let lastY = 0;
    const onDown = (e: PointerEvent): void => {
      dragging = true;
      panning = e.button === 2 || e.shiftKey;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onMove = (e: PointerEvent): void => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      const o = orbitRef.current;
      if (panning) {
        const scale = o.distance * 0.0016;
        o.target.x -= dx * scale;
        o.target.y += dy * scale;
      } else {
        o.theta -= dx * 0.008;
        o.phi = Math.min(Math.PI - 0.05, Math.max(0.05, o.phi - dy * 0.008));
      }
      applyCamera();
    };
    const onUp = (e: PointerEvent): void => {
      dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    };
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const o = orbitRef.current;
      o.distance = Math.min(40, Math.max(2.5, o.distance * (e.deltaY > 0 ? 1.09 : 0.92)));
      applyCamera();
    };
    const onContext = (e: MouseEvent): void => e.preventDefault();
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('contextmenu', onContext);

    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const loop = (now: number): void => {
      raf = requestAnimationFrame(loop);
      // fix16：题解被叉掉后彻底停渲染 / 停物理 / 停自转，隐藏窗口不再空转 WebGL
      if (stoppedRef.current) return;
      const rawDt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const step = stepOnceRef.current;
      const dt = step ? 1 / 60 : playingRef.current ? rawDt * speedRef.current : 0;
      stepOnceRef.current = false;
      if (dt > 0) {
        const specNow = specRef.current;
        if (specNow && gen) {
          stateRef.current = advanceScene(specNow, paramsRef.current, stateRef.current, tRef.current, dt);
        } else {
          stateRef.current = advanceLab(experimentId, paramsRef.current, stateRef.current, dt);
        }
        tRef.current += dt;
        // 停止条件命中（例如木块滑到斜面底端）就自动暂停，免得越界后还在空算
        if (specNow && gen && sceneStopped(specNow, paramsRef.current, stateRef.current, tRef.current)) {
          playingRef.current = false;
          setPlaying(false);
        }
      }
      const p = paramsRef.current;
      if (gen) gen.update(p, stateRef.current, tRef.current);
      else labScene?.update(p, stateRef.current, tRef.current);
      if (autoRotateRef.current) {
        // DNA 自己按 spin 转，静态实验靠这里慢慢自转；动态物理实验不叠加，免得读数对应不上
        if (gen) {
          if (!gen.dynamic) gen.root.rotation.y = tRef.current * 0.12;
        } else if (labScene && STATIC_IDS.has(experimentId)) {
          labScene.root.rotation.y = tRef.current * 0.12;
        }
      }
      grid.visible = gridRef.current?.visible ?? true;
      renderer.render(scene, camera);
      frameRef.current += 1;
      if (now - lastUi > 110) {
        lastUi = now;
        const specNow = specRef.current;
        const r =
          specNow && gen
            ? sceneReadouts(specNow, p, stateRef.current, tRef.current)
            : labReadouts(experimentId, p, stateRef.current, tRef.current);
        readoutsRef.current = r;
        setReadouts(r);
        setT(tRef.current);
      }
    };
    raf = requestAnimationFrame(loop);

    // 只读验收探针：给 headless Chromium 的真机式验证读相机、帧数、webgl 状态
    const probeHost = window as unknown as Record<string, unknown>;
    probeHost.__aibarLabProbe = (): Probe => {
      const o = orbitRef.current;
      return {
        ready: true,
        webgl: Boolean(renderer.getContext()),
        experiment: experimentId,
        params: { ...paramsRef.current },
        t: tRef.current,
        camera: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
        theta: o.theta,
        phi: o.phi,
        distance: o.distance,
        playing: playingRef.current,
        frame: frameRef.current,
        drawCalls: renderer.info.render.calls,
        triangles: renderer.info.render.triangles,
        readouts: readoutsRef.current,
        error: errorRef.current,
        generated: Boolean(gen),
        sceneTitle: specRef.current?.title ?? null,
        sceneObjects: specRef.current?.objects.length ?? 0,
      };
    };

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
      delete probeHost.__aibarLabProbe;
      labScene?.dispose();
      gen?.dispose();
      genRef.current = null;
      sceneRef.current = null;
      gridRef.current = null;
      cameraRef.current = null;
      rendererRef.current = null;
      grid.geometry.dispose();
      (grid.material as THREE.Material).dispose();
      axes.geometry.dispose();
      (axes.material as THREE.Material).dispose();
      renderer.dispose();
    };
    // 参数变化不重建循环：由下面的 effect 调 rebuild
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [experimentId, sceneSpec, applyCamera]);

  // 参数变化：内置实验重建几何 + 复位物理状态；生成场景只复位状态（几何每帧按参数求值）
  useEffect(() => {
    const specNow = specRef.current;
    if (specNow) {
      stateRef.current = initialSceneState(specNow, params);
      tRef.current = 0;
      setT(0);
      return;
    }
    const s = sceneRef.current;
    if (!s) return;
    s.rebuild(params);
    stateRef.current = initialLabState(experimentId, params);
    tRef.current = 0;
    setT(0);
  }, [params, experimentId]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.visible = gridOn;
  }, [gridOn]);

  const chooseExperiment = useCallback((id: LabExperimentId) => {
    const next = defaultLabParams(id);
    specRef.current = null;
    setSceneSpec(null);
    setExperimentId(id);
    setParams(next);
    paramsRef.current = next;
    stateRef.current = initialLabState(id, next);
    tRef.current = 0;
    setT(0);
    setSource('local');
    setNote('内置实验：拖参数滑块、左键拖动画布转视角、滚轮缩放。');
    resetView();
    setSession((prev) =>
      prev ? { ...prev, experiment: id, params: next, source: 'local', scene: undefined } : prev,
    );
  }, []);

  const setParam = useCallback((key: string, value: number) => {
    setParams((prev) => ({ ...prev, [key]: value }));
  }, []);

  const choosePreset = useCallback((name: string) => {
    const p = LAB_CAMERA_PRESETS[name];
    if (!p) return;
    setPreset(name);
    orbitRef.current.theta = p.theta;
    orbitRef.current.phi = p.phi;
    applyCamera();
  }, [applyCamera]);

  const reset = useCallback(() => {
    const specNow = specRef.current;
    stateRef.current = specNow
      ? initialSceneState(specNow, paramsRef.current)
      : initialLabState(experimentId, paramsRef.current);
    tRef.current = 0;
    setT(0);
    stepOnceRef.current = false;
  }, [experimentId]);

  /**
   * fix22：把参数恢复到「当前实验 / 当前 AI 场景」的默认值。
   *
   * 与 `reset` 的区别：`reset` 只把时间与物理状态退回 0（画面回到初始帧），
   * `resetParams` 改的是参数本身（摆长、阻尼、电流方向……）。
   * 两者互补：参数被拖歪后老师往往想「回到标准条件重新讲一遍」，
   * 之前只能重开窗口，AI 生成的场景甚至会连同题目一起丢。
   */
  const resetParams = useCallback(() => {
    const specNow = specRef.current;
    const next = specNow ? sceneDefaultParams(specNow) : defaultLabParams(experimentId);
    paramsRef.current = next;
    setParams(next);
    // 参数一改，物理状态必须同步复位，否则画面是「新参数 + 旧状态」的混合态
    stateRef.current = specNow
      ? initialSceneState(specNow, next)
      : initialLabState(experimentId, next);
    tRef.current = 0;
    setT(0);
    setToast('参数已恢复到默认值');
  }, [experimentId]);

  /** 参数是否已被改动（决定「恢复默认参数」按钮是否可点、是否要亮起来） */
  const paramsDirty = useMemo(() => {
    const specNow = sceneSpec;
    const base = specNow ? sceneDefaultParams(specNow) : defaultLabParams(experimentId);
    for (const k of Object.keys(base)) {
      if (Math.abs((params[k] ?? base[k]) - base[k]) > 1e-9) return true;
    }
    return false;
  }, [params, experimentId, sceneSpec]);

  /**
   * Valpha-fix8：主进程在**点球那一刻**就已经开始读题生成了（handleOpenLab 里 `labAutoAi`）。
   *
   * 于是这里必须能识别"正在自动生成"：否则老师看到顶部那颗按钮会以为「还得再点一次」，
   * 点了又发起一次截图 + 一次付费调用，两次结果互相覆盖。note 是主进程推过来的唯一信号
   * （`正在读屏幕上的题目生成实验…`），用它判忙足够了。
   */
  const autoBusy = /正在读|正在生成/.test(note);
  const busy = aiBusy || autoBusy;

  const closeLab = useCallback(() => {
    // 先在本地立刻停，不等主进程 round-trip（那一刻动画还在跑会显得"没反应"）；
    // 主进程收到命令后会取消在途生成、广播 LAB_STOP、收起窗口。
    stoppedRef.current = true;
    playingRef.current = false;
    setPlaying(false);
    setAiBusy(false);
    setToast(null);
    void window.aibar.window.command({ cmd: 'close-lab' });
  }, []);

  /**
   * 暂停瞬间把读数对齐到当前时刻（Valpha-fix8）。
   *
   * 读数面板每 110ms 才同步一次（`now - lastUi > 110`，见 rAF 循环），而 `t` 是每帧值。
   * 暂停时如果正好落在两次同步之间，屏幕上会留下「t=1.53s、s 却还是 1.48s 的值」——
   * 老师按暂停就是为了让学生看清这一刻的数值，结果他看到的是一对互相矛盾的数。
   * 这里在 playing 变 false 的那一次立刻重算一遍，代价是一次纯内存计算。
   */
  useEffect(() => {
    if (playing) return;
    const specNow = sceneSpec;
    const p = paramsRef.current;
    const r = specNow
      ? sceneReadouts(specNow, p, stateRef.current, tRef.current)
      : labReadouts(experimentId, p, stateRef.current, tRef.current);
    readoutsRef.current = r;
    setReadouts(r);
    setT(tRef.current);
  }, [playing, experimentId, sceneSpec]);

  const requestAi = useCallback(async () => {
    setAiBusy(true);
    setToast(null);
    try {
      const r = await window.aibar.lab.requestAi();
      setToast(r.message);
      if (!r.ok) setNote(r.message);
    } catch (e) {
      setToast(`选题请求失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setAiBusy(false);
    }
  }, []);

  /**
   * fix22：导出的 PNG 里**带上实验标题与实时读数**。
   *
   * 之前只 `canvas.toBlob()`，导出的是纯 3D 画面——而读数是叠在画布上的 DOM 覆盖层，
   * 根本进不了图片。于是老师把截图发到群里，学生看到的是一根摆动的线，
   * 却看不到「周期 T = 2.01 s」「机械能 E = 0.49 J/kg」这些真正要讲的东西。
   *
   * 现在用离屏 2D 画布合成：左边贴 3D 画面，右上角画一张半透明读数卡（标题 + 读数 + t）。
   * 尺寸按 canvas 的 devicePixelRatio 走，投影出来不糊。
   */
  const saveSnapshot = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await composeSnapshotBlob(canvas, {
        title: viewSpec.title,
        subtitle: `${viewSpec.subjectLabel} · ${source === 'ai' ? 'AI 按题生成' : '内置实验'}`,
        readouts: readoutsRef.current,
        t: tRef.current,
        dynamic: viewSpec.dynamic,
      });
      if (!blob) throw new Error('画布导出失败');
      const bytes = await blob.arrayBuffer();
      const name = `AiBAR-3D实验-${experimentId}-${Date.now()}.png`;
      const api = window.aibar.attachments;
      if (api && typeof api.saveFile === 'function') {
        const att = await api.saveFile(name, bytes.byteLength, bytes);
        setToast(`已保存截图（含读数）：${att?.path ?? name}`);
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        URL.revokeObjectURL(url);
        setToast('已导出截图（含读数）');
      }
    } catch (e) {
      setToast(`截图失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [experimentId, viewSpec, source]);

  /**
   * fix22：键盘快捷键。
   *
   * 课堂上老师的手基本不离键盘——鼠标要指画面、要翻页 PPT。
   * 之前实验台只能全靠点，暂停/截图/网格这些高频操作都得去够工具条。
   *
   * 约定（界面上也会写出来，老师不用背）：
   *   空格 = 播放 / 暂停      ← 最常用
   *   S     = 保存截图        ← 讲到关键帧就要一张
   *   G     = 网格开关
   *   R     = 复位（时间与物理状态）
   *   1..4  = 速度 0.25× / 0.5× / 1× / 2×
   *   ← / → = 上一个 / 下一个实验
   *
   * **输入框聚焦时不拦截**：select（枚举参数）与 range（滑块）聚焦时，
   * 空格应当是「切换选项」，不是「播放/暂停」。所以先看事件目标。
   */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const tgt = e.target as HTMLElement | null;
      const tag = tgt?.tagName ?? '';
      const inField = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tgt?.isContentEditable === true;
      // 枚举下拉聚焦时，方向键要留给选项，不能拿去切实验
      if (e.key === ' ' && inField) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      if (e.key === ' ') {
        e.preventDefault();
        setPlaying((v) => !v);
        return;
      }
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        void saveSnapshot();
        return;
      }
      if (e.key === 'g' || e.key === 'G') {
        e.preventDefault();
        setGridOn((v) => !v);
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        reset();
        return;
      }
      if (e.key >= '1' && e.key <= '4') {
        e.preventDefault();
        setSpeed(SPEEDS[Number(e.key) - 1] ?? 1);
        return;
      }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !inField) {
        e.preventDefault();
        const ids = LAB_EXPERIMENTS.map((x) => x.id);
        const cur = ids.indexOf(experimentId);
        const next = e.key === 'ArrowRight'
          ? ids[(cur + 1 + ids.length) % ids.length]!
          : ids[(cur - 1 + ids.length) % ids.length]!;
        chooseExperiment(next);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [experimentId, saveSnapshot, reset, chooseExperiment]);

  /**
   * fix22：把读数复制成文本（贴到 PPT 备注 / 教案 / 微信群）。
   *
   * 老师最常做的事是「把这几个数抄进 PPT」——人工抄容易抄错单位，
   * 复制则保证与画面上显示的完全一致。
   */
  const copyReadouts = useCallback(async () => {
    const rows = readoutsRef.current;
    if (!rows.length) {
      setToast('当前没有读数可复制');
      return;
    }
    const head = `${viewSpec.title}　${viewSpec.subjectLabel}`;
    const body = rows
      .map((r) => `${r.label}：${formatReadout(r)}`)
      .join('\n');
    const tail = viewSpec.dynamic ? `t = ${tRef.current.toFixed(2)} s` : '';
    const text = [head, body, tail].filter(Boolean).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setToast('读数已复制到剪贴板');
    } catch {
      // 剪贴板在部分环境（无焦点 / 权限受限）会失败，给一个可手动复制的兜底
      setToast(`复制失败，文本如下：\n${text}`);
    }
  }, [viewSpec]);


  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(id);
  }, [toast]);

  const grouped = useMemo(() => {
    const order: Array<{ key: string; label: string }> = [
      { key: 'physics', label: '物理' },
      { key: 'math', label: '数学' },
      { key: 'chemistry', label: '化学' },
      { key: 'biology', label: '生物' },
    ];
    return order.map((g) => ({ ...g, items: LAB_EXPERIMENTS.filter((e) => e.subject === g.key) }));
  }, []);

  return (
    <div className="lab-root">
      {/*
        边栏没有原生标题栏，拖动只能交给 `-webkit-app-region: drag`。
        这条横带压在 header 顶端、比标题高一层，但**只占标题那一条**——
        按钮与滑块必须 `no-drag`，否则老师想点「暂停」会变成拖窗口（见 LabWindow.css）。
      */}
      <div className="lab-dragbar" aria-hidden="true">
        <span className="lab-grip" />
      </div>
      <header className="lab-header">
        <div className="lab-brand">
          <span className="lab-logo">3D</span>
          <div className="lab-brand-text">
            <div className="lab-title">图解实验</div>
            <div className="lab-subtitle">本地真实计算 · 参数实时驱动</div>
          </div>
        </div>
        <div className="lab-current">
          <span className={subjectClass(viewSpec.subject)}>{viewSpec.subjectLabel}</span>
          <strong title={viewSpec.title}>{viewSpec.title}</strong>
          <span className={`lab-source lab-source-${source}`}>{source === 'ai' ? 'AI 按题生成' : '内置实验'}</span>
        </div>
        <div className="lab-header-actions">
          {/*
            文案必须是「重新读题」而不是「让 AI 读题生成实验」：
            点球时主进程已经自动生成过一轮，这颗按钮的职责只剩「这题讲完/生成得不准，再来一次」。
            上一版把它写成主入口，老师看到就会以为流程是「点球 → 再点按钮」——正是本轮投诉的点。
          */}
          <button
            type="button"
            className="lab-btn lab-btn-ai"
            onClick={() => void requestAi()}
            disabled={busy}
            title="按当前屏幕上的题目重新生成一份实验（点球时已自动生成过一次）"
          >
            {busy ? '正在读题…' : '重新读题'}
          </button>
          <button type="button" className="lab-close" onClick={closeLab} title="叉掉题解并停止生成（球还在，再点一次会按当前屏幕重新读题）" aria-label="叉掉题解并停止">
            ×
          </button>
        </div>
      </header>

      <div className="lab-note" title={note}>
        <span className="lab-note-dot" />
        {note}
        {session?.subject ? <span className="lab-note-subject">课表科目已识别</span> : null}
      </div>

      <main className="lab-main">
        <aside className="lab-list" aria-label="实验列表">
          <div className="lab-list-title">内置实验（兜底）· {LAB_EXPERIMENTS.length} 个</div>
          {grouped.map((g) => (
            <section key={g.key} className="lab-group">
              <div className="lab-group-label">{g.label}</div>
              {g.items.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className={`lab-item ${!sceneSpec && e.id === experimentId ? 'is-active' : ''}`}
                  data-experiment-id={e.id}
                  onClick={() => chooseExperiment(e.id)}
                  title={e.brief}
                >
                  <span className="lab-item-title">{e.title.split(' · ')[0]}</span>
                  <span className="lab-item-sub">{e.title.split(' · ')[1] ?? e.subjectLabel}</span>
                </button>
              ))}
            </section>
          ))}
        </aside>

        <section className="lab-stage-wrap">
          <div className="lab-stage" ref={stageRef}>
            <canvas ref={canvasRef} className="lab-canvas" />
            {error ? (
              <div className="lab-error">
                <strong>3D 渲染不可用</strong>
                <p>{error}</p>
                <p className="lab-error-hint">参数与物理计算仍可在右侧查看；恢复硬件加速后重新打开本窗口即可。</p>
              </div>
            ) : null}
            <div className="lab-hud">
              <div className="lab-hud-title">实时读数</div>
              {/*
                Valpha-fix12：空态要分清「还没算出来」和「这题压根没有读数」。
                旧文案一律「正在计算…」，模型没给 readouts 时会永远停在这句话上
                （老师截图里就是「实时读数 / 正在计算…」挂了整节课），看着像卡死。
              */}
              {readouts.length === 0 ? (
                <div className="lab-hud-empty">
                  {sceneSpec && (sceneSpec.readouts?.length ?? 0) === 0 ? '本题未给出读数' : '正在计算…'}
                </div>
              ) : null}
              {readouts.map((r) => (
                <div className="lab-hud-row" key={r.label}>
                  <span>{r.label}</span>
                  <b>{formatReadout(r)}</b>
                </div>
              ))}
              <div className="lab-hud-time">
                {viewSpec.dynamic ? `t = ${t.toFixed(2)} s` : '静态实验 · 拖动可自由旋转'}
              </div>
            </div>
            {/*
              fix22：快捷键提示。
              之前只写「左键拖拽旋转 · 滚轮缩放 · 右键拖拽平移」——只讲鼠标。
              老师上课时手不离键盘，把新增的键盘操作写出来，用的人立刻知道；
              不知道的人也不受干扰（一行小字而已）。
            */}
            <div className="lab-hint-float">
              左键拖拽旋转 · 滚轮缩放 · 右键拖拽平移
              <span className="lab-hint-keys">空格 播放/暂停 · S 截图 · G 网格 · R 复位 · ←→ 换实验</span>
            </div>
          </div>

          {/*
            fix21 · 工具栏重排：
            此前是**一长条平铺**（播放/单步/复位 | 速度 5 个 | 视角 5 个 | 网格 | 自动旋转 | 保存截图），
            在 520 宽的实验台里挤成两行、字号被压得很小，而且「速度」「视角」只是
            两个飘着的字，读者得自己猜哪几个按钮属于哪一组。
            改成两行分组：上排只放「播放控制」，下排是「速度 / 视角 / 显示」三组，
            每组前面有小标题。按钮一个没少、行为一个没变，只是排布与措辞更清楚。
          */}
          <div className="lab-toolbar">
            <div className="lab-tool-row">
              <span className="lab-tool-label">播放</span>
              <button type="button" className="lab-btn lab-btn-primary" onClick={() => setPlaying((v) => !v)}>
                {playing ? '⏸ 暂停' : '▶ 播放'}
              </button>
              <button
                type="button"
                className="lab-btn"
                onClick={() => {
                  stepOnceRef.current = true;
                  setPlaying(false);
                }}
              >
                单步
              </button>
              <button type="button" className="lab-btn" onClick={reset}>复位</button>
              <span className="lab-tool-spacer" />
              {/* fix22：复制读数（贴 PPT / 教案 / 群里），避免人工抄错单位 */}
              <button
                type="button"
                className="lab-btn"
                onClick={() => void copyReadouts()}
                disabled={readouts.length === 0}
                title="把当前读数复制成文本（可直接粘进 PPT 备注或教案）"
              >
                复制读数
              </button>
              <button type="button" className="lab-btn" onClick={() => void saveSnapshot()} title="导出 PNG（含标题与实时读数）">
                保存截图
              </button>
            </div>
            <div className="lab-tool-row">
              <span className="lab-tool-label">速度</span>
              {SPEEDS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`lab-chip ${speed === v ? 'is-on' : ''}`}
                  onClick={() => setSpeed(v)}
                >
                  {v}×
                </button>
              ))}
              <span className="lab-tool-sep" />
              <span className="lab-tool-label">视角</span>
              {Object.keys(LAB_CAMERA_PRESETS).map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`lab-chip ${preset === name ? 'is-on' : ''}`}
                  onClick={() => choosePreset(name)}
                >
                  {name}
                </button>
              ))}
              <span className="lab-tool-sep" />
              <span className="lab-tool-label">显示</span>
              <button type="button" className={`lab-chip ${gridOn ? 'is-on' : ''}`} onClick={() => setGridOn((v) => !v)}>网格</button>
              <button type="button" className={`lab-chip ${autoRotate ? 'is-on' : ''}`} onClick={() => setAutoRotate((v) => !v)}>自动旋转</button>
            </div>
          </div>
        </section>

        <aside className="lab-params">
          <div className="lab-params-head">
            <div className="lab-params-title">实验参数</div>
            {/*
              fix22：加「恢复默认参数」。
              之前的实验台只有「复位」（把时间与物理状态退回 0），参数一旦被拖歪就只能
              靠心里记住数值一个个拖回去——老师上课时把「摆长」拖到 3 m 想恢复，
              只能重开窗口（连 AI 生成的场景也会被一并丢掉）。这一颗按钮只重置参数，
              不动当前实验、不动已生成的内容。
            */}
            <button
              type="button"
              className="lab-btn lab-btn-mini"
              onClick={resetParams}
              disabled={!paramsDirty}
              title="把每条参数恢复到该实验（或该 AI 场景）的默认值"
            >
              恢复默认参数
            </button>
          </div>
          <p className="lab-brief">{viewSpec.brief}</p>
          {viewSpec.params.map((p) => (
            <div className="lab-param" key={p.key} data-param-key={p.key}>
              <div className="lab-param-head">
                <label htmlFor={`lab-param-${p.key}`}>{p.label}</label>
                <span className="lab-param-value">
                  {p.options
                    ? p.options[optionIndexOf(p, params[p.key] ?? p.def)]
                    : `${(params[p.key] ?? p.def).toFixed(p.step < 0.1 ? 2 : p.step < 1 ? 1 : 0)}${p.unit ? ` ${p.unit}` : ''}`}
                </span>
              </div>
              {p.options ? (
                /*
                  fix22：枚举参数一律走 optionIndexOf / optionValueAt（值 ↔ 下标换算）。
                  旧代码显示文案按「下标」取、<option value> 却按「值」写，
                  模型给的 min 不是 0 时（AI 按题生成的场景常见）就选 A 显示 B。
                */
                <select
                  id={`lab-param-${p.key}`}
                  className="lab-select"
                  value={optionValueAt(p, optionIndexOf(p, params[p.key] ?? p.def))}
                  onChange={(e) => setParam(p.key, Number(e.target.value))}
                >
                  {p.options.map((label, i) => (
                    <option key={label} value={optionValueAt(p, i)}>{label}</option>
                  ))}
                </select>
              ) : (
                <input
                  id={`lab-param-${p.key}`}
                  className="lab-range"
                  type="range"
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  value={params[p.key] ?? p.def}
                  onChange={(e) => setParam(p.key, Number(e.target.value))}
                />
              )}
              <div className="lab-param-range">{p.min} ~ {p.max}{p.unit ? ` ${p.unit}` : ''}</div>
            </div>
          ))}
          <div className="lab-principle">
            <div className="lab-principle-label">原理 / 公式</div>
            <div className="lab-principle-text">{viewSpec.principle}</div>
          </div>
          <div className="lab-teach">
            <div className="lab-principle-label">课堂怎么用</div>
            <div className="lab-principle-text">{viewSpec.hint}</div>
          </div>
          <div className="lab-legend">
            <span><i style={{ background: '#ffc46b' }} />研究对象</span>
            <span><i style={{ background: '#4fd1c5' }} />轨迹 / 结构</span>
            <span><i style={{ background: '#ff7a90' }} />矢量 / 读数</span>
          </div>
        </aside>
      </main>

      {toast ? <div className="lab-toast">{toast}</div> : null}
    </div>
  );
}
