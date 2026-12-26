import { pool } from '../db.js';
import { SUBJECT_LABEL_MAP } from './subjects-map.js';

/**
 * 学科策略（全国推广的多学科落点）。
 *
 * 用户明确反对「逐词补 arccos / true」那种打地鼠补丁：物理被强化、数学立体几何与
 * 化学分子构造却没人管。这里改成一张矩阵：每个学科有自己的提示词档位、首选组件族、
 * 默认模型路由与校验强度，管理员可在网页后台按租户覆盖。新增学科只需加一行。
 */

/** 平台默认矩阵：学科 → 提示词档位 + 该学科最该被画出来的结构 */
export const DEFAULT_SUBJECT_PROFILES = {
  physics: {
    label: SUBJECT_LABEL_MAP.physics,
    promptProfile: 'physics-fields',
    structures: '矢量场 / 磁感线 / 轨迹 / 受力 / 电磁感应',
  },
  math: {
    label: SUBJECT_LABEL_MAP.math,
    promptProfile: 'math-geometry',
    structures: '立体几何顶点棱面 / 截面 / 二面角 / 函数曲线与曲面',
  },
  chemistry: {
    label: SUBJECT_LABEL_MAP.chemistry,
    promptProfile: 'chemistry-molecule',
    structures: '分子骨架 / 原子球 / 键角 / 晶胞点阵 / 电子云',
  },
  biology: {
    label: SUBJECT_LABEL_MAP.biology,
    promptProfile: 'biology-structure',
    structures: '双螺旋 / 细胞结构 / 种群增长曲线 / 遗传图解',
  },
  chinese: { label: SUBJECT_LABEL_MAP.chinese, promptProfile: 'general', structures: '结构示意 / 关系图' },
  english: { label: SUBJECT_LABEL_MAP.english, promptProfile: 'general', structures: '结构示意 / 关系图' },
  politics: { label: SUBJECT_LABEL_MAP.politics, promptProfile: 'general', structures: '关系图 / 流程' },
  history: { label: SUBJECT_LABEL_MAP.history, promptProfile: 'general', structures: '时间轴 / 空间分布' },
  geography: { label: SUBJECT_LABEL_MAP.geography, promptProfile: 'geo-surface', structures: '等高面 / 地形曲面 / 矢量场' },
};

export function knownSubjects() {
  return Object.entries(DEFAULT_SUBJECT_PROFILES).map(([key, v]) => ({
    key,
    label: v.label,
    promptProfile: v.promptProfile,
    structures: v.structures,
  }));
}

export function promptProfileFor(subject) {
  return DEFAULT_SUBJECT_PROFILES[subject]?.promptProfile ?? 'general';
}

/** 租户级覆盖（没有覆盖的行回落平台默认）。 */
export async function listRawPolicies(tenantId) {
  const [rows] = await pool.query(
    'SELECT id, subject, scene_route, chat_route, prompt_profile, strict_validation, is_active FROM subject_policies WHERE tenant_id = ? ORDER BY subject',
    [tenantId],
  );
  return rows;
}

export async function upsertSubjectPolicy(tenantId, { subject, sceneRoute, chatRoute, promptProfile, strictValidation, isActive }) {
  if (!subject || !sceneRoute) throw new Error('subject / sceneRoute 必填');
  await pool.query(
    `INSERT INTO subject_policies (tenant_id, subject, scene_route, chat_route, prompt_profile, strict_validation, is_active)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE scene_route = VALUES(scene_route), chat_route = VALUES(chat_route),
       prompt_profile = VALUES(prompt_profile), strict_validation = VALUES(strict_validation), is_active = VALUES(is_active)`,
    [
      tenantId,
      String(subject).slice(0, 32),
      String(sceneRoute).slice(0, 64),
      chatRoute ? String(chatRoute).slice(0, 64) : null,
      promptProfile || promptProfileFor(subject),
      strictValidation === false ? 0 : 1,
      isActive === false ? 0 : 1,
    ],
  );
  return { ok: true };
}

