/**
 * 模型与 API 分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出）。
 * 内容：语言模型（提供商 / 地址 / Key / 模型 / 温度）+ 视觉与语音两块独立模型配置
 *       + V1.8.4 新增：图解（图像生成）三件套从「课堂模式」迁入本组。
 *
 * ## V1.8.4 两处关键改动
 * 1. **模型下拉按功能过滤**：接口拉回来的列表经 `ai/model-capabilities.ts` 判定
 *    chat / vision / imagegen，语言模型下拉不再混入 Z-Image 这类出图模型；
 *    接口没给能力字段时走名字兜底；过滤后为空给提示，且**永远保留手动填写入口**。
 * 2. **连接校验结论落盘**：测试连接成功/失败都写进 `settings.aiTested`，
 *    于是设置首页卡片与实况窗侧栏同源、跨窗一致、重启后仍有效。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApiTestStatus, ModelCapability, ModelInfo, Settings } from '../../../shared/types';
import {
  PROVIDER_PRESETS,
  CUSTOM_PROVIDER_ID,
  matchProviderByBaseUrl,
  presetsFor,
  findPresetFor,
  matchPresetFor,
} from '../../../shared/providers';
import { SliderField, TextField, Toggle } from './controls';
import type { GroupProps } from './types';
import { buildModelOptions, emptyCapabilityHint, filterModelsByCapability } from '../../ai/model-capabilities';

/** 由接口地址反查提供商 ID；未匹配（含 custom）回落「自定义」 */
function providerIdOf(baseUrl: string): string {
  return matchProviderByBaseUrl(baseUrl)?.id ?? CUSTOM_PROVIDER_ID;
}

/** 模型下拉初始选项：预设模型列表 + 当前模型（不在列表时置顶，保证 select 有选中项） */
function initialModelOptions(baseUrl: string, currentModel: string): string[] {
  const preset = matchProviderByBaseUrl(baseUrl);
  const list = preset ? [...preset.models] : [];
  if (currentModel && !list.includes(currentModel)) list.unshift(currentModel);
  return list;
}

/** 连接状态文案（语言 / 视觉 / 语音三块共用，避免三处各写一份措辞不一的副本） */
const API_STATUS_TEXT: Record<string, string> = {
  empty: '未配置',
  idle: '未校验',
  testing: '校验中…',
  ok: '连接正常',
  auth: '配置失败：API Key 无效',
  network: '连接异常：网络或地址不可达',
  notFound: '连接异常：接口地址错误(404)',
  unknown: '连接异常',
};

/** 指定用途下的模型下拉选项：预设模型 + 当前模型（在列表外时置顶） */
function modalityModelOptions(
  modality: 'vision' | 'voice' | 'diagram' | 'imagegen',
  baseUrl: string,
  currentModel: string,
): string[] {
  const preset = matchPresetFor(modality, baseUrl);
  const list = preset ? [...preset.models] : [];
  if (currentModel && !list.includes(currentModel)) list.unshift(currentModel);
  return list;
}

/** 出图尺寸候选（与 OpenAI /images/generations 与主流兼容接口对齐） */
const IMAGE_SIZES: string[] = [
  '1024x1024',
  '1024x1536',
  '1536x1024',
  '1024x768',
  '768x1024',
  '1280x720',
  '720x1280',
  '2048x2048',
];

/**
 * V1.8.4：按能力过滤的模型下拉。
 *
 * 三件事必须同时做到：
 * - 只列**具备对应功能**的模型（用户明确要求按功能过滤，而不是照抄 /models）；
 * - 过滤后为空时给友好提示，绝不白屏 / 空下拉；
 * - 一键切到「手动填写」，任何被过滤掉的模型都能手填回来（过滤是省事，不是封锁）。
 *
 * `capability` 为 null 表示**不做能力过滤**（语音转写端点各家模型名无规律，起原名単保留）。
 */
