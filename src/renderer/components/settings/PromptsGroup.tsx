/**
 * 提示词分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 内容：全局系统提示词 + 模板库清单式增删改查（V1.8 后续由 PromptCardWall 接管卡片墙部分）。
 */
import { useState } from 'react';
import type {
  PromptTemplate,
  AnswerLength,
  AnswerTone,
  AnswerStyle,
  AnswerStyleEntry,
  AnswerStyleMap,
} from '../../../shared/types';
import { ANSWER_STYLE_PRESETS } from '../../../shared/types';
import {
  ANSWER_ENTRY_LABEL,
  ANSWER_STYLE_ENTRIES,
  answerStyleMapOf,
  fillAllEntries,
} from '../../ai/prompts';
import { Segmented, TextField } from './controls';
import type { GroupProps } from './types';

/**
 * V1.11 回答风格：**长度**（简洁 / 标准 / 详细）× **语气**（中立 / 温柔鼓励 / 专业严谨），
 * 四个提问入口各一套（实况窗 / 快问 / 截图 / 命令面板），互相独立。
 *
 * 类型与四个预设都住在 `shared/types.ts` 的契约里（`AnswerStyle` / `ANSWER_STYLE_PRESETS`），
 * 本组件只做「读 → 画 → 写回」三件事：
 * - 读：`answerStyleMapOf(s)` —— 老用户盘上没有 `answerStyle` 这一组，缺哪个入口就回落哪个；
 * - 画：每个入口两个下拉（长度 / 语气）+ 四个常用预设；
 * - 写：只发 `{ answerStyle: <四个入口齐全的完整 map> }` 这一个键的局部补丁，
 *   绝不整体覆盖 settings（那会把老师刚改的其它设置一起冲掉）。
 */

/** 长度三档的中文名（下拉用，与契约三值一一对应） */
const LENGTH_OPTIONS: Array<{ value: AnswerLength; label: string }> = [
  { value: 'brief', label: '简洁（先给结论，约 3 句话）' },
  { value: 'standard', label: '标准（结论 + 2–3 条要点）' },
  { value: 'detailed', label: '详细（原理步骤易错点都展开）' },
];

/** 语气三档的中文名 */
const TONE_OPTIONS: Array<{ value: AnswerTone; label: string }> = [
  { value: 'neutral', label: '中立（克制、就事论事）' },
  { value: 'encouraging', label: '温柔鼓励（先肯定再纠正）' },
  { value: 'rigorous', label: '专业严谨（术语准确、结论与依据分开）' },
];

/** 四个入口的一句话说明（告诉老师这一套风格管的是哪儿） */
const ENTRY_HINT: Record<AnswerStyleEntry, string> = {
  live: '悬浮球唤出的实时对话窗，上课边讲边看',
  quick: '迷你条里的快捷提问，屏幕上一眼扫完',
  screenshot: '截图之后带着图问 AI',
  command: '命令面板里直接下发的指令（如「出题」「备课」）',
};

/** 当前这套风格命中了哪个预设（没命中返回空串＝四个预设都不高亮） */
function presetIdOf(style: AnswerStyle): string {
  const hit = ANSWER_STYLE_PRESETS.find(
    (p) => p.style.length === style.length && p.style.tone === style.tone,
  );
  return hit ? hit.id : '';
}

