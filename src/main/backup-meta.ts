/**
 * backup-meta.ts（V1.8 T05 可测性改造 + T05b 诚实化修复）
 *
 * 这份文件只放**纯函数**：不 import electron、不碰 fs、不读时钟、无副作用，
 * 同一个入参调用两次结果必然相等——所以它能被 `node --test` 直接指着 dist 产物单测，
 * 不需要起 Electron，也不需要真的在磁盘上造备份文件。
 *
 * 为什么单独拆出来：V1.7 的 `readBackupMeta` 是 ipc.ts 里的模块私有 async 函数，
 * 判定逻辑和 fs.readFile 焊在一起，只能靠跑起整个应用才能验证——等于没有验证。
 * 拆出来之后，「备份时间轴上到底显示什么」这件事第一次可以被一组表驱动用例钉死。
 *
 * —— T05b 修的是什么 ——
 * V1.7 的 `readBackupMeta` 在三处对用户撒谎：
 *   1. 读盘/解析失败 → 回落到 contents = 全四项；
 *   2. 解析成功但没有 `_aibarBackup.contents`（老备份、手改文件）→ 同样回落全四项；
 *   3. 读失败时 auto = true，把**手动导出**的备份标成「自动备份」。
 * 后果：一个损坏文件、或用户手滑放进 backups 目录的无关文件，在时间轴上会显示
 * 「包含：会话 / 提示词 / 设置 / 便签」，与真正的全量备份**在界面上完全无法区分**。
 * 用户看到「包含会话」就以为回滚能救回会话，而那个文件里什么都没有。
 *
 * 根因不是 catch 写漏，而是**默认值从「写入语境」被抄进了「展示语境」**：
 * backup-service.ts 的 `normalizeContents` 里「空 = 全选」在写入时是对的（用户没勾 → 默认全备），
 * 在展示时是错的（读不出来 ≠ 全都有）。所以这里**刻意不使用 `normalizeContents`**——
 * 展示侧必须三态，写入侧的二态默认值一旦漏进来，这个缺陷就会原样复发。
 */
import type { BackupContentKey, BackupEntry } from '../shared/types';

/**
 * 一份备份的元信息判定结果。
 * `metaOk` 是 T05b 新增的第三态：区分「声明了空」与「读不懂」。
 */
export interface BackupMeta {
  /** 该备份声明包含的内容分类；读不懂时为空数组——**永不回落全四项** */
  contents: BackupContentKey[];
  /** 触发方式；只有在元信息确实可读时才可能为 true */
  auto: boolean;
  /** 元信息是否读得懂（JSON 合法且带有 `_aibarBackup.contents` 数组声明） */
  metaOk: boolean;
  /** 条数摘要（直接从数据本体读出，与声明无关，所以读不懂元信息时仍可能给出） */
  summary?: BackupEntry['summary'];
}

/** 合法的内容分类（与 shared/types.ts 的 BackupContentKey 唯一对应） */
const ALL_CONTENTS: readonly BackupContentKey[] = ['sessions', 'prompts', 'settings', 'notes'];

/**
 * 备份文件头（写入 `exportAll()` 产物顶层的 `_aibarBackup`）。
 *
 * V1.8.2（P1-8）：把「写头」抽成纯函数，让**自动备份（buildPayload）与手动导出（writeBackupFile）**
 * 共用同一份构造，杜绝两处各写一份导致头结构漂移。它不 import electron、不读时钟、
 * 不碰 appVersion——调用方把 `appVersion` 与 `ts` 传进来，便于 `node --test` 直连单测钉死。
 *
 * 字段与 `readBackupMetaFromText` 的读取口径一一对应（`contents` / `auto` 必读，
 * `ts` / `appVersion` 为展示辅助）；只读方忽略不认识的字段，所以加字段不会破坏旧读取。
 */
export interface BackupHeader {
  contents: BackupContentKey[];
  auto: boolean;
  ts: number;
  appVersion: string;
  /**
   * V1.8.5：这份备份的模型 API Key 是否已被打码（清空）。
   *
   * 语义（**只认 `true`**）：
   * - `true`：手动「导出备份」写出的文件——文件会离开本机，三处 API Key 已被清空。
   * - 字段不存在 / `false`：本机自动备份（留在 userData/backups/，Key 原样保留）
   *   以及本版本之前产出的旧备份。
   *
   * 之所以是可选字段而不是必填：旧备份文件里根本没有它，读取方必须能区分
   * 「没打码」与「读不出来」——**读不出来时不得凭空造出 `true`**，
   * 否则 UI 会对着根本没打码的备份谎称「不含 API Key」，用户白慌一场。
   */
  secretsRedacted?: boolean;
}