export async function deleteSubjectPolicy(tenantId, subject) {
  const [r] = await pool.query('DELETE FROM subject_policies WHERE tenant_id = ? AND subject = ?', [tenantId, subject]);
  return r.affectedRows > 0;
}

/**
 * 合并「平台默认 + 租户覆盖」，并只保留当前确实存在的模型路由。
 * 返回给网页后台展示用；不下发任何密钥。
 */
export async function listEffectivePolicies(tenantId, availableRouteNames, defaultSceneRoute) {
  const overrides = new Map((await listRawPolicies(tenantId)).map((r) => [r.subject, r]));
  const names = new Set(availableRouteNames);
  return knownSubjects().map((s) => {
    const o = overrides.get(s.key);
    const candidate = o?.scene_route || defaultSceneRoute || '';
    return {
      subject: s.key,
      label: s.label,
      structures: s.structures,
      promptProfile: o?.prompt_profile || s.promptProfile,
      sceneRoute: candidate,
      routeAvailable: names.has(candidate),
      chatRoute: o?.chat_route || null,
      strictValidation: o ? !!o.strict_validation : true,
      isActive: o ? !!o.is_active : true,
      overridden: Boolean(o),
    };
  });
}

/** 租户级策略（是否允许老师自己挑模型、默认场景路由）。 */
export async function getTenantSettings(tenantId) {
  const [rows] = await pool.query(
    'SELECT allow_teacher_model_pick, default_scene_route FROM tenant_settings WHERE tenant_id = ?',
    [tenantId],
  );
  return {
    allowTeacherModelPick: !!Number(rows[0]?.allow_teacher_model_pick ?? 0),
    defaultSceneRoute: rows[0]?.default_scene_route || null,
  };
}

export async function upsertTenantSettings(tenantId, { allowTeacherModelPick, defaultSceneRoute }) {
  await pool.query(
    `INSERT INTO tenant_settings (tenant_id, allow_teacher_model_pick, default_scene_route)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE allow_teacher_model_pick = VALUES(allow_teacher_model_pick),
       default_scene_route = VALUES(default_scene_route)`,
    [tenantId, allowTeacherModelPick ? 1 : 0, defaultSceneRoute || null],
  );
  return { ok: true };
}

/**
 * 一次生成该用哪条模型路由 —— 服务端说了算，桌面端只能「建议」。
 * 优先级：已启用的学科策略 > 租户默认 > 平台第一个 scene 路由。
 * 只有租户显式允许老师选模型时，才接受请求里的 model（且必须存在于可用路由里）。
 */
export async function resolveSceneRoute({ tenantId, subject, requestedModel, availableRoutes }) {
  const names = new Set(availableRoutes.map((r) => r.name));
  const settings = await getTenantSettings(tenantId);
  const [rows] = await pool.query(
    'SELECT scene_route, prompt_profile, strict_validation FROM subject_policies WHERE tenant_id = ? AND subject = ? AND is_active = 1 LIMIT 1',
    [tenantId, subject || ''],
  );
  const policy = rows[0] || null;

  if (settings.allowTeacherModelPick && requestedModel && names.has(requestedModel)) {
    return { route: requestedModel, promptProfile: policy?.prompt_profile || promptProfileFor(subject), strictValidation: policy ? !!policy.strict_validation : true, source: 'teacher' };
  }
  const candidates = [policy?.scene_route, settings.defaultSceneRoute, subject ? null : null];
  for (const c of candidates) {
    if (c && names.has(c)) {
      return { route: c, promptProfile: policy?.prompt_profile || promptProfileFor(subject), strictValidation: policy ? !!policy.strict_validation : true, source: policy ? 'subject-policy' : 'tenant-default' };
    }
  }
  const fallback = availableRoutes.find((r) => r.modality === 'scene') || availableRoutes[0];
  if (!fallback) return null;
  return { route: fallback.name, promptProfile: policy?.prompt_profile || promptProfileFor(subject), strictValidation: true, source: 'platform-fallback' };
}
