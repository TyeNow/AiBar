/**
 * MinibarWindow.tsx（T05/S2，360×44 → 向上展开至 320）：快问快答胶囊。
 * 单行输入 + 截图/附件 + 发送 + 展开到实况窗；发送后消息≥2 时窗体向上生长容纳对话。
 */
import { useEffect, type CSSProperties } from 'react';
import { useSessionStore } from '../stores/session-store';
import { Composer } from './Composer';
import { MessageList } from './MessageList';
import { IconExpand, IconClose } from './Icons';

const MINI_H = 44;
const EXPANDED_H = 320;
/**
 * V1.6.1：带引用卡时的窗体高度（两行结构：引用行 ≤2 行 + 输入行）。
 * 之前写死 96，两行引用会被裁掉；这里按「引用 2 行(≈45) + 间距 4 + 输入行 36 + 上下留白 10」留足余量。
 */
const QUOTE_H = 104;

/** 隐藏迷你条（快问快答） */
function hideMinibar(): void {
  window.aibar.window.command({ cmd: 'hide-minibar' });
}

export function MinibarWindow(): JSX.Element {
  const messages = useSessionStore((s) => s.messages);
  const quote = useSessionStore((s) => s.quote);
  const expanded = messages.length >= 2;
  // 贴边拖文字调出的快问快答带引用卡：未展开对话时也要把窗体抬高容纳引用卡（否则被 44px 裁切）
  const height = expanded ? EXPANDED_H : quote ? QUOTE_H : MINI_H;

  // ESC 关闭：迷你条获得焦点时（compact Composer 的 textarea 自动聚焦），window 级监听即可捕获
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        hideMinibar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 发送后向上展开（底边不动）：消息≥2 时放大窗体容纳对话；带引用卡时抬高到 96 容纳卡片；否则收为单行胶囊
  useEffect(() => {
    window.aibar.window.command({ cmd: 'resize-minibar', height });
  }, [height]);

  return (
    <div className="mini-root">
      {expanded && (
        <div className="mini-msgs">
          <MessageList />
        </div>
      )}
      <div className="mini-bottom">
        <div className="mini-composer">
          <Composer compact />
        </div>
        <button
          className="mini-close"
          title="关闭快问快答"
          style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
          onClick={hideMinibar}
        >
          <IconClose size={15} />
        </button>
        <button
          className="mini-expand"
          title="展开实况窗"
          style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
          onClick={() => window.aibar.window.command({ cmd: 'expand-minibar' })}
        >
          <IconExpand size={15} />
        </button>
      </div>
    </div>
  );
}