export function buildBackupHeader(
  contents: BackupContentKey[],
  auto: boolean,
  appVersion: string,
  ts: number,
  /** 本次导出是否已对 API Key 打码；不传（或 false）= 头里**不出现**这个键 */
  secretsRedacted = false,
): BackupHeader {
  const header: BackupHeader = { contents, auto, ts, appVersion };
  // 只在真的打码时才写这个键：自动备份的产物要保持与本版本之前逐字节一致，
  // 否则老时间轴 / 老测试的深比较会因为多出一个 undefined 键而炸。
  if (secretsRedacted) header.secretsRedacted = true;
  return header;
}

/** 类型守卫：既是字符串又是已知分类才认，脏数据一律丢掉而不是猜它想表达什么 */
function isContentKey(value: unknown): value is BackupContentKey {
  return typeof value === 'string' && ALL_CONTENTS.includes(value as BackupContentKey);
}

/**
 * 从备份文件的**全文**计算元信息。
 *
 * 注意这里是真·读全文（`ipc.ts` 会把整个文件 readFile 进来——V1.7 那句「只取头部若干字节」
 * 的注释是假的，已连同抽函数一起修正）。备份文件通常几百 KB，列一次时间轴读十份，
 * 代价可接受；真要优化也得改成流式并把同样的判定表搬过去，而不是靠改注释。
 *
 * 判定表（三态，任何情况都不回落全四项）：
 * | 情况                                             | contents     | metaOk | auto      |
 * |--------------------------------------------------|--------------|--------|-----------|
 * | 有 `_aibarBackup.contents` 且为非空合法数组       | 声明值（过滤掉非法项） | true   | 按声明     |
 * | 有 `_aibarBackup.contents` 但为空数组            | []           | true   | 按声明     |
 * | 解析成功但没有 `_aibarBackup` / 没有 contents    | []           | false  | 不得为 true |
 * | 解析失败（非法 JSON）/ 空文本                     | []           | false  | 不得为 true |
 *
 * 「有声明但为空数组」为什么算 metaOk:true：那份备份**读得懂**，只是声明的内容为空
 * （我们自己的 normalizeContents 永远不会写出空数组，所以这只会来自手改或外来文件）。
 * 把它显示成「读不懂」是不准确的；它会走到 UI 的「空备份」灰 chip。
 *
 * 返回值的形状恒定是 `{ contents, auto, metaOk, summary }` 四键（summary 为 undefined 表示
 * 连数据本体都读不出来），方便调用方与单测做整体深比较。
 */
export function readBackupMetaFromText(raw: string): BackupMeta {
  // 读不出来就是读不出来。这里是唯一一处「不知道」，且必须诚实地说不知道：
  // contents 为空 + metaOk=false，绝不拿全四项充数，也绝不把来源标成「自动」。
  const unreadable = (summary?: BackupEntry['summary']): BackupMeta => ({
    contents: [],
    auto: false,
    metaOk: false,
    summary,
  });

  if (typeof raw !== 'string' || raw.trim() === '') return unreadable();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return unreadable();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return unreadable();

  const body = parsed as {
    _aibarBackup?: unknown;
    sessions?: unknown;
    prompts?: unknown;
    notes?: unknown;
  };

  // 条数摘要从数据本体读，不依赖元信息是否可读：回滚看的是文件内容，这正是 UI 那句话的出处。
  const sessions = Array.isArray(body.sessions) ? body.sessions.length : undefined;
  const prompts = Array.isArray(body.prompts) ? body.prompts.length : undefined;
  const notes = Array.isArray(body.notes) ? body.notes.length : undefined;
  const summary: BackupEntry['summary'] | undefined =
    sessions === undefined && prompts === undefined && notes === undefined
      ? undefined
      : { sessions, prompts, notes };

  const header = body._aibarBackup;
  if (header === null || typeof header !== 'object' || Array.isArray(header)) {
    return unreadable(summary);
  }

  const declared = (header as { contents?: unknown; auto?: unknown }).contents;
  if (!Array.isArray(declared)) {
    // 声明块存在但没有 contents 字段：读不懂它装了什么，就不能替它猜。
    return unreadable(summary);
  }

  const contents = (declared as readonly unknown[]).filter(isContentKey);
  // auto 只在声明里明写 true 才算自动：没写就是不知道，不知道就不能标成「自动备份」。
  const auto = (header as { auto?: unknown }).auto === true;
  return { contents, auto, metaOk: true, summary };
}
