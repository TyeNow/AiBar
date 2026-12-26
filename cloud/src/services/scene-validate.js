/**
 * scene-validate.js —— 云端「这份场景能不能算一次成功生成」的**最小结构门槛**。
 *
 * ## 为什么必须加这一层（fix23 实证排查）
 * 线上 scene_cache 里 4 条真实记录，用桌面端 `parseLabSceneSpec(requireRich:true)`
 * 逐份回放：**3 份能解析的全部被桌面端打回**，理由分别是
 *   · 实体 3 个（<4）+ label 5 个压过实体
 *   · 缺体/面类实体 + 读数 0 条
 *   · objects 空（模型说「屏幕上没有题目」）
 * 也就是说：云端 `stripFences()` 只要能 JSON.parse 就当成功 —— 写用量、写同题缓存、
 * 沉淀进场景云库、返回 `ok:true`；桌面端拿到后却整份拒收，再花一次完整的视觉模型调用重试。
 * 老师感受到的就是「非常慢、还老是生成失败」，而账单上每次都算钱。
 *
 * 根因是**两端验收口径脱节**。这里把桌面端 requireRich 的六条硬规则在云端原样实现一份
 * （纯结构判断，不碰表达式编译 —— 那是桌面端 `lab-expr` 的职责），用于：
 *   ① 决定是否写同题缓存 / 场景云库（坏结果绝不入库，避免下次把坏结果当缓存命中）；
 *   ② 决定社区样本能不能被收录；
 *   ③ 在响应里给出 `sceneQuality`，让调用方一眼看到「这次为什么没被复用」。
 *
 * 注意：**这里不拦截返回**。云端照样把原始场景回给桌面端，由桌面端的完整校验器做最终判定
 * 并把确切缺口回灌模型。这里只负责「别把不合格的东西存起来」。
 */
import { LAB_OBJECT_KINDS } from './scene-dsl-constants.js';

/** 与桌面端 lab-scene.ts 的 SOLID_KINDS 对齐 */
const SOLID_KINDS = new Set(['box', 'sphere', 'cylinder', 'plane', 'line', 'arrow']);
/** 体/面类：只有线和箭头不算「实验」，那是示意图 */
const VOLUME_KINDS = new Set(['box', 'sphere', 'cylinder', 'plane']);

/**
 * 判断一份场景是否达到「可复用」的结构门槛。
 * @returns {{ ok: boolean, gaps: string[], stats: object }}
 */
export function assessSceneStructure(scene) {
  const s = scene && typeof scene === 'object' && !Array.isArray(scene) ? scene : null;
  if (!s) return { ok: false, gaps: ['场景不是 JSON 对象'], stats: {} };
  const objects = Array.isArray(s.objects) ? s.objects : [];
  const readouts = Array.isArray(s.readouts) ? s.readouts : [];
  const params = Array.isArray(s.params) ? s.params : [];
  const kinds = new Set();
  let solids = 0;
  let labels = 0;
  let volumes = 0;
  for (const o of objects) {
    if (!o || typeof o !== 'object') continue;
    const kind = String(o.kind || '').toLowerCase();
    // 复合原语（polyhedron / lattice / curve / surface / field / glyph / ring / arc / measure）
    // 展开后也是实体，云端按「展开了至少 2 个实体」保守计入
    const composite = LAB_OBJECT_KINDS.composite.has(kind);
    kinds.add(kind);
    if (kind === 'label') labels += 1;
    if (SOLID_KINDS.has(kind) || composite) solids += composite ? 2 : 1;
    if (VOLUME_KINDS.has(kind) || composite) volumes += 1;
  }
  const paramKeys = new Set(params.map((p) => (typeof p === 'string' ? p : p && p.key)).filter(Boolean));
  // 至少一条读数引用题目参数（不许写常数冒充计算）
  const referencesParam = readouts.some((r) => {
    const expr = String((r && (r.expr || (r.text && r.text.when))) || '');
    return [...paramKeys].some((k) => k && expr.includes(k));
  });

  const gaps = [];
  if (objects.length === 0) gaps.push('没有任何物体');
  if (solids < 4) gaps.push(`实体只有 ${solids} 个（至少 4 个）`);
  if (volumes < 1) gaps.push('缺少体/面类实体');
  if (kinds.size < 3) gaps.push(`只用了 ${kinds.size} 种组件（至少 3 种）`);
  if (readouts.length < 2) gaps.push(`读数只有 ${readouts.length} 条（至少 2 条）`);
  if (!referencesParam) gaps.push('读数没有引用题目参数');
  if (labels > solids * 1.5) gaps.push(`文字标签 ${labels} 个压过了 ${solids} 个实体`);

  return {
    ok: gaps.length === 0,
    gaps,
    stats: { objects: objects.length, solids, volumes, labels, kinds: kinds.size, readouts: readouts.length },
  };
}

/** 供日志/响应使用的短原因 */
export function sceneQualityNote(assessment) {
  return assessment.ok ? '结构合格' : `结构未达标：${assessment.gaps.slice(0, 3).join('；')}`;
}