/** 生成模板唯一 ID（优先 crypto.randomUUID；回退前缀用 usr-，避免与内置 tpl-* 混淆） */
function genId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `usr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 内置模板 ID（与 main/store.ts DEFAULT_SETTINGS 一致）：内置不可删，用户自建可增删改 */
const BUILTIN_TEMPLATE_IDS = ['tpl-pro', 'tpl-casual', 'tpl-zh', 'tpl-en'];

/** 模板卡片：`builtin` 是 settings 的扩展字段（已在 shared/types 声明），缺省按内置 ID 兜底识别 */
type PromptCard = PromptTemplate & { builtin?: boolean };

function isBuiltinTemplate(t: PromptCard): boolean {
  return t.builtin === true || BUILTIN_TEMPLATE_IDS.includes(t.id);
}

/** 模板内容摘要（列表行展示，最多 60 字，多余省略） */
function summarizePrompt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '（内容为空）';
  return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
}

/**
 * 提示词组（需求 4）：
 * - 上方 customSystemPrompt 为全局系统提示词（人格基底），随改随存；
 * - 下方 promptTemplates 为清单式模板库，支持新增 / 编辑 / 删除 / 设为当前（activeTemplateId）。
 * 写回一律「先生成新数组 → 再 set({ promptTemplates: next })」，绝不 mutate 原数组。
 */
export function Prompts({ s, set }: GroupProps): JSX.Element {
  const PRESETS: Array<{ label: string; text: string }> = [
    { label: '专业顾问', text: '你是一位资深顾问，回答时先给结论再给依据，使用结构化表达，语气专业克制。' },
    { label: '口语朋友', text: '你是一位接地气的朋友，用简短口语化中文回答，避免长篇大论与说教。' },
    { label: '中文润色官', text: '你专注中文表达优化，在不改变原意的前提下提升准确性与可读性。' },
    { label: '英文陪练', text: 'You are a bilingual tutor. Answer in clear English unless the user writes in Chinese, then reply in Chinese.' },
  ];

  // 旧配置可能缺数组字段，回落空数组保证列表可渲染（写回时仍是全新数组）
  const templates: PromptTemplate[] = s.promptTemplates ?? [];
  const activeId = s.activeTemplateId ?? null;

  /**
   * 回答风格（V1.11：四个入口各一套 → 读写都是整张 map）。
   *
   * 写回只发 `answerStyle` 这一个键的局部补丁；map 内部四个入口**必须齐全**——
   * `mergeSettings` 目前对这一组是整体替换（不是逐入口合并），传半个 map
   * 会让没传的入口掉回默认值，老师的设置就莫名其妙少了一半。
   */
  const styleMap: AnswerStyleMap = answerStyleMapOf(s);

  /** 改某一个入口的某一档（长度或语气），其余入口原样保留 */
  const patchEntry = (entry: AnswerStyleEntry, patch: Partial<AnswerStyle>): void => {
    const next: AnswerStyleMap = {
      ...styleMap,
      [entry]: { ...styleMap[entry], ...patch },
    };
    void set({ answerStyle: next });
  };

  /** 给某一个入口套用一个预设（长度 + 语气一起设过去） */
  const applyPreset = (entry: AnswerStyleEntry, presetId: string): void => {
    const preset = ANSWER_STYLE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    patchEntry(entry, preset.style);
  };

  /** 四个入口统一设为某一个预设（老师一次性改完，不用点四遍） */
  const applyPresetToAll = (presetId: string): void => {
    const preset = ANSWER_STYLE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    void set({ answerStyle: fillAllEntries(preset.style) });
  };

  /** 批量操作那一行当前高亮哪个预设：四个入口完全一致才有得高亮，否则一个都不亮 */
  const allSamePresetId: string =
    ANSWER_STYLE_ENTRIES.every(
      (e) =>
        styleMap[e].length === styleMap.live.length && styleMap[e].tone === styleMap.live.tone,
    )
      ? presetIdOf(styleMap.live)
      : '';

  const [editing, setEditing] = useState<PromptTemplate | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [name, setName] = useState('');
  const [text, setText] = useState('');

  const startNew = (): void => {
    setIsNew(true);
    setEditing({ id: '', name: '', text: '' });
    setName('');
    setText('');
  };
  const startEdit = (t: PromptTemplate): void => {
    setEditing(t);
    setIsNew(false);
    setName(t.name);
    setText(t.text);
  };
  const cancel = (): void => {
    setEditing(null);
    setIsNew(false);
    setName('');
    setText('');
  };

  /** 保存新增或编辑结果：map / concat 生成新数组后整体写回 */
  const save = async (): Promise<void> => {
    const trimmedName = name.trim() || '未命名模板';
    const body = text;
    let nextList: PromptTemplate[] = templates;
    let nextActive = activeId;

    if (isNew) {
      const created: PromptCard = { id: genId(), name: trimmedName, text: body, builtin: false };
      nextList = [...templates, created];
      // 首个模板自动设为当前，避免建完还要再点一次「启用」
      if (nextActive === null) nextActive = created.id;
    } else if (editing) {
      nextList = templates.map((t): PromptTemplate => {
        if (t.id !== editing.id) return t;
        const prev = t as PromptCard;
        // 展开原对象再覆盖，保留 builtin 等扩展字段
        const next: PromptCard = { ...prev, name: trimmedName, text: body, builtin: isBuiltinTemplate(prev) };
        return next;
      });
    }

    await set({ promptTemplates: nextList, activeTemplateId: nextActive });
    cancel();
  };

  /** 删除模板：内置模板不可删；删掉的是当前激活项时切到第一个（无剩余则置空） */
  const remove = async (id: string): Promise<void> => {
    const target = templates.find((t) => t.id === id) as PromptCard | undefined;
    // 内置模板不可删（UI 同时置灰，这里兜底，避免其它入口误删）
    if (!target || isBuiltinTemplate(target)) return;
    const nextList = templates.filter((t) => t.id !== id);
    const nextActive = activeId === id ? (nextList[0]?.id ?? null) : activeId;
    await set({ promptTemplates: nextList, activeTemplateId: nextActive });
  };

  /** 设为当前模板（写 activeTemplateId） */
  const setActive = async (id: string): Promise<void> => {
    if (activeId === id) return;
    await set({ activeTemplateId: id });
  };

  const editingId = editing?.id ?? '';

  return (
    <div className="settings-scroll">
      {/* V1.11：回答风格 = 长度 × 语气，四个入口各一套 */}
      <div className="set-field">
        <span className="set-label">回答风格</span>
      </div>
      <p className="settings-note">
        回答风格分两件事：「讲多少」（长度）和「怎么讲」（语气），四个入口各有一套，改哪个都不影响其它三个。
        先用预设一键定个基调，想再细调就直接动「长度 / 语气」两个下拉。
      </p>

      {ANSWER_STYLE_ENTRIES.map((entry) => {
        const style = styleMap[entry];
        return (
          <div key={entry} className="answer-style-entry" data-entry={entry}>
            <div className="set-field">
              <span className="set-label">{ANSWER_ENTRY_LABEL[entry]}</span>
            </div>
            <p className="settings-note">{ENTRY_HINT[entry]}</p>
            <Segmented<string>
              value={presetIdOf(style)}
              options={ANSWER_STYLE_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
              onChange={(id) => applyPreset(entry, id)}
            />
            <div className="set-field">
              <span className="set-label">长度</span>
              <select
                className="text-input"
                value={style.length}
                aria-label={`${ANSWER_ENTRY_LABEL[entry]}的回答长度`}
                onChange={(e) => patchEntry(entry, { length: e.target.value as AnswerLength })}
              >
                {LENGTH_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="set-field">
              <span className="set-label">语气</span>
              <select
                className="text-input"
                value={style.tone}
                aria-label={`${ANSWER_ENTRY_LABEL[entry]}的回答语气`}
                onChange={(e) => patchEntry(entry, { tone: e.target.value as AnswerTone })}
              >
                {TONE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
          </div>
        );
      })}

      <div className="answer-style-batch">
        <div className="set-field">
          <span className="set-label">全部统一设为</span>
        </div>
        <Segmented<string>
          value={allSamePresetId}
          options={ANSWER_STYLE_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
          onChange={applyPresetToAll}
        />
      </div>
      <p className="settings-note">
        四个入口现在不完全一样时，上面这排预设一个都不高亮——这是正常的，逐个入口改就行。
        这一项和下面的全局提示词配合生效：提示词管「AI 是谁」，这里管「话说多长、什么口气」。
      </p>
      <p className="settings-note">这里写一段话，告诉 AI「你是谁、该怎么回答」。留空就用内置的语气；一旦填写，会整段替换掉内置的那段设定。</p>
      <textarea
        className="text-input prompt-textarea"
        value={s.customSystemPrompt}
        placeholder="例如：你是一位擅长把复杂问题讲明白的中文助手……"
        onChange={(e) => void set({ customSystemPrompt: e.target.value })}
      />
      <div className="prompt-presets">
        {PRESETS.map((p) => (
          <button key={p.label} type="button" className="link" onClick={() => void set({ customSystemPrompt: p.text })}>
            {p.label}
          </button>
        ))}
        <button type="button" className="link" onClick={() => void set({ customSystemPrompt: '' })}>清空</button>
      </div>
      <p className="settings-note">上面这段对所有对话都生效。下面的模板库用来存几套不同写法（比如「专业顾问」和「口语朋友」），随时一键切换。</p>

      <div className="prompt-lib">
        <div className="prompt-lib-head">
          <span className="set-label">提示词模板库</span>
          <button type="button" className="link" onClick={startNew} disabled={!!editing}>＋ 新增模板</button>
        </div>

        {templates.length === 0 && !editing && (
          <div className="prompt-empty">
            <span className="prompt-empty-title">还没有提示词模板</span>
            <span className="prompt-empty-hint">模板是一组可随时切换的预设话术，比如「专业顾问」与「口语朋友」。新增后可在列表中一键启用。</span>
            <button type="button" className="btn-secondary prompt-empty-btn" onClick={startNew}>＋ 新增第一个模板</button>
          </div>
        )}

        {templates.map((t) => {
          const builtin = isBuiltinTemplate(t as PromptCard);
          const isActive = activeId === t.id;
          const busy = editing !== null;
          return (
            <div key={t.id} className={`prompt-item ${isActive ? 'active' : ''} ${editingId === t.id ? 'editing' : ''}`}>
              <button type="button" className="prompt-item-main" onClick={() => void setActive(t.id)} title="点击设为当前模板">
                <span className="prompt-item-title">
                  <span className="prompt-item-name">{t.name}</span>
                  {builtin && <span className="prompt-item-badge">内置</span>}
                  {isActive && <span className="prompt-item-badge">当前</span>}
                </span>
                <span className="prompt-item-summary">{summarizePrompt(t.text)}</span>
              </button>
              <div className="prompt-item-actions">
                <button type="button" className="link" onClick={() => startEdit(t)} disabled={busy}>编辑</button>
                <button
                  type="button"
                  className="link"
                  onClick={() => void setActive(t.id)}
                  disabled={busy || isActive}
                  title={isActive ? '已是当前模板' : '设为当前模板'}
                >
                  启用
                </button>
                <button
                  type="button"
                  className="link link-danger"
                  onClick={() => void remove(t.id)}
                  disabled={busy || builtin}
                  title={builtin ? '内置模板不可删除' : '删除该模板'}
                >
                  删除
                </button>
              </div>
            </div>
          );
        })}

        {editing && (
          <div className="prompt-edit">
            <div className="prompt-edit-title">{isNew ? '新增模板' : '编辑模板'}</div>
            <TextField label="名称" value={name} onChange={setName} />
            <div className="set-label">内容</div>
            <textarea
              className="text-input prompt-textarea"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="输入该模板的提示词内容…"
            />
            <div className="api-actions">
              <button type="button" className="link api-save" onClick={() => void save()}>保存</button>
              <button type="button" className="link" onClick={cancel}>取消</button>
            </div>
          </div>
        )}

        {/* V1.2 扩展位：模板广场（后续支持教研组共享模板），当前仅占位禁用，不假装有云端能力 */}
        <div className="set-field">
          <span className="set-label">模板广场</span>
          <button type="button" className="btn-secondary" disabled title="模板广场尚未开放">
            即将支持教研组共享模板
          </button>
        </div>
        <p className="settings-note">模板广场以后可以一键导入教研组共享的模板，当前版本还没开放，先用右上角「＋ 新增模板」自己加。带「内置」标记的删不掉；自己新建的可以改、可以删。</p>
      </div>
    </div>
  );
}
