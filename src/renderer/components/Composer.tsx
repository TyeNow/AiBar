/**
 * Composer.tsx（T05/F4/D20）：输入坞。完整模式含引用卡/附件区；紧凑模式（迷你条）为单行。
 * 附件区（截图/文件 chips）+ 输入框（自适应）+ 截图/附件/语音按钮 + 发送/停止。
 * 引用卡就绪不自动发送（D20）；监听 sendToken 自动发送（划词动作 / 聚焦）。
 *
 * V1.8.6：提问场景功能整体下线——输入框不再显示「自动识别：xx」提示行与置信度徽标，
 * 也不再调用场景路由（route）。Composer 与场景彻底解耦。
 *
 * v1.8.1 / D4（真缺陷修复：语音输入在 Electron 里根本不可用）：
 * 旧实现依赖 Web Speech API（getSpeechRecognitionCtor()），而 Electron 里拿不到
 * SpeechRecognition 构造器 → 麦克风要么消失、要么恒禁用。现在改走「录音 → 主进程转写」：
 *   1) 麦克风按钮**无条件渲染**，与任何能力探测无关；
 *   2) 按一下开始录音、再按一下结束（不是按住说话）；录音中另有「取消」按钮 / Esc 可丢弃；
 *   3) 结束后 encodeWav（与球听声共用 features/speech/wav.ts）+ window.aibar.voice.transcribe
 *      → 主进程用 settings.voiceRecognition 配置调用云端转写；
 *   4) 每条错误路径都有可见 toast（未配置 / 鉴权失败 / 无麦克风权限 / 超时），
 *      且无论成功失败按钮都回到可点态，绝不卡在录音中。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSessionStore } from '../stores/session-store';
import { useSettingsStore } from '../stores/settings-store';
import { concatSamples, encodeWav } from '../features/speech/wav';
/**
 * chip 渲染数据、发送按钮禁用条件、语音错误文案已抽成纯函数（渲染层测试补强），
 * 组件只负责「怎么画」。
 */
import {
  attachmentChip,
  classifyVoiceError,
  readableVoiceError,
  sendDisabled,
} from '../features/composer/logic';
import type { ToastKind } from '../../shared/types';
import { IconScreenshot, IconAttach, IconSend, IconStop, IconClose, IconMic } from './Icons';
import { AttachmentThumb } from './AttachmentThumb';
import './Composer.css';

/** 语音输入三态：空闲 / 录音中 / 转写中（转写中按钮禁用但恒在，不留 loading 骨架） */
type MicPhase = 'idle' | 'recording' | 'transcribing';

/** 录音期间采集的音频资源（全部集中在一次 teardown 里释放） */
interface RecorderNodes {
  stream: MediaStream;
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  proc: ScriptProcessorNode;
  /** 静音增益：给 ScriptProcessor 一个输出端，避免麦克风原声回放 */
  mute: GainNode;
}

/** 一次录音最多采集约 60s 音频（约 5.7MB WAV），超出自动截断，防止误按录到一整节课 */
const MAX_RECORD_MS = 60_000;