function CapabilityModelSelect({
  label,
  capability,
  value,
  fetched,
  fallbacks,
  emptyLabel,
  onChange,
}: {
  label: string;
  capability: ModelCapability | null;
  value: string;
  fetched: ModelInfo[] | null;
  fallbacks: string[];
  /** 需要提供「留空跟随语言模型」时的空选项文案（视觉 / 语音块用） */
  emptyLabel?: string;
  onChange: (v: string) => void;
}): JSX.Element {
  const [manual, setManual] = useState(false);
  const options = buildModelOptions(fetched, capability, fallbacks, value);
  const usableCount = capability && fetched ? filterModelsByCapability(fetched, capability).list.length : fetched?.length ?? 0;
  // 拉过列表、本用途一个都没有、且用户当前也没填任何模型名 → 给提示而不是留给用户一个空 select
  const nothingHere = fetched !== null && fetched.length > 0 && usableCount === 0 && !value.trim();
  const hint = nothingHere && capability ? emptyCapabilityHint(capability) : '';

  return (
    <>
      <div className="set-field">
        <span className="set-label">{label}</span>
        {manual || options.length === 0 ? (
          <input
            className="text-input"
            value={value}
            placeholder="手动填写模型名（与接口返回完全一致）"
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <select className="text-input" value={value} onChange={(e) => onChange(e.target.value)}>
            {emptyLabel ? <option value="">{emptyLabel}</option> : null}
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="api-actions">
        <button type="button" className="link" onClick={() => setManual((v) => !v)}>
          {manual ? '从列表选择' : '手动填写'}
        </button>
      </div>
      {hint ? <p className="settings-note">{hint}</p> : null}
    </>
  );
}

/**
 * V1.6.1：视觉 / 语音模型的独立配置块。
 *
 * 与语言模型完全同一套交互范式——选提供商 → 自动填好接口地址与默认模型 → 用户只需补 API Key，
 * 再点「测试连接 / 获取模型列表 / 保存」。三个字段全部可留空：留空即逐字段回落语言模型，
 * 所以「DeepSeek 做语言 + 百炼做视觉」只要在视觉块里选百炼、填百炼的 Key 就行，
 * 只想换个视觉模型名则连地址和 Key 都不用填。
 *
 * V1.8.4：拉回来的模型列表按 **功能** 过滤——视觉块只列能真的吃图像输入的模型。
 */
export function ModalityModel({
  modality,
  title,
  desc,
  value,
  fallback,
  onSave,
  extra,
}: {
  modality: 'vision' | 'voice' | 'diagram' | 'imagegen';
  title: string;
  desc: string;
  value: { baseUrl: string; apiKey: string; model: string };
  fallback: { baseUrl: string; apiKey: string; model: string };
  onSave: (next: { baseUrl: string; apiKey: string; model: string }) => Promise<void>;
  extra?: ReactNode;
}): JSX.Element {
  const presets = presetsFor(modality);
  const [baseUrl, setBaseUrl] = useState(value.baseUrl);
  const [apiKey, setApiKey] = useState(value.apiKey);
  const [model, setModel] = useState(value.model);
  const [providerId, setProviderId] = useState<string>(
    () => matchPresetFor(modality, value.baseUrl)?.id ?? CUSTOM_PROVIDER_ID,
  );
  const [modelOptions, setModelOptions] = useState<string[]>(() =>
    modalityModelOptions(modality, value.baseUrl, value.model),
  );
  // V1.8.4：接口拉回来的原始条目（带能力线索），null = 还没拉过，此时用预设清单
  const [fetchedModels, setFetchedModels] = useState<ModelInfo[] | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [testState, setTestState] = useState<ApiTestStatus | 'testing' | 'idle'>('idle');
  const [testMessage, setTestMessage] = useState('');
  const [fetchState, setFetchState] = useState<'idle' | 'fetching'>('idle');
  const [fetchMessage, setFetchMessage] = useState('');
  const testSeq = useRef(0);
  const fetchSeq = useRef(0);

  useEffect(() => {
    if (dirty) return;
    setBaseUrl(value.baseUrl);
    setApiKey(value.apiKey);
    setModel(value.model);
    setProviderId(matchPresetFor(modality, value.baseUrl)?.id ?? CUSTOM_PROVIDER_ID);
    setModelOptions(modalityModelOptions(modality, value.baseUrl, value.model));
  }, [value.baseUrl, value.apiKey, value.model, modality, dirty]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(timer);
  }, [saved]);

  /** 校验时用「实际生效值」：留空的字段按回落语言模型后的值去测，避免误判为配置失败 */
  const effBase = baseUrl.trim() || fallback.baseUrl;
  const effKey = apiKey.trim() || fallback.apiKey;
  const effModel = model.trim() || fallback.model;
  const unchanged = baseUrl === value.baseUrl && apiKey === value.apiKey && model === value.model;
  const status = !effKey.trim() ? 'empty' : testState;

  const markEdited = (): void => {
    testSeq.current += 1;
    fetchSeq.current += 1;
    setDirty(true);
    setTestState('idle');
    setTestMessage('');
    setFetchMessage('');
    setSaved(false);
  };

  const applyProvider = (id: string): void => {
    markEdited();
    setProviderId(id);
    const preset = findPresetFor(modality, id);
    // 自定义：保留用户已填内容，不自动填充任何字段
    if (!preset || id === CUSTOM_PROVIDER_ID) return;
    setModelOptions([...preset.models]);
    setFetchedModels(null);
    setBaseUrl(preset.baseUrl);
    setModel(preset.defaultModel);
    // 预设即落盘（地址 + 模型），用户接下来只需补 API Key
    void onSave({ baseUrl: preset.baseUrl, apiKey, model: preset.defaultModel });
  };

  const save = async (): Promise<void> => {
    testSeq.current += 1;
    fetchSeq.current += 1;
    await onSave({ baseUrl, apiKey, model });
    setDirty(false);
    setTestState('idle');
    setTestMessage('');
    setFetchMessage('');
    setSaved(true);
  };

  const testConnection = async (): Promise<void> => {
    const seq = ++testSeq.current;
    setTestState('testing');
    setTestMessage('');
    try {
      const result = await window.aibar.ai.testApi({ baseUrl: effBase, apiKey: effKey, model: effModel });
      if (seq !== testSeq.current) return;
      setTestState(result.status);
      setTestMessage(result.message ?? '');
    } catch {
      if (seq !== testSeq.current) return;
      setTestState('unknown');
      setTestMessage('连接校验失败');
    }
  };

  const fetchModels = async (): Promise<void> => {
    const seq = ++fetchSeq.current;
    setFetchState('fetching');
    setFetchMessage('');
    try {
      const models = await window.aibar.ai.listModels({ baseUrl: effBase, apiKey: effKey, model: effModel });
      if (seq !== fetchSeq.current) return;
      if (models.length === 0) {
        setFetchMessage('未获取到模型列表，请检查接口地址与 API Key');
        return;
      }
      setFetchedModels(models);
      // V1.8.4：视觉块只保留能吃图像输入的模型（语音端点各家模型名无规律，不做能力过滤）
      const cap: ModelCapability | null =
        modality === 'vision' || modality === 'diagram'
          ? 'vision'
          : modality === 'imagegen'
            ? 'imagegen'
            : null;
      const usable = cap ? filterModelsByCapability(models, cap).list : models;
      const capLabel = cap === 'vision' ? '图像输入' : cap === 'imagegen' ? '出图' : '语音转写';
      setModelOptions(usable.map((m) => m.id));
      if (usable.length === 0 && cap) {
        setFetchMessage(`共拉到 ${models.length} 个模型，但没有检测到支持${capLabel}的：${emptyCapabilityHint(cap)}`);
      } else {
        setFetchMessage(`已获取 ${models.length} 个模型，其中 ${usable.length} 个支持${capLabel}`);
      }
    } catch {
      if (seq !== fetchSeq.current) return;
      setFetchMessage('获取模型列表失败');
    } finally {
      setFetchState('idle');
    }
  };

  const custom = providerId === CUSTOM_PROVIDER_ID;
  // V1.8.4：视觉按「能否吃图像输入」过滤；语音端点的模型名各家毫无规律，过滤只会误伤，故传 null 原样保留
  const capability: ModelCapability | null =
    modality === 'vision' || modality === 'diagram'
      ? 'vision'
      : modality === 'imagegen'
        ? 'imagegen'
        : null;
  /*
   * 「跟随语言模型」这个空选项只对**同类模型**成立：视觉块留空 → 用主模型的视觉能力，
   * 语音块留空 → 用主模型的 key 换一家转写服务。文生图不适用 —— 语言模型不可能
   * 「顺便」出图，给它一个更准的口径：留空 = 用上面填的模型名。
   */
  const followLabel =
    modality === 'imagegen'
      ? ''
      : `跟随语言模型${fallback.model ? `（${fallback.model}）` : '（whisper-1）'}`;

  return (
    <>
      <div className="set-divider" />
      <div className="classisland-section">{title}</div>
      <p className="settings-note">{desc}</p>
      <div className="set-field">
        <span className="set-label">提供商</span>
        <select
          className="text-input"
          value={providerId}
          onChange={(e) => applyProvider(e.target.value)}
        >
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <TextField
        label="接口地址"
        value={baseUrl}
        placeholder="留空复用语言模型的接口地址"
        onChange={(v) => {
          markEdited();
          setBaseUrl(v);
        }}
      />
      <div className="api-status-row">
        <span className="set-label">连接状态</span>
        <span className="api-status" data-state={status} title={testMessage}>
          {API_STATUS_TEXT[status]}
        </span>
      </div>
      <TextField
        label="API Key"
        value={apiKey}
        password
        placeholder={fallback.apiKey ? '留空复用语言模型的 API Key' : '填写该服务的 API Key'}
        onChange={(v) => {
          markEdited();
          setApiKey(v);
        }}
      />
      {custom ? (
        <TextField
          label="模型"
          value={model}
          placeholder="留空跟随语言模型"
          onChange={(v) => {
            markEdited();
            setModel(v);
          }}
        />
      ) : (
        <CapabilityModelSelect
          label="模型"
          capability={capability}
          value={model}
          fetched={fetchedModels}
          fallbacks={modelOptions}
          emptyLabel={followLabel}
          onChange={(v) => {
            markEdited();
            setModel(v);
          }}
        />
      )}
      {extra}
      <div className="api-actions">
        <button
          type="button"
          className="link"
          disabled={testState === 'testing' || !effBase.trim() || !effKey.trim()}
          onClick={() => void testConnection()}
        >
          测试连接
        </button>
        <button
          type="button"
          className="link"
          disabled={fetchState === 'fetching' || !effBase.trim() || !effKey.trim()}
          onClick={() => void fetchModels()}
        >
          获取模型列表
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            markEdited();
            setApiKey('');
          }}
        >
          清除 Key
        </button>
        <button type="button" className="link api-save" disabled={unchanged} onClick={() => void save()}>
          保存
        </button>
        {saved && <span className="api-saved">已保存</span>}
      </div>
      {fetchMessage && <p className="settings-note">{fetchMessage}</p>}
    </>
  );
}

