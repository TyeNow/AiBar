/**
 * MessageList.tsx（T05/F4/M8）：消息流。用户气泡 + AI 消息（头像 + 引用卡 / 附件卡 + Markdown +
 * 操作行 复制/重新生成/引用追问/朗读 + 选区「就这段追问」+ 流式光标 + 错误条）。操作行 hover 显示；错误条中性灰 + 重试。
 * M6 新增：AI 消息朗读（TTS，window.speechSynthesis）+ 选中 AI 文本片段「就这段追问」（复用 setQuote 契约）。
 */
import { useEffect, useRef, useState } from 'react';
import type { Message, QuoteVia } from '../../shared/types';
import { useSessionStore } from '../stores/session-store';
import { useSettingsStore } from '../stores/settings-store';
import { useUiStore } from '../stores/ui-store';
import { Markdown } from './Markdown';
import { IconCopy, IconRegenerate, IconQuote, IconCheck, IconSpeaker, IconRecent, IconDownload, IconPin } from './Icons';
import { AttachmentThumb } from './AttachmentThumb';
import { downloadShareCard } from '../utils/share-card';
import './MessageList.css';

const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

/**
 * 引用来源的人话标签（V1.8.4：全局划词监听已下线，`via: 'selection'` 现在只剩两条真实来源）。
 * 以前统一显示「划词」，划词气泡删掉后这个标签既会被理解成已不存在的功能，
 * 还会把截图（ScreenshotOverlay 复用 via:'selection'）标成「划词」——按来源分别措辞。
 */
function quoteViaLabel(via: QuoteVia, sourceApp: string): string {
  if (via === 'drag') return '拖拽';
  if (via === 'session') return '会话引用';
  return sourceApp === 'screenshot' ? '截图' : '选中';
}

export function MessageList(): JSX.Element {
  const messages = useSessionStore((s) => s.messages);
  const streamingId = useSessionStore((s) => s.streamingId);
  const bottomRef = useRef<HTMLDivElement>(null);

  /**
   * 自动滚到底部 —— **只在本来就贴着底的时候**才滚。
   *
   * V1.0.0-alpha 审查查出：原实现依赖 `[messages]`，而流式期间每来一个 token
   * 都会换一次 messages 引用 → 每来一个字就 `smooth scrollIntoView`。
   * 老师想往上翻看上一段答案时会被**持续拽回底部**，根本读不了。
   *
   * 现在用「是否贴底」判断：贴底才自动跟，手动上翻后就不再打扰。
   */
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const NEAR_BOTTOM_PX = 48;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    // 首帧（还没有任何消息）也要滚一次，保证初始位置正确
    if (atBottom || el.scrollTop === 0) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  return (
    <div className="msg-list" ref={listRef}>
      {messages.map((m, i) => (
        <MessageItem key={m.id} m={m} streaming={streamingId === m.id} fresh={i === messages.length - 1} />
      ))}
      <div ref={bottomRef} />
    </div>
  );
}