/** 弹一条统一 toast（主进程浮层窗渲染，任何窗口都必定可见） */
function toast(kind: ToastKind, title: string, message: string): void {
  void window.aibar.app.toast({
    id: `composer-voice-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind,
    title,
    message,
  });
}

export function Composer({ compact = false }: { compact?: boolean }): JSX.Element {
  const input = useSessionStore((s) => s.input);
  const setInput = useSessionStore((s) => s.setInput);
  const quote = useSessionStore((s) => s.quote);
  const setQuote = useSessionStore((s) => s.setQuote);
  const attachments = useSessionStore((s) => s.attachments);
  const addAttachment = useSessionStore((s) => s.addAttachment);
  const removeAttachment = useSessionStore((s) => s.removeAttachment);
  const send = useSessionStore((s) => s.send);
  const stop = useSessionStore((s) => s.stop);
  const streamingId = useSessionStore((s) => s.streamingId);
  const sendToken = useSessionStore((s) => s.sendToken);
  const error = useSessionStore((s) => s.error);
  const errorNeedsConfig = useSessionStore((s) => s.errorNeedsConfig);
  const clearError = useSessionStore((s) => s.clearError);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /** 语音输入状态（D4）：三态 + 镜像 ref（供异步回调 / 事件监听读到最新值，避免闭包过期） */
  const [micPhase, setMicPhase] = useState<MicPhase>('idle');
  const micPhaseRef = useRef<MicPhase>('idle');
  /** 本次录音的音频资源与采样缓冲 */
  const nodesRef = useRef<RecorderNodes | null>(null);
  const chunksRef = useRef<Float32Array[]>([]);
  const totalLenRef = useRef(0);
  const sampleRateRef = useRef(48_000);
  /** 取消标记：置位后本次录音整段丢弃，不发任何请求 */
  const cancelledRef = useRef(false);
  /** 组件存活标记：卸载后异步回来的结果一律丢弃，避免对已卸载组件 setState */
  const aliveRef = useRef(true);
  /** 到达 MAX_RECORD_MS 自动收尾的定时器 */
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 正在申请权限 / 初始化采集：挡住重复点击造成的双路麦克风 */
  const startingRef = useRef(false);
  /** fix22：当前是否已向球窗广播 typing:true（幂等控制，避免呼吸灯每次按键都闪） */
  const typingRef = useRef(false);

  const streaming = streamingId !== null;

  // 自动发送（划词动作 / 聚焦输入框）
  useEffect(() => {
    if (sendToken > 0 && input.trim()) {
      void send();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendToken]);

  // v1.2 打字同步呼吸：把「用户正在打字」广播给球窗，球做极轻缩放（像在听着）；
  // 停止输入约 800ms 后发 false 收回，避免球一直呼吸。
  //
  // fix22：这里原来有个**真 bug**——`if (!input) return undefined;` 让「输入被清空」
  // 这条路径提前返回，于是：
  //  ① 清空输入时不会发 typing:false（只有 clearTimeout），球窗的 typing 状态卡在 true；
  //  ② 组件卸载（关掉实况窗）时 cleanup 只 clearTimeout，同样不发 false。
  // 结果：老师打了几个字又删掉、或直接关窗，悬浮球就**一直呼吸到重启软件**。
  //
  // fix22 二次修正：把 `typing:false` 放进 cleanup 会导致**每敲一个字都先发一次 false、
  // 再由新 effect 发一次 true**，悬浮球跟着呼吸灯一闪一闪（比原来的 bug 更让人烦躁）。
  // 现在用 typingRef 记录「当前是否已经处于 typing 态」，只在三种时机复位：
  //   ① 停止输入 800ms（静默超时）；
  //   ② 输入被清空（input 变成 ''）；
  //   ③ 组件卸载（关掉实况窗）。
  useEffect(() => {
    const send = (typing: boolean) => {
      if (typingRef.current === typing) return; // 幂等：不重复广播，避免呼吸灯闪烁
      typingRef.current = typing;
      window.aibar.window.command({ cmd: 'ball-typing', typing });
    };
    if (!input) {
      send(false); // ② 输入被清空 → 复位
      return undefined;
    }
    send(true);
    const t = setTimeout(() => send(false), 800); // ① 静默 800ms → 复位
    // 注意：cleanup **只清定时器，不发 false**（否则每次按键都会闪一次呼吸灯）
    return () => clearTimeout(t);
  }, [input]);

  /**
   * fix22：组件卸载时兜底复位（③）。
   *
   * 上面的 effect 在卸载时只 clearTimeout，不负责发 false；而如果从未输入过任何字符
   * （input 一直是 ''），effect 一开始就 return undefined，连 cleanup 都没注册。
   * 极端情况下（球窗此刻正好是 typing 态，比如实况窗被复用），关闭时球会一直呼吸。
   * 这里用空依赖 effect 做卸载兜底；typingRef 保证「本来就不是 typing 态」时是空操作。
   */
  useEffect(
    () => () => {
      if (!typingRef.current) return;
      typingRef.current = false;
      window.aibar.window.command({ cmd: 'ball-typing', typing: false });
    },
    [],
  );

  // 输入框自适应高度
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const minH = compact ? 26 : 48;
    const maxH = compact ? 72 : 120;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(Math.max(ta.scrollHeight, minH), maxH)}px`;
  }, [input, compact]);

  /** 释放采集资源（幂等）：断开节点 → 关闭 AudioContext → 停掉麦克风轨道 */
  const teardownRecorder = useCallback((): void => {
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    const nodes = nodesRef.current;
    nodesRef.current = null;
    if (!nodes) return;
    try {
      nodes.proc.onaudioprocess = null;
      nodes.proc.disconnect();
    } catch {
      /* 采集节点可能已被 GC，忽略 */
    }
    try {
      nodes.source.disconnect();
    } catch {
      /* 同上 */
    }
    try {
      nodes.mute.disconnect();
    } catch {
      /* 同上 */
    }
    try {
      void nodes.ctx.close();
    } catch {
      /* AudioContext 可能已关闭 */
    }
    try {
      nodes.stream.getTracks().forEach((track) => track.stop());
    } catch {
      /* 轨道可能已被系统回收 */
    }
  }, []);

  /** 结束录音 → 编码 → 走主进程转写 → 把文字追加进输入框 */
  const finishRecording = useCallback(async (): Promise<void> => {
    const chunks = chunksRef.current;
    const totalLen = totalLenRef.current;
    const sampleRate = sampleRateRef.current;
    const cancelled = cancelledRef.current;
    chunksRef.current = [];
    totalLenRef.current = 0;
    cancelledRef.current = false;
    // 先停采集再走网络：避免请求期间还继续累积音频
    teardownRecorder();
    if (cancelled) {
      // 录音中点了取消 / 按了 Esc：不发请求、不留 loading
      if (aliveRef.current) {
        setMicPhase('idle');
        micPhaseRef.current = 'idle';
      }
      return;
    }
    if (totalLen <= 0) {
      if (aliveRef.current) {
        setMicPhase('idle');
        micPhaseRef.current = 'idle';
        toast('info', '没有录到声音', '麦克风没有采集到音频，请确认设备正常后再说一次。');
      }
      return;
    }
    if (aliveRef.current) {
      setMicPhase('transcribing');
      micPhaseRef.current = 'transcribing';
    }
    try {
      const dataUrl = encodeWav(concatSamples(chunks, totalLen), sampleRate);
      const voice = window.aibar?.voice;
      if (!voice) throw new Error('语音输入不可用：当前版本未提供语音转写通道');
      // 走主进程 IPC（VOICE_TRANSCRIBE）：主进程用 settings.voiceRecognition 调云端转写
      const text = await voice.transcribe(dataUrl);
      if (!aliveRef.current) return;
      const clean = (text ?? '').trim();
      if (!clean) {
        toast('info', '没有识别到文字', '这一段没有识别出内容，请靠近麦克风再说一次。');
        return;
      }
      // 与旧行为一致：接在已有文字后面，不覆盖用户已经打好的内容
      const cur = useSessionStore.getState().input;
      setInput(cur ? `${cur}${clean}` : clean);
    } catch (err) {
      if (!aliveRef.current) return;
      const message = readableVoiceError(err);
      const kind = classifyVoiceError(message);
      if (kind === 'auth') {
        toast('error', '语音识别鉴权失败', '「设置 → 模型与 API → 语音识别」里的 API Key 无效或无权限，请检查后重试。');
      } else if (kind === 'unconfigured') {
        toast('warn', '语音识别未配置', '请先在「设置 → 模型与 API → 语音识别」填写接口地址，再使用语音输入。');
      } else if (kind === 'timeout') {
        toast('warn', '语音识别超时', '转写服务没有及时响应，请稍后重试。');
      } else {
        toast('error', '语音识别失败', message);
      }
    } finally {
      // 无论成功失败都回到可点态（D4：错误不能把按钮卡在录音中）
      if (aliveRef.current) {
        setMicPhase('idle');
        micPhaseRef.current = 'idle';
      }
    }
  }, [setInput, teardownRecorder]);

  /** 真正执行一次录音启动：校验配置 → 申请权限 → 挂上采集节点 */
  const beginRecording = useCallback(async (): Promise<void> => {
    /**
     * V1.0.0-alpha 审查查出的**阻塞缺陷**：这里原先是
     * `if (!voiceConfig || !(voiceConfig.baseUrl ?? '').trim())` —— 只认语音专区的 baseUrl。
     *
     * 但主进程的 `voiceConfig()` 明确支持「语音 baseUrl 留空时回落 settings.baseUrl」，
     * 设置页文案也是这么写的。于是**默认配置**（只填了主模型、没动过语音那块）下
     * 点麦克风必弹「语音识别未配置」—— 语音输入对绝大多数老师等于不可用。
     *
     * 现在与主进程同口径：两个 baseUrl **都空**才算未配置。
     */
    const settings = useSettingsStore.getState().settings;
    const voiceConfig = settings?.voiceRecognition;
    const voiceBase = (voiceConfig?.baseUrl ?? '').trim();
    const mainBase = (settings?.baseUrl ?? '').trim();
    if (!voiceBase && !mainBase) {
      // 配置缺失是「未配置」，不是「按钮不可用」：按钮恒在，点一下明确告知怎么配
      toast(
        'warn',
        '语音识别未配置',
        '请先在「设置 → 模型与 API」填写接口地址与 API Key；语音识别会复用这套配置（也可在「语音识别」里单独指定）。',
      );
      return;
    }
    const voice = window.aibar?.voice;
    if (!voice || typeof voice.transcribe !== 'function') {
      toast('error', '语音输入不可用', '当前版本未提供语音转写通道，请更新到最新安装包后重试。');
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      toast('error', '无法录音', '系统未提供麦克风采集接口，语音输入不可用。');
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      // 拒绝授权 / 无可用设备 / 被系统策略拦截，都走这里：必须有可见提示，绝不静默
      toast(
        'warn',
        '麦克风未授权',
        '未能获取麦克风权限。请到 Windows「设置 → 隐私和安全性 → 麦克风」允许 AiBAR 使用麦克风后重试。',
      );
      return;
    }

    // 授权对话框是异步的：回来时组件可能已卸载或用户已开始下一次录音
    if (!aliveRef.current || micPhaseRef.current !== 'idle') {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    try {
      const ctx = new AudioContext();
      const sampleRate = ctx.sampleRate;
      const source = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      chunksRef.current = [];
      totalLenRef.current = 0;
      sampleRateRef.current = sampleRate;
      cancelledRef.current = false;
      proc.onaudioprocess = (ev): void => {
        if (cancelledRef.current || !aliveRef.current) return;
        const channel = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(channel.length);
        copy.set(channel);
        chunksRef.current.push(copy);
        totalLenRef.current += copy.length;
      };
      source.connect(proc);
      proc.connect(mute);
      mute.connect(ctx.destination);
      nodesRef.current = { stream, ctx, source, proc, mute };
      setMicPhase('recording');
      micPhaseRef.current = 'recording';
      // 误按保护：最长录音 60s，到点自动收尾并照常转写
      autoStopRef.current = setTimeout(() => {
        autoStopRef.current = null;
        if (micPhaseRef.current === 'recording') void finishRecording();
      }, MAX_RECORD_MS);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      toast('error', '录音启动失败', '无法初始化音频采集，请检查系统音频设备后重试。');
    }
  }, [finishRecording]);

  /**
   * 开始录音的唯一入口：startingRef 挡住「权限对话框还没回就再点一下」造成的双路采集，
   * 也顺带保证 transcribing / recording 期间不会被重入。
   */
  const startRecording = useCallback(async (): Promise<void> => {
    if (startingRef.current || micPhaseRef.current !== 'idle') return;
    startingRef.current = true;
    try {
      await beginRecording();
    } finally {
      startingRef.current = false;
    }
  }, [beginRecording]);

  /** 取消录音：丢弃已采集音频，不发请求、不留 loading */
  const cancelRecording = useCallback((): void => {
    if (micPhaseRef.current !== 'recording') return;
    cancelledRef.current = true;
    chunksRef.current = [];
    totalLenRef.current = 0;
    teardownRecorder();
    setMicPhase('idle');
    micPhaseRef.current = 'idle';
    cancelledRef.current = false;
    toast('info', '已取消录音', '本次录音已丢弃，没有发送识别请求。');
  }, [teardownRecorder]);

  /** 麦克风按钮：按一下开始、再按一下结束（不是按住说话） */
  const toggleMic = useCallback((): void => {
    if (micPhaseRef.current === 'recording') {
      void finishRecording();
      return;
    }
    if (micPhaseRef.current === 'transcribing') return; // 识别中忽略重复点击，按钮此时为禁用态
    void startRecording();
  }, [finishRecording, startRecording]);

  // 卸载时释放麦克风，避免残留采集（录音中卸载 = 静默丢弃，不发请求）
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelledRef.current = true;
      chunksRef.current = [];
      totalLenRef.current = 0;
      teardownRecorder();
    };
  }, [teardownRecorder]);

  // 录音中按 Esc = 取消（与麦克风旁的「取消」按钮等价）
  useEffect(() => {
    if (micPhase !== 'recording') return undefined;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      cancelRecording();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [micPhase, cancelRecording]);

  /**
   * 选择附件。
   *
   * V1.0.0-alpha 审查查出的**阻塞缺陷**：原实现没有 try/catch，且调用处
   * `onChange={(e) => e.target.files && void onFiles(e.target.files, e.target)}` 也没人接返回的 promise。
   * 于是选一个 >50MB 的文件时，主进程抛「文件过大（>50MB）」→ 异常逃出去变成
   * unhandled rejection → **界面上什么都没发生**：没有 chip、没有提示、没有日志。
   * 老师只会觉得「拖进去没反应」，然后再拖一遍。
   *
   * 另外原实现没重置 `input.value`，同一个文件连选两次第二次不触发 onChange
   * （文件没变，浏览器认为没变化）—— 也是一类「点了没反应」。
   *
   * 现在：逐个文件独立 try/catch（一个失败不影响其它），失败弹可见 toast，
   * 并在 finally 里重置 input，让「再选一次同一个文件」能生效。
   */
  async function onFiles(files: FileList, input?: HTMLInputElement | null) {
    const failed: string[] = [];
    for (const f of Array.from(files)) {
      try {
        const buf = await f.arrayBuffer();
        const att = await window.aibar.attachments.saveFile(f.name, f.size, buf);
        addAttachment(att);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '无法添加这个文件';
        failed.push(`${f.name}：${msg}`);
      }
    }
    if (failed.length > 0) {
      toast(
        'error',
        failed.length === Array.from(files).length ? '文件没有添加成功' : '部分文件没有添加成功',
        failed.join('\n'),
      );
    }
    // 允许「再选同一个文件」时仍然触发 onChange
    if (input) input.value = '';
  }

  /**
   * 麦克风按钮（D4）：**无条件渲染**。
   * 故意不做任何能力探测——Electron 里 SpeechRecognition 恒不存在，
   * 以它为显隐条件正是「用户以为没这功能」的根因。可点性只由三态决定：
   * idle 可点（开始）、recording 可点（结束）、transcribing 暂时禁用（按钮仍在）。
   */
  function renderMic(): JSX.Element {
    const recording = micPhase === 'recording';
    const transcribing = micPhase === 'transcribing';
    const title = transcribing
      ? '正在识别…'
      : recording
        ? '再按一下结束录音（Esc 取消）'
        : '语音输入（按一下开始，再按一下结束）';
    return (
      <button
        type="button"
        className={`icon-btn ${recording ? 'mic-on' : ''}`}
        title={title}
        aria-pressed={recording}
        aria-busy={transcribing}
        disabled={transcribing}
        onClick={toggleMic}
      >
        <IconMic size={compact ? 15 : 16} />
      </button>
    );
  }

  /** 录音中的「取消」：丢弃本次录音，不发请求、不留 loading（Esc 等价） */
  function renderMicCancel(): JSX.Element | null {
    if (micPhase !== 'recording') return null;
    return (
      <button type="button" className="icon-btn" title="取消本次录音（Esc）" aria-label="取消本次录音" onClick={cancelRecording}>
        <IconClose size={compact ? 13 : 14} />
      </button>
    );
  }

  if (compact) {
    /*
     * V1.6.1 缺陷修复：引用过长会把删除按钮顶出可视区、并遮挡右侧动作按钮。
     * 根因是引用 chip 与输入行被塞在同一个 flex row 里，chip 无 min-width:0 撑到内容宽度。
     * 现在改为「引用独占一行 + 输入行动作区独占一行」，引用文字 2 行截断，× 恒在行尾可见。
     */
    return (
      <div className={quote ? 'composer composer-compact has-quote' : 'composer composer-compact'}>
        {quote && (
          <div className="composer-quote compact-quote">
            <span className="quote-text">{quote.text}</span>
            <button
              className="chip-x"
              type="button"
              title="移除引用"
              aria-label="移除引用"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setQuote(null)}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}
        <div className="compact-row">
          <textarea
            ref={taRef}
            className="composer-input"
            placeholder="问点什么…"
            value={input}
            rows={1}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <div className="composer-bar compact-bar">
            <button className="icon-btn" title="截图" onClick={() => window.aibar.window.command({ cmd: 'start-screenshot' })}>
              <IconScreenshot size={15} />
            </button>
            <button className="icon-btn" title="附件" onClick={() => fileRef.current?.click()}>
              <IconAttach size={15} />
            </button>
            {renderMic()}
            {renderMicCancel()}
            {streaming ? (
              <button className="send-btn stop" onClick={() => stop()} title="停止">
                <IconStop size={14} />
              </button>
            ) : (
              <button className="send-btn" onClick={() => void send()} title="发送" disabled={sendDisabled(input, attachments.length, !!quote)}>
                <IconSend size={14} />
              </button>
            )}
          </div>
        </div>
        <input ref={fileRef} type="file" multiple style={{ display: 'none' }} onChange={(e) => e.target.files && void onFiles(e.target.files, e.target)} />
      </div>
    );
  }

  return (
    <div className="composer">
      {error && (
        <div className="composer-error" role="alert">
          <span className="composer-error-text">{error}</span>
          {/* 配置阻塞（还没填模型密钥）时给一条直达路径：
              老师看完这句就能点过去填，不用在 11 个设置分组里自己找。 */}
          {errorNeedsConfig && (
            <button
              type="button"
              className="composer-error-action"
              onClick={() => {
                void window.aibar.window.command({ cmd: 'show-settings', group: 'model' });
              }}
            >
              去填写
            </button>
          )}
          <button type="button" className="composer-error-x" title="关闭" onClick={() => clearError()}>
            <IconClose size={12} />
          </button>
        </div>
      )}
      {quote && (
        <div className="composer-quote">
          <span className="quote-text">{quote.text.slice(0, 80)}</span>
          <button className="chip-x" onClick={() => setQuote(null)}>
            <IconClose size={12} />
          </button>
        </div>
      )}
      {attachments.length > 0 && (
        <div className="att-row">
          {attachments.map((a) => {
            const chip = attachmentChip(a);
            return (
              <span key={chip.id} className="att-chip">
                {chip.showThumb && <AttachmentThumb att={a} size={28} />}
                <span className="att-name">{chip.text}</span>
                <button className="chip-x" title="移除附件" onClick={() => removeAttachment(chip.id)}>
                  <IconClose size={12} />
                </button>
              </span>
            );
          })}
        </div>
      )}
      <div className="composer-input-row">
        <textarea
          ref={taRef}
          className="composer-input"
          placeholder="问点什么，或拖入文字、截图、文件…"
          value={input}
          rows={1}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // V1.2：输入框为空时按「/」唤出快捷指令面板；preventDefault 保证 / 不被写进输入框
            //（Alt+Space 常被系统/输入法占用，Alt+K 保留为全局唤起，/ 作为就近兜底入口）
            if (e.key === '/' && !e.nativeEvent.isComposing && !input.trim()) {
              e.preventDefault();
              void window.aibar.window.command({ cmd: 'toggle-command-palette' });
              return;
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
      </div>
      <div className="composer-bar">
        <div className="composer-left">
          <button className="icon-btn" title="截图" onClick={() => window.aibar.window.command({ cmd: 'start-screenshot' })}>
            <IconScreenshot size={16} />
          </button>
          <button className="icon-btn" title="附件" onClick={() => fileRef.current?.click()}>
            <IconAttach size={16} />
          </button>
          {renderMic()}
          {renderMicCancel()}
        </div>
        {streaming ? (
          <button className="send-btn stop" onClick={() => stop()} title="停止">
            <IconStop size={15} />
          </button>
        ) : (
          <button className="send-btn" onClick={() => void send()} title="发送" disabled={sendDisabled(input, attachments.length, !!quote)}>
            <IconSend size={15} />
          </button>
        )}
      </div>
      <input ref={fileRef} type="file" multiple style={{ display: 'none' }} onChange={(e) => e.target.files && void onFiles(e.target.files, e.target)} />
    </div>
  );
}
