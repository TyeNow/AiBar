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
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  ApiTestStatus, CloudAccountInfo, CloudKnowledgeItem, CloudSceneItem, CloudUsage,
  ModelCapability, ModelInfo, Settings, UpdateManifest, UpdateProgress,
} from '../../../shared/types';
import {
  PROVIDER_PRESETS,
  CUSTOM_PROVIDER_ID,
  matchProviderByBaseUrl,
  sameOrigin,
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
    /**
     * fix22：**跨服务商时清空 API Key**。
     *
     * 旧实现无条件沿用输入框里的旧 Key：`onSave({ baseUrl: 新地址, apiKey: 旧 Key })`。
     * 于是老师把视觉模型从「硅基流动」换成「OpenAI」，硅基流动的 Key 被原样带到
     * api.openai.com —— 一次 401（误导），以及一次真实的 **Key 泄露**。
     *
     * 主进程（ai-service.ts）对视觉/图解/语音模态都有「跨源不共用 Key」的拦截，
     * 但**主模型这一路没有**：地址与 Key 存在同一份设置里，主进程无从分辨
     * 「这个 Key 是新服务商的还是旧服务商的」。所以必须在这里——换地址的那一刻——
     * 把不该带走的 Key 留下。
     *
     * 同源（例如 api.deepseek.com → api.deepseek.com/v1）则保留：Key 本来就通用。
     */
    const crossOrigin = !sameOrigin(preset.baseUrl, value.baseUrl);
    const nextKey = crossOrigin ? '' : apiKey;
    if (crossOrigin) setApiKey('');
    // 预设即落盘（地址 + 模型），用户接下来只需补 API Key
    void onSave({ baseUrl: preset.baseUrl, apiKey: nextKey, model: preset.defaultModel });
    if (crossOrigin) {
      void window.aibar.app.toast({
        id: `provider-key-cleared-${modality}-${Date.now()}`,
        kind: 'info',
        title: '已切换服务商',
        message: 'API Key 已清空（两家服务商的 Key 不通用），请填写新服务商的 Key。',
        durationMs: 4000,
      });
    }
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

/**
 * fix20「要记住配置」：切换分组时设置窗只卸载分组组件，局部 state 会丢。
 * 把云端登录表单的草稿放在模块级内存里，回来时自动恢复。
 * **密码绝不落盘、不进设置、不进备份**——只在当前窗口存活，关掉即消失。
 * 网关地址、登录令牌、后台下发的模型清单本来就在主进程 settings.cloud 里持久化，重启后仍在。
 */
interface CloudFormDraft {
  username: string;
  password: string;
  password2: string;
  displayName: string;
  mode: 'login' | 'register';
}
let cloudFormDraft: CloudFormDraft = {
  username: '', password: '', password2: '', displayName: '', mode: 'login',
};

/** 千分位：1234567 → 1,234,567，避免一串数字看不清 */
function fmtInt(value: unknown): string {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n).toLocaleString('zh-CN') : '0';
}

/** 金额：单价是元/百万 token，一次点球大约一分钱，小于一分时多留两位 */
function fmtCost(value: unknown): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0.00';
  return n < 0.01 ? n.toFixed(4) : n.toFixed(2);
}

/**
 * Vbeta 云端网关卡片（fix19）：账号密码登录 + 后台只读配置 + 用量快照。
 *
 * 链路：老师用**账号密码**在应用内登录；模型、API Key、学科策略一律由网页后台集中配置，
 * 桌面端只拿只读 config。这里没有模型下拉、没有 BYOK 密码框，也不保存任何上游密钥——
 * 终端根本接触不到 Key。用量只做展示：平台不设额度，也不在本端拦任何调用。
 */
