import crypto from 'node:crypto';
import { pool } from '../db.js';

/**
 * 同题缓存（★★★★★ C）：同一道题被反复点，就不该反复调上游烧钱。
 *
 * 三条硬边界：
 *  ① **只存题目指纹**（SHA-256）与生成结果，绝不存题目原文、截图、密钥；
 *  ② **按账号隔离**，任何账号都读不到别人的缓存，避免跨账号题目泄露；
 *  ③ 缓存键包含模型与学科，换模型 / 换策略不会拿到旧结果。
 *
 * 归一化策略：NFKC 全角转半角 → 去全部空白 → 抹掉 LaTeX 排版噪音 →
 * 统一中英标点 → 英文小写 → 去掉无意义的题号前缀。图片用 base64 的哈希表示。
 */

const DEFAULT_TTL_DAYS = 30;

/** 去排版噪音：空格、LaTeX 间距命令、代码块围栏、常见题号前缀 */
export function normalizeQuestion(raw) {
  let s = String(raw ?? '');
  // 全角 → 半角（数学公式里的全角括号、逗号一并归零）
  s = s.normalize('NFKC');
  // 代码块围栏 / markdown 强调符号
  s = s.replace(/```[a-zA-Z]*|~~~|\*\*|__/g, '');
  // LaTeX 排版噪音：\left \right \, \; \! \quad \qquad 以及 $ 定界符
  s = s.replace(/\\(?:left|right|quad|qquad|displaystyle|text|mathrm)\b/g, '');
  s = s.replace(/\\[,;:! ]/g, '');
  s = s.replace(/\$/g, '');
  // 统一标点（中文标点 → 半角，避免一个逗号之差就 miss）
  s = s.replace(/[，]/g, ',').replace(/[。]/g, '.').replace(/[；]/g, ';')
    .replace(/[：]/g, ':').replace(/[？]/g, '?').replace(/[！]/g, '!')
    .replace(/[（]/g, '(').replace(/[）]/g, ')')
    .replace(/[“”"']/g, '').replace(/[、]/g, ',');
  // 全部空白（含换行、全角空格、tab）归零
  s = s.replace(/\s+/g, '');
  // 题号前缀：「1.」「第3题」「(2)」「一、」等，不让它影响同一道题的指纹
  s = s.replace(/^(?:第?\d+题[:：.]?|\(?\d{1,2}\)?[.、,:]|[一二三四五六七八九十]+[、.])/, '');
  // 英文小写（模型名 / 单位大小写差异）
  s = s.toLowerCase();
  return s;
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * 题目指纹。图片只参与哈希，绝不落库。
 *
 * fix23：**优先用 questionKey**。线上实测 4 次生成 4 个不同指纹、hit_count 全 0，
 * 根因就在这里 —— 旧口径把 `imageBase64`（每次现截的屏幕，光标/压缩稍有差异就变）
 * 和 `text`（第二轮还带着「上一轮没有成功：…」）直接塞进指纹，同一道题永远 miss。
 * 桌面端现在传一个稳定的题目键（截图感知哈希 + 学科），云端用它算指纹，
 * **完全忽略原始图片字节**；没传 questionKey 的老客户端沿用旧口径，不至于失效。
 *
 * @param {{accountId:number, task:string, subject?:string, text?:string,
 *          imageBase64?:string, modelKey?:string, promptProfile?:string,
 *          questionKey?:string}} args
 */
export function fingerprintOf(args) {
  const stable = String(args.questionKey ?? '').trim();
  const text = stable ? normalizeQuestion(stable) : normalizeQuestion(args.text);
  // 有稳定题目键时，截图字节不再参与指纹（否则同题不同截图仍旧 100% miss）
  const image = !stable && args.imageBase64
    ? sha256(String(args.imageBase64).replace(/^data:[^,]+,/, ''))
    : '';
  const payload = [
    args.accountId,
    args.task || 'scene',
    args.subject || '',
    args.modelKey || '',
    args.promptProfile || '',
    text,
    image,
  ].join('\u0001');
  return sha256(payload);
}

/**
 * 查缓存。命中时顺手累加 hit_count / last_hit_at（写失败不影响返回）。
 * 返回 { scene, hitCount, savedTokens, createdAt } 或 null。
 */
export async function getSceneCache(accountId, fingerprint) {
  const [rows] = await pool.query(
    `SELECT scene_json, hit_count, prompt_tokens, completion_tokens, created_at
       FROM scene_cache
      WHERE account_id = ? AND fingerprint = ?
        AND (expires_at IS NULL OR expires_at > NOW())
      LIMIT 1`,
    [accountId, fingerprint],
  );
  const row = rows[0];
  if (!row) return null;
  void pool.query(
    'UPDATE scene_cache SET hit_count = hit_count + 1, last_hit_at = NOW() WHERE account_id = ? AND fingerprint = ?',
    [accountId, fingerprint],
  ).catch(() => undefined);
  let scene = null;
  try {
    scene = JSON.parse(row.scene_json);
  } catch {
    return null;
  }
  return {
    scene,
    hitCount: Number(row.hit_count) + 1,
    savedTokens: Number(row.prompt_tokens) + Number(row.completion_tokens),
    createdAt: row.created_at,
  };
}

/** 写缓存（只缓存能解析出 scene 的成功结果） */
export async function putSceneCache({
  accountId, fingerprint, scene, task = 'scene', subject = null,
  modelKey = null, promptTokens = 0, completionTokens = 0, ttlDays = DEFAULT_TTL_DAYS,
}) {
  if (!scene || typeof scene !== 'object') return false;
  const json = JSON.stringify(scene);
  if (json.length > 2_000_000) return false; // 异常大结果不缓存
  await pool.query(
    `INSERT INTO scene_cache
       (fingerprint, account_id, task, subject, model_key, scene_json,
        prompt_tokens, completion_tokens, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? DAY))
     ON DUPLICATE KEY UPDATE
       scene_json = VALUES(scene_json),
       prompt_tokens = VALUES(prompt_tokens),
       completion_tokens = VALUES(completion_tokens),
       expires_at = VALUES(expires_at)`,
    [fingerprint, accountId, task, subject, modelKey, json,
      promptTokens, completionTokens, Math.max(1, Math.min(365, ttlDays))],
  );
  return true;
}

/** 用户手动清缓存（网页「场景库」里给一个按钮） */
export async function clearSceneCache(accountId) {
  const [res] = await pool.query('DELETE FROM scene_cache WHERE account_id = ?', [accountId]);
  return res.affectedRows;
}

/** 缓存统计：给看板显示「命中多少题、少烧多少 token」 */
export async function cacheStats(accountId) {
  const [rows] = await pool.query(
    `SELECT COUNT(*) AS entries,
            COALESCE(SUM(hit_count),0) AS hits,
            COALESCE(SUM(hit_count * (prompt_tokens + completion_tokens)),0) AS saved_tokens
       FROM scene_cache WHERE account_id = ?`,
    [accountId],
  );
  const r = rows[0] || {};
  return {
    entries: Number(r.entries || 0),
    hits: Number(r.hits || 0),
    savedTokens: Number(r.saved_tokens || 0),
  };
}

/** 清过期（可选，由维护脚本调用；网关不依赖它） */
export async function purgeExpiredCache() {
  const [res] = await pool.query('DELETE FROM scene_cache WHERE expires_at IS NOT NULL AND expires_at < NOW()');
  return res.affectedRows;
}