export function Model({ s, set }: GroupProps): JSX.Element {
  const [baseUrl, setBaseUrl] = useState(s.baseUrl);
  const [apiKey, setApiKey] = useState(s.apiKey);
  const [model, setModel] = useState(s.model);
  const [temperature, setTemperature] = useState(s.temperature);
  const [dirty, setDirty] = useState(false);
  const [testState, setTestState] = useState<ApiTestStatus | 'testing' | 'idle'>('idle');
  const [testMessage, setTestMessage] = useState('');
  const [saved, setSaved] = useState(false);
  // v1.0.3：提供商预设 + 模型下拉（不再暴露 AI 模式 mock 切换）
  const [providerId, setProviderId] = useState<string>(() => providerIdOf(s.baseUrl));
  const [modelOptions, setModelOptions] = useState<string[]>(() => initialModelOptions(s.baseUrl, s.model));
  // V1.8.4：接口原始条目（带能力线索）。为 null 表示尚未拉取，此时下拉用预设清单
  const [fetchedModels, setFetchedModels] = useState<ModelInfo[] | null>(null);
  const [fetchState, setFetchState] = useState<'idle' | 'fetching'>('idle');
  const [fetchMessage, setFetchMessage] = useState('');
  /**
   * 决策 #39：高级设置折叠。默认收起——老师打开这一页 95% 是为了填地址和 Key，
   * 温度和翻译/润色风格属于「调一次就再也不动」的参数，不该跟在那几项后面抢注意力。
   * 折叠状态不持久化：每次进设置都回到「只看常用项」。
   */
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const testSeq = useRef(0);
  const fetchSeq = useRef(0);

  useEffect(() => {
    if (dirty) return;
    setBaseUrl(s.baseUrl);
    setApiKey(s.apiKey);
    setModel(s.model);
    setTemperature(s.temperature);
    setProviderId(providerIdOf(s.baseUrl));
    setModelOptions(initialModelOptions(s.baseUrl, s.model));
  }, [s, dirty]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 1800);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const unchanged = baseUrl === s.baseUrl && apiKey === s.apiKey && model === s.model && temperature === s.temperature;
  const status = !apiKey.trim() ? 'empty' : testState;
  const statusText = API_STATUS_TEXT;

  /**
   * 配置被改动 → 落盘的旧校验结论立刻作废。
   * 不清就会导致「换了 Key / 地址，状态点还假装连接正常」的假绿。
   */
  const invalidateAiTested = (): void => {
    if (s.aiTested) void set({ aiTested: null });
  };

  const markEdited = (): void => {
    testSeq.current += 1;
    fetchSeq.current += 1;
    setDirty(true);
    setTestState('idle');
    setTestMessage('');
    setFetchMessage('');
    setSaved(false);
    invalidateAiTested();
  };

  /** 选择提供商预设：自动填好接口地址与默认模型并立即落盘；custom 不自动填充 */
  const applyProvider = (id: string): void => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === id);
    markEdited();
    setProviderId(id);
    if (!preset || id === CUSTOM_PROVIDER_ID) return;
    setModelOptions([...preset.models]);
    setFetchedModels(null);
    setBaseUrl(preset.baseUrl);
    setModel(preset.defaultModel);
    void set({ baseUrl: preset.baseUrl, model: preset.defaultModel });
  };

  const save = async (): Promise<void> => {
    testSeq.current += 1;
    fetchSeq.current += 1;
    await set({ baseUrl, apiKey, model, temperature });
    setDirty(false);
    setTestState('idle');
    setTestMessage('');
    setFetchMessage('');
    setSaved(true);
  };

  const clearApiKey = async (): Promise<void> => {
    testSeq.current += 1;
    fetchSeq.current += 1;
    setApiKey('');
    setTestState('idle');
    setTestMessage('');
    setFetchMessage('');
    setSaved(false);
    // Key 没了 → 旧结论同样作废
    await set({ apiKey: '', aiTested: null });
  };

  /**
   * 测试连接：结论同时写进 settings.aiTested（V1.8.4）。
   * 此前结论只在内存 store 里，导致设置窗测通过、实况窗仍显示「AI 待验证」，
   * 退出重进还要重测。落盘后配合 set() 的持久化 + 广播，两个窗口与重启后都同源。
   */
  const testConnection = async (): Promise<void> => {
    const seq = ++testSeq.current;
    setTestState('testing');
    setTestMessage('');
    try {
      const result = await window.aibar.ai.testApi({ baseUrl, apiKey, model });
      if (seq !== testSeq.current) return;
      setTestState(result.status);
      setTestMessage(result.message ?? '');
      void set({
        aiTested: { status: result.status, model, baseUrl, at: Date.now() },
      });
    } catch {
      if (seq !== testSeq.current) return;
      setTestState('unknown');
      setTestMessage('连接校验失败');
      void set({
        aiTested: { status: 'unknown', model, baseUrl, at: Date.now() },
      });
    }
  };

  /** 获取模型列表（需 API Key）：成功则用返回值按能力过滤后刷新各下拉 */
  const fetchModels = async (): Promise<void> => {
    const seq = ++fetchSeq.current;
    setFetchState('fetching');
    setFetchMessage('');
    try {
      const models = await window.aibar.ai.listModels({ baseUrl, apiKey, model });
      if (seq !== fetchSeq.current) return;
      if (models.length === 0) {
        setFetchMessage('未获取到模型列表，请检查接口地址与 API Key');
        return;
      }
      setFetchedModels(models);
      const chat = filterModelsByCapability(models, 'chat').list;
      const visionCount = filterModelsByCapability(models, 'vision').list.length;
      const imageCount = filterModelsByCapability(models, 'imagegen').list.length;
      setFetchMessage(
        `已获取 ${models.length} 个模型：${chat.length} 个可对话、${visionCount} 个能识图、${imageCount} 个能出图（下拉按用途分别过滤）`,
      );
      const firstChat = chat[0]?.id;
      if (!models.some((m) => m.id === model) && firstChat) {
        markEdited();
        setModel(firstChat);
      }
    } catch {
      if (seq !== fetchSeq.current) return;
      setFetchMessage('获取模型列表失败');
    } finally {
      setFetchState('idle');
    }
  };

  const imageGen = s.imageGen ?? { enabled: false, model: '', size: '1024x1024' };

  return (
    <div className="settings-scroll">
      <div className="set-field">
        <span className="set-label">提供商</span>
        <select
          className="text-input"
          value={providerId}
          onChange={(e) => applyProvider(e.target.value)}
        >
          {PROVIDER_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <TextField label="接口地址" value={baseUrl} onChange={(v) => { markEdited(); setBaseUrl(v); }} />
      <div className="api-status-row">
        <span className="set-label">连接状态</span>
        <span className="api-status" data-state={status} title={testMessage}>{statusText[status]}</span>
      </div>
      <TextField label="API Key" value={apiKey} password onChange={(v) => { markEdited(); setApiKey(v); }} />
      {providerId === CUSTOM_PROVIDER_ID ? (
        <TextField label="模型" value={model} onChange={(v) => { markEdited(); setModel(v); }} />
      ) : (
        <CapabilityModelSelect
          label="模型"
          capability="chat"
          value={model}
          fetched={fetchedModels}
          fallbacks={modelOptions}
          onChange={(v) => { markEdited(); setModel(v); }}
        />
      )}
      <div className="api-actions">
        <button type="button" className="link" disabled={testState === 'testing' || !baseUrl.trim() || !apiKey.trim()} onClick={() => void testConnection()}>测试连接</button>
        <button type="button" className="link" disabled={fetchState === 'fetching' || !baseUrl.trim() || !apiKey.trim()} onClick={() => void fetchModels()}>获取模型列表</button>
        <button type="button" className="link" onClick={() => void clearApiKey()}>清除</button>
        <button type="button" className="link api-save" disabled={unchanged} onClick={() => void save()}>保存</button>
        {saved && <span className="api-saved">已保存</span>}
      </div>
      {fetchMessage && <p className="settings-note">{fetchMessage}</p>}

      {/*
        决策 #39：「高级设置」折叠，默认收起。
        只有这三项进来：温度（影响输出随机性）、翻译目标语言、润色风格——
        都是「设一次就再也不动」的参数。提供商 / 接口地址 / Key / 模型 / 测试连接
        留在外面平铺，因为那是老师每天真要看的两三行。
        视觉模型、语音识别、图解三段**故意不折**：它们是独立的模型选择，不是高级参数，
        折进去会让「千问看图 + DeepSeek 聊天」这个常见配置变得找不到。
      */}
      <button
        type="button"
        className="model-advanced-toggle"
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen((v) => !v)}
      >
        <span className="nav-caret" aria-hidden="true">
          ▸
        </span>
        <span>高级设置</span>
      </button>
      {advancedOpen && (
        <div className="model-advanced-body">
          <SliderField label="温度" value={temperature} min={0} max={1} step={0.1} onChange={(v) => { markEdited(); setTemperature(v); }} />
          <TextField label="翻译目标语言" value={s.translateTargetLang} onChange={(v) => void set({ translateTargetLang: v })} />
          <TextField label="润色风格" value={s.polishStyle} onChange={(v) => void set({ polishStyle: v })} />
        </div>
      )}
      {/*
        V1.6.1 缺陷修复：视觉（图像识别）与语音识别模型从「语言模型」里独立出来。
        此前三者共用 baseUrl / apiKey / model，导致「DeepSeek 做语言 + Qwen 做视觉」无法成立。
        两块与上方语言块同一套交互：选预设 → 自动填地址与默认模型 → 只需补 API Key。
      */}
      <ModalityModel
        modality="vision"
        title="视觉（图像识别）模型"
        desc="截图提问、看懂图片都走这里。想让千问看图、DeepSeek 聊天，就在这块选「阿里云百炼」并填百炼的 Key；三项都留空＝直接用上面的语言模型。"
        value={s.visionApi ?? { baseUrl: '', apiKey: '', model: '' }}
        fallback={{ baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model }}
        onSave={(next) => set({ visionApi: next })}
      />

      <ModalityModel
        modality="voice"
        title="语音识别模型"
        desc="上课听讲、语音输入都靠这块把声音变成文字。这类服务常常和聊天模型不是同一家，可能要另填一个 Key；留空＝用上面的语言模型。"
        value={{
          baseUrl: s.voiceRecognition.baseUrl ?? '',
          apiKey: s.voiceRecognition.apiKey ?? '',
          model: s.voiceRecognition.model ?? '',
        }}
        fallback={{ baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model }}
        onSave={(next) => set({ voiceRecognition: { ...s.voiceRecognition, ...next } })}
        extra={
          <Toggle
            label="启用听声"
            desc="开启后，上文科课时会自动开着麦克风，定时把讲课声转成文字"
            checked={s.voiceRecognition.enabled}
            onChange={(v) => void set({ voiceRecognition: { ...s.voiceRecognition, enabled: v } })}
          />
        }
      />

      {/*
        fix4：图解模型独立配置——老师原话「图解模型的 API key 呢？图解模型与上面的模型
        应该一样支持选择模型，填写 API key 什么的」。复用 ModalityModel 同一套交互
        （选预设 / 填 Key / 选模型 / 测试连接 / 保存），与视觉模型走同样的能力过滤分支。
        包一层 data-setting-id 便于可见性审计。
      */}
      <div data-setting-id="model.diagramApi">
        <ModalityModel
          modality="diagram"
          title="图解模型"
          desc="理科题画 SVG 示意图走这里，可单独选模型、填接口地址与 API Key。三项留空＝先回落视觉模型、再回落主模型；跨服务商（如百炼做图解、DeepSeek 做对话）必须单独填 API Key。"
          value={s.diagramApi ?? { baseUrl: '', apiKey: '', model: '' }}
          fallback={{ baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model }}
          onSave={(next) => set({ diagramApi: next })}
        />
      </div>

      {/*
        Valpha-fix8：图解（图像生成）从「三件套」升级为**独立的一套模型配置**。

        用户原话：「必须每一个都要 API KEY 模型厂模型列表连接测试」「我估计是你这个位置有问题」。
        上一版这里只有一个模型下拉，地址与 Key 硬性沿用语言模型的 —— 语言模型是 DeepSeek 时，
        `Qwen/Qwen-Image-Edit` 被发到 `api.deepseek.com/images/generations`，端点根本不存在，
        表现就是老师点了「让 AI 读题生成实验」之后一路等到超时。

        现在与视觉 / 语音 / 图解 SVG 三块完全同构：选提供商 → 自动填地址与默认模型 →
        补 API Key → 测试连接 / 获取模型列表 → 保存。三项留空仍回落语言模型（老配置行为不变）。
      */}
      <div data-setting-id="model.imageGen">
        <ModalityModel
          modality="imagegen"
          title="图解（图像生成）"
          desc="图解 SVG 拿不到时，用这里配置的文生图模型兜底画一张静态示意图。出图是独立端点（/images/generations），与聊天模型不是同一家、Key 也不通用：想用百炼出图就选「阿里云百炼」并填百炼的 Key，不要拿 DeepSeek 的 Key 去顶。"
          value={{
            baseUrl: imageGen.baseUrl ?? '',
            apiKey: imageGen.apiKey ?? '',
            model: imageGen.model ?? '',
          }}
          fallback={{ baseUrl: s.baseUrl, apiKey: s.apiKey, model: s.model }}
          onSave={(next) => set({ imageGen: { ...imageGen, ...next } })}
          extra={
            <>
              <Toggle
                label="启用图解生成图像"
                desc="关掉后不调出图接口，图解只给文字讲解与 SVG 演示"
                checked={imageGen.enabled}
                onChange={(v) => void set({ imageGen: { ...imageGen, enabled: v } })}
              />
              <div className="set-field">
                <span className="set-label">图像尺寸</span>
                <select
                  className="text-input"
                  value={imageGen.size}
                  onChange={(e) => void set({ imageGen: { ...imageGen, size: e.target.value } })}
                >
                  {IMAGE_SIZES.includes(imageGen.size) ? null : (
                    <option key={imageGen.size} value={imageGen.size}>
                      {imageGen.size || '自定义'}
                    </option>
                  )}
                  {IMAGE_SIZES.map((sz) => (
                    <option key={sz} value={sz}>
                      {sz}
                    </option>
                  ))}
                </select>
              </div>
            </>
          }
        />
      </div>
    </div>
  );
}
