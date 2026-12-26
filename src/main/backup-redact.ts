/**
 * backup-redact.ts（V1.8.5 手动导出备份打码）：把备份里的模型 API Key 清空。
 *
 * 背景：备份文件是要发给同事、传网盘、换机用的。原来导出文件里明文写着三处
 * API Key（语言模型 / 视觉模型 / 语音识别），文件一旦流出去，别人就能白嫖用户额度。
 *
 * 产品决策（已拍板）：
 * - 本机自动备份（写到 userData/backups/，只有自己能看见）→ **保持明文**，恢复后 Key 直接可用；
 * - 手动「导出备份」（用户自己选保存路径，文件会离开这台机器）→ **必须打码**。
 *
 * 所以打码只挂在**手动导出**这一条路径上（backup-service.ts 的 writeBackupFile）；
 * 自动备份那条路径（buildPayload）一个字都不改，仍是明文。
 *
 * 三个 Key 置空字符串，而不是 `sk-****` 这类占位串：占位串会被原样写回设置，
 * 恢复后应用会拿 `sk-****` 去请求接口，报出来的是一句和真实原因毫无关系的错；
 * 空值才能让 UI 正常显示「未填写」，用户一看就知道要重新填。
 *
 * 这份文件只放纯函数：不 import electron、不碰 fs、不读时钟、无副作用，
 * 同一个入参调用两次结果必然相等——所以能被 `node --test` 直接单测。
 */
import type { BackupHeader } from './backup-meta';

/**
 * 普通对象（排除 null 与数组）：只认 JSON 解析出来的那种结构。
 * 备份产物是 JSON.parse 的结果，永远不会是数组/原始值，但外来文件可能是——
 * 一律当成「没有这一层」处理，不抛异常。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 自有属性判定（不用 `in`：它会顺着原型链找，对象字面量上不存在的键也会命中） */
function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

/**
 * 需要打码的嵌套分组：视觉模型、语音识别、图解模型、图像生成。
 * 语言模型的 Key 在 settings 顶层，单独处理（见 redactBackupSecrets）。
 * Vbeta 另加 cloud.token：云端会话 JWT 同样不能随备份流出去。
 */
const SECRET_GROUPS = ['visionApi', 'voiceRecognition', 'diagramApi', 'imageGen'] as const;

/**
 * 清空备份 payload 里的三处模型 API Key，其余内容一字不改。
 *
 * 口径（宁少误勿漏）：
 * - 只清**已经存在的字段**：字段不存在就不凭空新增，避免给老备份改结构；
 * - 字段存在但类型不对（数字 / null）也照样清成 ''——那不是可用 Key，
 *   留着只会在恢复后变成一个类型错误的脏值，界面上显示成「已填写」更糟；
 * - 不修改入参：settings / visionApi / voiceRecognition 都是浅拷贝后再改，
 *   调用方手里的对象保持原样（store 的运行态设置绝不能被这里改掉）；
 * - sessions / appState / promptTemplates / baseUrl / model 等一律原样透传。
 *
 * @param payload 备份产物（`exportAll()` 或 `buildPayload()` 的解析结果）
 * @returns 打码后的产物；结构与入参一致，只是那三处 Key 变成了空字符串
 */
export function redactBackupSecrets<T>(payload: T): T {
  if (!isRecord(payload)) return payload;
  const root = payload as Record<string, unknown>;
  const settings = root.settings;
  // 没有 settings 这一层（老格式 / 只备了会话 / 外来文件）：无事可做，原样返回
  if (!isRecord(settings)) return payload;

  const nextSettings: Record<string, unknown> = { ...settings };

  // 语言模型：settings.apiKey
  if (hasOwn(nextSettings, 'apiKey')) nextSettings.apiKey = '';

  // 视觉模型 / 语音识别：settings.<组>.apiKey（组不存在就跳过，不凭空造组）
  for (const group of SECRET_GROUPS) {
    const sub = nextSettings[group];
    if (!isRecord(sub)) continue;
    if (!hasOwn(sub, 'apiKey')) continue;
    nextSettings[group] = { ...sub, apiKey: '' };
  }

  // Vbeta：云端会话令牌（JWT）必须打码，否则别人拿备份就能冒充老师调网关。
  // 后台下发的 config 是只读配置、不含密钥，原样保留（恢复后仍能看到模型目录）。
  if (isRecord(nextSettings.cloud) && hasOwn(nextSettings.cloud, 'token')) {
    nextSettings.cloud = { ...nextSettings.cloud, token: '' };
  }

  return { ...root, settings: nextSettings } as unknown as T;
}

/**
 * 这份备份（已解析的产物）是不是被打码过的。
 *
 * 只认备份头里**明写**的 `secretsRedacted === true`：读不到头 / 头不是对象 /
 * 字段不是布尔 true，一律 false。绝不凭空造 true——否则一句「该备份不含 API Key」
 * 会落在根本没打码的备份上，用户白慌一场，还会跑去重填本来好好的 Key。
 *
 * 字段缺失（老备份、本机自动备份）与「明写 false」同义：都没打码。
 */
export function hasRedactedSecrets(payload: unknown): boolean {
  if (!isRecord(payload)) return false;
  const header = payload._aibarBackup;
  if (!isRecord(header)) return false;
  return (header as Partial<BackupHeader>).secretsRedacted === true;
}
