/**
 * 无头渲染入口（fix16 灵感落地）：
 * 把 fix15 固化的三科真机场景文本（live-scene-raws.json）通过真实的
 * `parseLabSceneSpec(requireRich)` + `createGeneratedScene` + Three.js 渲染成图，
 * 绕开「沙箱无 API Key」死结，让 3D 具象度眼见为实。
 *
 * 完全复刻 LabWindow 的相机 / 光照 / 网格 / 轨道预设算法，保证截图视角与老师在
 * 客户端看到的一致。
 */
import * as THREE from 'three';
import { parseLabSceneSpec } from '../../src/shared/lab-scene';
import { createGeneratedScene } from '../../src/renderer/lab/generated-scene';
import { initialSceneState } from '../../src/shared/lab-sim';
import { cameraPosition, LAB_CAMERA_PRESETS } from '../../src/renderer/lab/scenes';
import fixtures from '../../tests/fixtures/live-scene-raws.json';

const W = 1280;
const H = 800;

interface CaseInfo {
  title: string;
  subject: string;
}

declare global {
  interface Window {
    __renderScene: (idx: number, preset?: string) => Record<string, unknown>;
    __caseInfo: () => CaseInfo[];
  }
}

function buildScene(): { scene: THREE.Scene; camera: THREE.PerspectiveCamera; grid: THREE.GridHelper } {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b1220);
  const key = new THREE.DirectionalLight(0xffffff, 1.0);
  key.position.set(6, 10, 8);
  const fill = new THREE.DirectionalLight(0xffffff, 0.45);
  fill.position.set(-7, -3, -6);
  const amb = new THREE.AmbientLight(0xffffff, 0.45);
  scene.add(key, fill, amb);
  const grid = new THREE.GridHelper(20, 20, 0x39506e, 0x1e2a3d);
  grid.position.y = -3.2;
  scene.add(grid);
  const axes = new THREE.AxesHelper(3.2);
  axes.position.y = -3.18;
  scene.add(axes);
  const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 200);
  return { scene, camera, grid };
}

window.__caseInfo = (): CaseInfo[] => fixtures.cases.map((c) => ({ title: c.title, subject: c.subject }));

window.__renderScene = (idx: number, preset = '等轴测'): Record<string, unknown> => {
  const canvas = document.getElementById('gl') as HTMLCanvasElement;
  const info = fixtures.cases[idx] as { title: string; subject: string; raw: string };
  const r = parseLabSceneSpec(info.raw, { requireRich: true });
  const { scene, camera, grid } = buildScene();

  if (!r.ok || !r.spec) {
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0b1220';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#ff7a90';
    ctx.font = '28px sans-serif';
    ctx.fillText(`解析失败：${String(r.reason).slice(0, 160)}`, 40, 80);
    return { ok: false, parseOk: false, title: info.title, subject: info.subject, reason: r.reason };
  }

  const spec = r.spec;
  const params: Record<string, number> = {};
  for (const p of spec.params) params[p.key] = p.def;

  const handle = createGeneratedScene(spec, params);
  scene.add(handle.root);

  const cam = LAB_CAMERA_PRESETS[preset as keyof typeof LAB_CAMERA_PRESETS] ?? LAB_CAMERA_PRESETS['等轴测'];
  const orbit = {
    theta: cam.theta,
    phi: cam.phi,
    distance: handle.distance,
    target: new THREE.Vector3(0, 0, 0),
  };
  camera.position.copy(cameraPosition(orbit.theta, orbit.phi, orbit.distance, orbit.target));
  camera.lookAt(orbit.target);

  const state = initialSceneState(spec, params);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setSize(W, H, false);
  renderer.setPixelRatio(1);

  // 推进若干帧让动态场景稳定到正确姿态（静态场景 t=0 即正确）
  for (let f = 0; f < 4; f += 1) handle.update(params, state, 0);
  if (!handle.dynamic) handle.root.rotation.y = 0.5; // 静态实验给一点自转角，避免正面重叠
  handle.declutter(camera, W, H);
  renderer.render(scene, camera);

  let mesh = 0;
  let line = 0;
  let sprite = 0;
  handle.root.traverse((n) => {
    if ((n as THREE.Mesh).isMesh) mesh += 1;
    else if ((n as THREE.Line).isLine) line += 1;
    else if ((n as THREE.Sprite).isSprite) sprite += 1;
  });

  const out = {
    ok: true,
    parseOk: true,
    title: spec.title,
    subject: spec.subject,
    objects: spec.objects.length,
    meshes: mesh,
    lines: line,
    labels: sprite,
    distance: Math.round(handle.distance * 100) / 100,
    readouts: spec.readouts?.length ?? 0,
    params,
  };
  handle.dispose();
  renderer.dispose();
  return out;
};