function MessageItem({ m, streaming, fresh }: { m: Message; streaming: boolean; fresh: boolean }): JSX.Element {
  /** V1.3 完成墨滴：只在本条消息「流式刚结束」的那一瞬触发一次，不让历史消息重放 */
  const prevStreamingRef = useRef(streaming);
  const [justDone, setJustDone] = useState(false);
  useEffect(() => {
    const was = prevStreamingRef.current;
    prevStreamingRef.current = streaming;
    if (was && !streaming && m.content) {
      setJustDone(true);
      const t = setTimeout(() => setJustDone(false), 700);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [streaming, m.content]);
  const [copied, setCopied] = useState(false);
  /** V1.3 分享卡片的瞬时反馈 */
  const [shareMsg, setShareMsg] = useState('');
  const [sel, setSel] = useState<{ text: string; x: number; y: number } | null>(null);
  // TTS 共享状态：同一时刻仅一条 AI 消息显示「停止」（由 ui-store 的 speakingMessageId 驱动）
  const speaking = useUiStore((s) => s.speakingMessageId === m.id);
  const setSpeakingMessageId = useUiStore((s) => s.setSpeakingMessageId);
  const send = useSessionStore((s) => s.send);
  const retryLast = useSessionStore((s) => s.retryLast);
  const setInput = useSessionStore((s) => s.setInput);
  const setQuote = useSessionStore((s) => s.setQuote);
  const addReadLater = useSessionStore((s) => s.addReadLater);
  const ttsEnabled = useSettingsStore((s) => s.settings?.ttsEnabled ?? false);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const selBtnRef = useRef<HTMLButtonElement>(null);

  // 选区「就这段追问」浮层：点击浮层外任意处即收起
  useEffect(() => {
    if (!sel) return;
    const onDown = (e: MouseEvent) => {
      if (selBtnRef.current && selBtnRef.current.contains(e.target as Node)) return;
      setSel(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [sel]);

  // 组件卸载时停止朗读，避免残留语音；若本消息正在朗读，同步清除全局朗读标记
  useEffect(() => {
    return () => {
      if (speechSupported) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          /* noop */
        }
        const st = useUiStore.getState();
        if (st.speakingMessageId === m.id) st.setSpeakingMessageId(null);
      }
    };
  }, []);

  function onBubbleMouseUp() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      setSel(null);
      return;
    }
    const text = selection.toString().trim();
    if (
      !text ||
      !bubbleRef.current ||
      !selection.anchorNode ||
      !bubbleRef.current.contains(selection.anchorNode)
    ) {
      setSel(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    setSel({ text, x: rect.left + rect.width / 2, y: rect.top - 8 });
  }

  function askSelected(text: string) {
    // 复用共享契约：把选中片段注入 composer 引用卡（via: selection / sourceApp: selection）
    setQuote({ text, sourceApp: 'selection', via: 'selection' });
    setInput('');
    setSel(null);
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      /* noop */
    }
  }

  function toggleSpeak() {
    if (!speechSupported) return;
    const synth = window.speechSynthesis;
    if (speaking) {
      synth.cancel();
      setSpeakingMessageId(null);
      return;
    }
    // TTS 为唯一全局语音通道：先停掉其它可能正在朗读的消息（共享 speakingMessageId 驱动各消息按钮态）
    synth.cancel();
    const u = new SpeechSynthesisUtterance(m.content);
    u.lang = 'zh-CN';
    u.onend = () => {
      if (useUiStore.getState().speakingMessageId === m.id) setSpeakingMessageId(null);
    };
    u.onerror = () => {
      if (useUiStore.getState().speakingMessageId === m.id) setSpeakingMessageId(null);
    };
    setSpeakingMessageId(m.id);
    synth.speak(u);
  }

  if (m.role === 'user') {
    return (
      <div className="msg-row user">
        {m.quote && (
          <div className="quote-card">
            <div className="quote-text">{m.quote.text.slice(0, 120)}</div>
            <div className="quote-meta">来自{quoteViaLabel(m.quote.via, m.quote.sourceApp || '')} · {m.quote.sourceApp || '未知应用'}</div>
          </div>
        )}
        {m.attachments && m.attachments.length > 0 && (
          <div className="att-thumbs">
            {m.attachments
              .filter((a) => a.kind === 'screenshot' || a.kind === 'image')
              .map((a) => (
                <AttachmentThumb key={a.id} att={a} size={72} />
              ))}
          </div>
        )}
        <div className="bubble user-bubble">{m.content}</div>
      </div>
    );
  }

  return (
    <div className="msg-row ai">
      <div className="ai-avatar">ai</div>
      <div className="ai-body">
        {m.quote && (
          <div className="quote-card">
            <div className="quote-text">{m.quote.text.slice(0, 120)}</div>
            <div className="quote-meta">引用</div>
          </div>
        )}
        {m.attachments && m.attachments.length > 0 && (
          <div className="att-thumbs">
            {m.attachments
              .filter((a) => a.kind === 'screenshot' || a.kind === 'image')
              .map((a) => (
                <AttachmentThumb key={a.id} att={a} size={72} />
              ))}
          </div>
        )}
        {m.error ? (
          <div className="msg-error aibar-grey-ripple">
            {m.error} · <button className="link" onClick={() => void retryLast()}>重试</button>
          </div>
        ) : (
          <div
            className={`bubble ai-bubble ${fresh && m.content ? 'aibar-just-landed' : ''}`}
            ref={bubbleRef}
            onMouseUp={onBubbleMouseUp}
          >
            {m.content ? <Markdown text={m.content} /> : streaming ? <span className="aibar-comet-cursor" aria-hidden /> : null}
            {streaming && m.content && <span className="aibar-comet-cursor" aria-hidden />}
            {/* V1.3 完成墨滴：回答到最后一个字，一滴琥珀墨从字里滴落、晕开 0.6s 后消散 */}
            {justDone && <span className="aibar-ink-drip" aria-hidden />}
          </div>
        )}
        {!streaming && !m.error && m.content && (
          <div className="op-row">
            <button className="op-btn" onClick={() => { void navigator.clipboard.writeText(m.content); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
              {copied ? <IconCheck size={13} /> : <IconCopy size={13} />} {copied ? '已复制' : '复制'}
            </button>
            <button className="op-btn" onClick={() => void retryLast()}>
              <IconRegenerate size={13} /> 重新生成
            </button>
            <button className="op-btn" onClick={() => { setQuote(m.quote ?? { text: m.content, sourceApp: '会话', via: 'session' }); setInput(''); }}>
              <IconQuote size={13} /> 引用追问
            </button>
            {/* V1.3 稍后处理堆：上课来不及看，先存着下课一起消化 */}
            <button
              className="op-btn"
              title="存进稍后处理堆，下课一起看"
              onClick={() =>
                addReadLater({
                  id: `rl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                  kind: 'text',
                  title: (m.content.replace(/\s+/g, ' ').trim().slice(0, 24) || '回答') + '…',
                  text: m.content,
                  intent: 'explain',
                  sourceApp: '稍后读',
                  createdAt: Date.now(),
                })
              }
            >
              <IconRecent size={13} /> 稍后读
            </button>
            {/* V1.3 分享卡片：一键生成精美长图，发群 / 发朋友圈 */}
            <button
              className="op-btn"
              title="生成分享长图"
              onClick={() => {
                setShareMsg('生成中…');
                void downloadShareCard({
                  question: m.quote?.text,
                  answer: m.content,
                })
                  .then(() => setShareMsg('已保存图片'))
                  .catch(() => setShareMsg('生成失败'))
                  .finally(() => setTimeout(() => setShareMsg(''), 1800));
              }}
            >
              <IconDownload size={13} /> 分享
            </button>
            {shareMsg && <span className="op-share-msg">{shareMsg}</span>}
            {/* V1.3 桌面便签：钉成常驻小窗，讲评时贴在旁边照着讲 */}
            <button
              className="op-btn"
              title="钉到桌面当常驻便签，讲评时照着讲"
              onClick={() => window.aibar.window.command({ cmd: 'show-sticky', text: m.content })}
            >
              <IconPin size={13} /> 钉到桌面
            </button>
            {speechSupported && ttsEnabled && (
              <button className="op-btn" onClick={toggleSpeak} title={speaking ? '停止朗读' : '朗读'}>
                <IconSpeaker size={13} /> {speaking ? '停止' : '朗读'}
              </button>
            )}
          </div>
        )}
      </div>
      {sel && (
        <button
          ref={selBtnRef}
          className="sel-ask"
          style={{ left: sel.x, top: sel.y }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => askSelected(sel.text)}
        >
          就这段追问
        </button>
      )}
    </div>
  );
}