function CloudGateway({ s, set }: GroupProps): JSX.Element {
  const cloud = s.cloud ?? {
    enabled: false,
    baseUrl: 'https://aibar.ty2c.com',
    token: '',
    loginName: '',
    displayName: '',
    tenantName: '',
    role: '',
    config: null,
  };
  const [info, setInfo] = useState<CloudAccountInfo | null>(null);
  // fix20：初始值从模块级草稿恢复（切分组回来不丢输入）
  const [username, setUsername] = useState(() => cloudFormDraft.username);
  const [password, setPassword] = useState(() => cloudFormDraft.password);
  const [password2, setPassword2] = useState(() => cloudFormDraft.password2);
  const [displayName, setDisplayName] = useState(() => cloudFormDraft.displayName);
  const [mode, setMode] = useState<'login' | 'register'>(() => cloudFormDraft.mode);
  const [msg, setMsg] = useState('');

  /** 输入随时同步到内存草稿；不写 localStorage、不写设置文件 */
  useEffect(() => {
    cloudFormDraft = { username, password, password2, displayName, mode };
  }, [username, password, password2, displayName, mode]);
  const [busy, setBusy] = useState(false);
  /** fix19：用量快照只存在内存里，不写设置、不进备份 */
  const [usage, setUsage] = useState<CloudUsage | null>(null);
  const [usageBusy, setUsageBusy] = useState(false);
  /** fix20：同步 / 上报 / 检查更新的按钮态（只影响按钮文字，不挡其它操作） */
  const [extraBusy, setExtraBusy] = useState('');
  /** fix20 / B：云端场景库摘要列表（不含正文） */
  const [scenes, setScenes] = useState<CloudSceneItem[]>([]);
  const [scenesLoaded, setScenesLoaded] = useState(false);
  /** fix21 / 校本知识库：我的资料摘要列表 */
  const [kb, setKb] = useState<CloudKnowledgeItem[]>([]);
  const [kbLoaded, setKbLoaded] = useState(false);
  /** fix21 / D：更新下载进度（主进程广播） */
  const [upd, setUpd] = useState<UpdateProgress | null>(null);
  /** fix21 / D：服务端清单（有下载地址才能下载） */
  const [updManifest, setUpdManifest] = useState<UpdateManifest | null>(null);

  useEffect(() => {
    let alive = true;
    // preload 桥缺失 / 旧版测试环境里 window.aibar.cloud 可能不存在，不能让设置页白屏
    const bridge = window.aibar?.cloud;
    if (!bridge || typeof bridge.status !== 'function') return () => { alive = false; };
    void bridge
      .status()
      .then((v) => { if (alive) setInfo(v); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const loggedIn = info?.loggedIn ?? Boolean(cloud.token.trim());
  const cfg = info?.config ?? cloud.config ?? null;

  /** 拉一次用量；老版本 preload 没有 usage 桥时静默跳过，设置页照常可用 */
  const loadUsage = useCallback(async (): Promise<void> => {
    const bridge = window.aibar?.cloud;
    if (!bridge || typeof bridge.usage !== 'function') return;
    try {
      setUsage(await bridge.usage());
    } catch {
      /* 看板读不到不影响登录与生成，留空并给「刷新用量」按钮 */
    }
  }, []);

  useEffect(() => {
    if (!loggedIn) {
      setUsage(null);
      return;
    }
    void loadUsage();
  }, [loggedIn, loadUsage]);

  /** fix21 / D：订阅更新下载进度（主进程广播，所有窗口都能收到） */
  useEffect(() => {
    const bridge = window.aibar?.cloud;
    if (!bridge || typeof bridge.onUpdateProgress !== 'function') return () => undefined;
    const off = bridge.onUpdateProgress((p) => setUpd(p));
    return () => off();
  }, []);

  const doRefreshUsage = async (): Promise<void> => {
    setUsageBusy(true);
    try {
      await loadUsage();
    } finally {
      setUsageBusy(false);
    }
  };

  /** fix20 / G：上传或恢复偏好设置（主进程组装载荷，密钥与令牌都不上云） */
  const doSync = async (action: 'push' | 'pull'): Promise<void> => {
    setExtraBusy(action);
    try {
      const bridge = window.aibar?.cloud;
      if (!bridge || typeof bridge.sync !== 'function') {
        setMsg('这个版本还不支持云同步');
        return;
      }
      const r = await bridge.sync(action);
      setMsg(r.ok
        ? (action === 'push' ? `已上传到云端（第 ${r.revision} 版）` : (r.message || '已恢复云端设置'))
        : (r.message || '同步失败'));
      if (r.ok && action === 'pull') void loadUsage();
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '同步失败'));
    } finally {
      setExtraBusy('');
    }
  };

  /** fix20 / E：手动上报一次诊断摘要（没开选通时主进程会直接拒绝，不发包） */
  const doReport = async (): Promise<void> => {
    setExtraBusy('report');
    try {
      const bridge = window.aibar?.cloud;
      const ok = bridge && typeof bridge.report === 'function'
        ? (await bridge.report({ kind: 'diagnostics', metrics: {} })).ok
        : false;
      setMsg(ok ? '已上报诊断摘要（仅结构化计数）' : '未上报：请先在「悬浮球 → 排查与反馈」里开启允许上报');
    } catch {
      setMsg('上报失败，请检查网络');
    } finally {
      setExtraBusy('');
    }
  };

  /** fix21 / D：检查服务端最新版本，并记住清单（有下载地址才能点「下载更新」） */
  const doCheckUpdate = async (): Promise<void> => {
    setExtraBusy('update');
    try {
      await loadUsage();
      const usage = await window.aibar.cloud.usage();
      const v = usage?.latestVersion;
      if (!v) {
        setMsg('暂时读不到版本信息');
        return;
      }
      // 完整清单（下载地址 + 校验值）由主进程随用量一起带回来；
      // 渲染层不直接发 HTTP 到云端，也拿不到可执行文件的下载入口。
      setUpdManifest(usage?.latest ?? null);
      setMsg(`服务端最新版本：${v}`);
    } catch {
      setMsg('检查更新失败，请检查网络');
    } finally {
      setExtraBusy('');
    }
  };

  /** fix21 / D：下载更新包（主进程下载并校验 sha256，不自动安装） */
  const doDownloadUpdate = async (): Promise<void> => {
    const bridge = window.aibar?.cloud;
    if (!bridge || typeof bridge.downloadUpdate !== 'function') {
      setMsg('这个版本还不支持在线下载更新');
      return;
    }
    if (!updManifest) {
      setMsg('先点「检查更新」拿到版本清单');
      return;
    }
    setExtraBusy('download');
    try {
      const r = await bridge.downloadUpdate(updManifest);
      setMsg(r.ok ? (r.message || '下载完成，请双击安装') : (r.message || '下载失败'));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '下载失败'));
    } finally {
      setExtraBusy('');
    }
  };

  /** fix20 / B：拉一次云端场景库列表（只读摘要） */
  const doLoadScenes = async (): Promise<void> => {
    setExtraBusy('scenes');
    try {
      const bridge = window.aibar?.cloud;
      if (!bridge || typeof bridge.scenes !== 'function') {
        setMsg('这个版本还不支持场景云库');
        return;
      }
      const r = await bridge.scenes();
      setScenes(Array.isArray(r?.items) ? r.items : []);
      setScenesLoaded(true);
      if (!r?.ok) setMsg(r?.message || '读取场景库失败');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '读取场景库失败'));
    } finally {
      setExtraBusy('');
    }
  };

  /** fix21 / 校本知识库：拉一次我的资料列表 */
  const doLoadKnowledge = async (): Promise<void> => {
    setExtraBusy('kb');
    try {
      const bridge = window.aibar?.cloud;
      if (!bridge || typeof bridge.knowledge !== 'function') {
        setMsg('这个版本还不支持校本资料');
        return;
      }
      const r = await bridge.knowledge();
      setKb(Array.isArray(r?.items) ? r.items : []);
      setKbLoaded(true);
      if (!r?.ok) setMsg(r?.message || '读取校本资料失败');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '读取校本资料失败'));
    } finally {
      setExtraBusy('');
    }
  };

  /** fix20 / B：把云库里选中的场景载入实验台 */
  const doOpenScene = async (id: number): Promise<void> => {
    setExtraBusy(`open-${id}`);
    try {
      const lab = window.aibar?.lab;
      if (!lab || typeof lab.openScene !== 'function') {
        setMsg('这个版本还不支持载入云端场景');
        return;
      }
      const r = await lab.openScene(id);
      setMsg(r.ok ? (r.message || '已载入') : (r.message || '载入失败'));
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '载入失败'));
    } finally {
      setExtraBusy('');
    }
  };

  const doLogin = async (): Promise<void> => {
    setBusy(true);
    setMsg('');
    try {
      const r = await window.aibar.cloud.login({ username, password });
      if (!r.ok) {
        setMsg(r.message ?? '登录失败');
        return;
      }
      setPassword('');
      setInfo(await window.aibar.cloud.status());
      void loadUsage();
      setMsg('登录成功，已同步网页后台配置');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '登录失败'));
    } finally {
      setBusy(false);
    }
  };

  /**
   * 注册并登录：账号 + 密码即可开一个独立空间。
   * 注册成功后云端直接签发令牌，接着让老师去网页后台填自己的 API Key、勾模型。
   */
  const doRegister = async (): Promise<void> => {
    if (password !== password2) {
      setMsg('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      const r = await window.aibar.cloud.register({ username, password, displayName });
      if (!r.ok) {
        setMsg(r.message ?? '注册失败');
        return;
      }
      setPassword('');
      setPassword2('');
      setInfo(await window.aibar.cloud.status());
      void loadUsage();
      setMsg('注册成功。请到网页后台「API 密钥」填写你自己的 Key，再勾选要用的模型。');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err ?? '注册失败'));
    } finally {
      setBusy(false);
    }
  };

  const doRefresh = async (): Promise<void> => {
    setBusy(true);
    setMsg('');
    try {
      await window.aibar.cloud.config();
      setInfo(await window.aibar.cloud.status());
      void loadUsage();
      setMsg('已刷新网页后台配置');
    } catch (err) {
      setInfo(await window.aibar.cloud.status().catch(() => null));
      setMsg(err instanceof Error ? err.message : '刷新失败');
    } finally {
      setBusy(false);
    }
  };

  const doLogout = async (): Promise<void> => {
    await window.aibar.cloud.logout();
    setInfo(await window.aibar.cloud.status());
    setUsage(null);
    setUsername('');
    setPassword('');
    setMsg('已退出登录');
  };

  // 只读展示：后台下发什么就显示什么，老师不选模型
  const usableModels = (cfg?.models ?? []).filter((m) => !m.mock && (m.modality === 'scene' || m.modality === 'chat'));
  const policyEntries = Object.entries(cfg?.subjectPolicies ?? {});

  return (
    <>
      <div className="classisland-section">云端 AI 网关</div>
      <p className="settings-note">
        用管理员分配的<strong>账号密码</strong>登录后，点球「按题生成」走云端网关。
        模型、API Key 与各科策略由<strong>网页后台统一配置</strong>，本端只接收只读配置、不保存任何密钥；
        与本地直连上游二选一，开启且已登录时优先走云端。
        <strong>配置会记住</strong>：网关地址、登录状态与后台模型清单重启后仍在，切换分组也不会丢正在输入的账号密码。
      </p>
      <TextField
        label="网关地址"
        value={cloud.baseUrl}
        placeholder="https://aibar.ty2c.com"
        onChange={(v) => void set({ cloud: { ...cloud, baseUrl: v } })}
      />
      {!loggedIn ? (
        <>
          <div className="api-actions">
            <button
              type="button"
              className="link"
              data-active={mode === 'login'}
              onClick={() => { setMode('login'); setMsg(''); }}
            >
              登录
            </button>
            <button
              type="button"
              className="link"
              data-active={mode === 'register'}
              onClick={() => { setMode('register'); setMsg(''); }}
            >
              注册新账号
            </button>
          </div>
          <TextField label="账号" value={username} placeholder="字母或数字，3–32 位" onChange={setUsername} />
          {mode === 'register' && (
            <TextField label="姓名（可选）" value={displayName} placeholder="怎么称呼你" onChange={setDisplayName} />
          )}
          <TextField
            label="密码"
            value={password}
            password
            placeholder={mode === 'register' ? '至少 8 位，含字母和数字' : '登录密码'}
            onChange={setPassword}
          />
          {mode === 'register' && (
            <TextField label="确认密码" value={password2} password placeholder="再输一次" onChange={setPassword2} />
          )}
          <div className="api-actions">
            <button
              type="button"
              className="link"
              disabled={
                busy ||
                !username.trim() ||
                !password ||
                (mode === 'register' && password.length < 8)
              }
              onClick={() => void (mode === 'register' ? doRegister() : doLogin())}
            >
              {busy ? '处理中…' : mode === 'register' ? '注册并登录' : '登录'}
            </button>
          </div>
          {mode === 'register' && (
            <p className="settings-note">
              注册后就是一个独立账号：你自己的 API Key、你自己勾选的模型，与其他账号互不影响。
            </p>
          )}
        </>
      ) : (
        <>
          {/*
            fix21 · 登录状态改成一个「账号卡」：
            原来是「标签 | 状态胶囊」一行 + 下一行两个右对齐链接，
            状态与操作分离、按钮浮在右下角，读起来像两段不相干的东西。
            现在把身份、状态与两个操作收进一张卡：谁登录了 + 一眼看到已登录 + 就地操作。
          */}
          <div className="cloud-account-card">
            <div className="cloud-account-head">
              <span className="set-label">登录状态</span>
              <span className="api-status" data-state="ok">
                已登录：{info?.displayName || cloud.displayName || info?.loginName || cloud.loginName}
              </span>
            </div>
            <div className="api-actions">
              <button type="button" className="link" disabled={busy} onClick={() => void doRefresh()}>
                刷新后台配置
              </button>
              <button type="button" className="link" onClick={() => void doLogout()}>
                退出登录
              </button>
            </div>
          </div>
          {/*
            fix21 · 结构修正：
            此前把一个完整的 <Toggle> 塞进了 .api-status-row（label + 开关的横排容器），
            而 Toggle 自己又带 label/desc/switch 三件套 —— 结果「优先走云端」这行
            出现三层标签挤在一起、说明文字被压到下一行左侧，读起来像三段拼贴。
            这里改成**直接用 Toggle**（它本来就是「标题 + 说明 + 开关」的行），
            标题写「优先走云端」，说明写清楚关闭后的行为。
          */}
          <Toggle
            label="优先走云端"
            desc="开启后，点球「按题生成」优先走云端网关；关闭则回落本地模型"
            checked={cloud.enabled}
            onChange={(v) => void set({ cloud: { ...cloud, enabled: v } })}
          />
          {cfg ? (
            <>
              {/*
                fix21 · 这三块是「后台下发的只读事实」，不是可编辑字段。
                原来用 .set-field（横排 flex）把「标签 + 一段文字」挤在一行，
                文字被压到右侧窄条里换行。现在改成竖排只读块：标签一行、内容一段。
              */}
              <div className="set-field set-field-stack">
                <span className="set-label">默认场景模型</span>
                <p className="settings-note">{cfg.defaultSceneModel || '（后台尚未配置）'}</p>
              </div>
              <div className="set-field set-field-stack">
                <span className="set-label">可用模型（后台下发，只读）</span>
                {usableModels.length === 0 ? (
                  <p className="settings-note">还没有可用模型。请到网页后台「我的模型」填写 API Key 并勾选模型。</p>
                ) : (
                  <p className="settings-note">{usableModels.map((m) => m.name).join('、')}</p>
                )}
              </div>
              {policyEntries.length > 0 && (
                <div className="set-field set-field-stack">
                  <span className="set-label">学科策略（后台下发，只读）</span>
                  <p className="settings-note">
                    {policyEntries
                      .map(([k, v]) => `${cfg.subjects?.find((x) => x.key === k)?.label ?? k} → ${v}`)
                      .join('；')}
                  </p>
                </div>
              )}
              <p className="settings-note">
                模型来自你在网页后台勾选的结果，密钥只保存在服务端，本端不保存任何 API Key。改了模型后点「刷新后台配置」即可生效。
              </p>
            </>
          ) : (
            <p className="settings-note">尚未读取到后台配置，点「刷新后台配置」重试；若提示登录失效请重新登录。</p>
          )}

          {/* fix19 用量看板：只读展示，平台不设额度，本端不拦任何调用 */}
          <div className="set-divider" />
          <div className="classisland-section">用量（只读）</div>
          <p className="settings-note">
            平台不设额度，这里只记录你用了多少 token、折合多少钱。想给自己设个上限，去网页后台「使用情况 → 额度提醒」。
          </p>
          {usage ? (
            <>
              <div className="cloud-usage-grid">
                <div className="cloud-usage-cell">
                  <span className="cloud-usage-label">今日 tokens</span>
                  <strong className="cloud-usage-value">{fmtInt(usage.today?.tokens)}</strong>
                  <span className="cloud-usage-sub">{fmtInt(usage.today?.calls)} 次调用</span>
                </div>
                <div className="cloud-usage-cell">
                  <span className="cloud-usage-label">今日费用（元）</span>
                  <strong className="cloud-usage-value">¥{fmtCost(usage.today?.cost)}</strong>
                  <span className="cloud-usage-sub">本月 ¥{fmtCost(usage.month?.cost)}</span>
                </div>
                <div className="cloud-usage-cell">
                  <span className="cloud-usage-label">本月 tokens</span>
                  <strong className="cloud-usage-value">{fmtInt(usage.month?.tokens)}</strong>
                  <span className="cloud-usage-sub">{fmtInt(usage.month?.calls)} 次调用</span>
                </div>
                <div className="cloud-usage-cell">
                  <span className="cloud-usage-label">累计费用（元）</span>
                  <strong className="cloud-usage-value">¥{fmtCost(usage.total?.cost)}</strong>
                  <span className="cloud-usage-sub">累计 {fmtInt(usage.total?.tokens)} tokens</span>
                </div>
              </div>
              <div className="api-status-row">
                <span className="set-label">每日上限</span>
                <span className="api-status" data-state="ok">
                  {usage.limit?.tokens
                    ? `自设 ${fmtInt(usage.limit.tokens)} tokens · ${usage.limit.action === 'block' ? '到顶暂停' : '只提醒'}`
                    : '不限量'}
                </span>
              </div>
              {usage.limit?.tokens ? (
                <p className="settings-note">
                  今日已用 {fmtInt(usage.today?.used)} / {fmtInt(usage.limit.tokens)} tokens（{fmtInt(usage.today?.percent)}%）。
                  {usage.limit.action === 'block' ? '到顶会暂停云端调用，可在网页后台调整。' : '超出只提醒，不影响使用。'}
                </p>
              ) : (
                <p className="settings-note">当前不限量；平台不会替你设上限，也不会因为用量拦下任何一次讲解。</p>
              )}
            </>
          ) : (
            <p className="settings-note">用量暂时读不到，点「刷新用量」重试；不影响正常使用。</p>
          )}
          <div className="api-actions">
            <button type="button" className="link" disabled={usageBusy} onClick={() => void doRefreshUsage()}>
              {usageBusy ? '刷新中…' : '刷新用量'}
            </button>
          </div>

          {/* fix20：同题缓存 / 密钥健康度 / 版本检查 / 跨设备同步 / 选通遥测 */}
          <div className="set-divider" />
          <div className="classisland-section">省下的调用与维护</div>
          <p className="settings-note">
            同一道题反复点会命中云端缓存，不再调模型、不花钱。这里也能同步偏好设置与检查版本。
          </p>
          <div className="api-status-row">
            <span className="set-label">同题缓存</span>
            <span className="api-status" data-state="ok">
              命中 {fmtInt(usage?.cache?.hits)} 次 · 少烧 {fmtInt(usage?.cache?.savedTokens)} tokens
            </span>
          </div>
          {(usage?.keyHealth ?? []).filter((h) => h.status !== 'ok').length > 0 && (
            <p className="settings-note">
              密钥提醒：{(usage?.keyHealth ?? []).filter((h) => h.status !== 'ok')
                .map((h) => `${h.provider} ${h.statusText}${h.message ? `（${h.message}）` : ''}`)
                .join('；')}
            </p>
          )}
          <div className="api-status-row">
            <span className="set-label">服务端版本</span>
            <span className="api-status" data-state="ok">{usage?.latestVersion || '读取中…'}</span>
          </div>
          {/*
            fix21 / D：更新下载。
            刻意做成「检查 → 下载」两步，且**下载完不自动安装** ——
            静默弹 UAC 在学校机房里是灾难，安装由老师自己双击。
            下载进度由主进程广播（真实字节数，不是假动画）。
          */}
          {updManifest?.downloadUrl && (
            <div className="api-status-row">
              <span className="set-label">可下载版本</span>
              <span className="api-status" data-state="ok">
                {updManifest.version}
                {updManifest.size ? ` · ${(updManifest.size / 1024 / 1024).toFixed(1)} MB` : ''}
              </span>
            </div>
          )}
          {upd && upd.state !== 'idle' && (
            <div className="update-progress">
              <div className="update-progress-bar">
                <i style={{ width: `${upd.percent}%` }} data-state={upd.state} />
              </div>
              <span className="update-progress-text">
                {upd.state === 'downloading' &&
                  (upd.source
                    ? `${upd.source} 下载中 ${upd.percent}%${upd.sourceIndex && upd.sourceCount && upd.sourceCount > 1 ? `（第 ${upd.sourceIndex}/${upd.sourceCount} 个源）` : ''}`
                    : `下载中 ${upd.percent}%`)}
                {upd.state === 'verifying' && '正在校验…'}
                {upd.state === 'done' && '下载完成，请双击安装包'}
                {upd.state === 'error' && (upd.message || '下载失败')}
              </span>
            </div>
          )}
          <div className="api-actions">
            <button type="button" className="link" disabled={extraBusy === 'update'} onClick={() => void doCheckUpdate()}>
              {extraBusy === 'update' ? '检查中…' : '检查更新'}
            </button>
            <button
              type="button"
              className="link"
              disabled={extraBusy === 'download' || !updManifest?.downloadUrl || upd?.state === 'downloading'}
              onClick={() => void doDownloadUpdate()}
            >
              {extraBusy === 'download' ? '下载中…' : '下载更新'}
            </button>
            <button type="button" className="link" disabled={extraBusy === 'push'} onClick={() => void doSync('push')}>
              {extraBusy === 'push' ? '上传中…' : '上传设置'}
            </button>
            <button type="button" className="link" disabled={extraBusy === 'pull'} onClick={() => void doSync('pull')}>
              {extraBusy === 'pull' ? '恢复中…' : '恢复设置'}
            </button>
            <button type="button" className="link" disabled={extraBusy === 'report'} onClick={() => void doReport()}>
              {extraBusy === 'report' ? '上报中…' : '上报诊断'}
            </button>
          </div>
          <p className="settings-note">
            同步只传设置偏好，令牌与密钥在上传前就会被剔除；诊断摘要只含计数指标，需先在「悬浮球 → 排查与反馈」里开启。
          </p>

          {/* fix20 / B：云端场景库 —— 生成过的好场景存在云上，换台电脑也能直接载入 */}
          <div className="set-divider" />
          <div className="classisland-section">场景云库</div>
          <p className="settings-note">
            生成过的实验场景会存到云端（只存标题、公式与读数，不存题目原文）。回来直接载入，不用重跑模型。
          </p>
          <div className="api-actions">
            <button type="button" className="link" disabled={extraBusy === 'scenes'} onClick={() => void doLoadScenes()}>
              {extraBusy === 'scenes' ? '读取中…' : '刷新场景库'}
            </button>
          </div>
          {scenes.length === 0 && scenesLoaded && (
            <p className="settings-note">云库里还没有场景。点球生成一次实验后，它会自动收进这里。</p>
          )}
          {scenes.map((s) => (
            <div className="api-status-row" key={s.id}>
              <span className="set-label" title={s.brief || ''}>
                {s.title}
                {s.visibility === 'shared' ? '（共享）' : ''}
              </span>
              <span className="api-status" data-state="ok">
                {s.subjectLabel || s.subject || '综合'}
                <button
                  type="button"
                  className="link"
                  style={{ marginLeft: 8 }}
                  disabled={extraBusy === `open-${s.id}`}
                  onClick={() => void doOpenScene(s.id)}
                >
                  {extraBusy === `open-${s.id}` ? '载入中…' : '载入实验台'}
                </button>
              </span>
            </div>
          ))}

          {/*
            fix21 / 校本知识库：桌面端只做「确认资料在位」——
            老师需要看到「我传的东西系统真的收到了、而且被用上了几次」。
            上传与编辑在网页后台做（那边有完整编辑体验）。
          */}
          <div className="set-divider" />
          <div className="classisland-section">校本资料</div>
          <p className="settings-note">
            在网页后台「校本资料」里上传讲义、命题说明或公式表，点球「按题生成」时会按学科自动召回最相关的几段，
            让生成的实验贴着你们学校的口径。题目原文与截图不会上传。
          </p>
          <div className="api-actions">
            <button type="button" className="link" disabled={extraBusy === 'kb'} onClick={() => void doLoadKnowledge()}>
              {extraBusy === 'kb' ? '读取中…' : '刷新资料'}
            </button>
          </div>
          {kb.length === 0 && kbLoaded && (
            <p className="settings-note">还没有上传资料。到网页后台「校本资料」上传一份，再回来刷新。</p>
          )}
          {kb.map((k) => (
            <div className="api-status-row" key={k.id}>
              <span className="set-label" title={k.excerpt || ''}>{k.title}</span>
              <span className="api-status" data-state="ok">
                {k.subject || '不限学科'} · 被召回 {k.useCount ?? 0} 次
              </span>
            </div>
          ))}
        </>
      )}
      {msg && <p className="settings-note">{msg}</p>}
      <div className="set-divider" />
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
    /**
     * fix22：**跨服务商时清空 API Key**（主模型这一路原先完全没有这道保护）。
     *
     * 旧实现只改地址与模型，settings 里的 apiKey 原样留着：
     * 老师从 DeepSeek 换到 OpenAI，DeepSeek 的 Key 就被发到了 api.openai.com ——
     * 一次误导性的 401，以及一次真实的 **Key 泄露**。
     *
     * 主进程无法分辨「这个 Key 属于新地址还是旧地址」（地址与 Key 同存一份设置），
     * 所以只能在这里——换地址的那一刻——把不该带走的 Key 留下。
     * 同源（同一家的不同路径）则保留：Key 本来就通用。
     */
    const crossOrigin = !sameOrigin(preset.baseUrl, s.baseUrl);
    if (crossOrigin) {
      setApiKey('');
      // 旧 Key 失效 → 旧的「连接正常」结论也一并作废
      invalidateAiTested();
      void set({ baseUrl: preset.baseUrl, apiKey: '', model: preset.defaultModel });
      void window.aibar.app.toast({
        id: `provider-key-cleared-main-${Date.now()}`,
        kind: 'info',
        title: '已切换服务商',
        message: 'API Key 已清空（两家服务商的 Key 不通用），请填写新服务商的 Key。',
        durationMs: 4000,
      });
      return;
    }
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
      {/* fix20：云端 AI 网关放在所有模型设置最前面 —— 老师第一眼要看到的是
          「登录哪个账号、用了多少」，而不是压在六个本地模型卡片后面。 */}
      <CloudGateway s={s} set={set} />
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
