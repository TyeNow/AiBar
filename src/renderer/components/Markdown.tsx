/**
 * Markdown.tsx（T05/F4）：轻量 Markdown 渲染。仅覆盖：加粗 / 行内代码 / 代码块（语言标注 + 复制）/ 无序列表 / 段落。
 * 不引第三方库（§8 刻意不引入）。安全：纯文本解析，无 html 注入。
 */
import { useState, type ReactNode } from 'react';
import { IconCopy, IconCheck } from './Icons';

export function Markdown({ text }: { text: string }): ReactNode {
  const blocks = parseBlocks(text);
  return (
    <div className="md">
      {blocks.map((b, i) => {
    if (b.type === 'code') {
      return <CodeBlock key={i} lang={b.lang} code={b.content ?? ''} />;
    }
    if (b.type === 'list') {
      return (
        <ul key={i} className="md-ul">
          {(b.items ?? []).map((it, j) => (
            <li key={j}>{renderInline(it)}</li>
          ))}
        </ul>
      );
    }
    return (
      <p key={i} className="md-p">
        {renderInline(b.content ?? '')}
      </p>
    );
      })}
    </div>
  );
}

function CodeBlock({ lang, code }: { lang?: string; code: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  return (
    <div className="md-code">
      <div className="md-code-head">
        <span>{lang || 'code'}</span>
        <button
          className="md-copy"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <IconCheck size={13} /> : <IconCopy size={13} />} {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="md-pre">{code}</pre>
    </div>
  );
}

interface Block {
  type: 'p' | 'code' | 'list';
  content?: string;
  lang?: string;
  items?: string[];
}

function parseBlocks(src: string): Block[] {
  const lines = src.split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim() || undefined;
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      out.push({ type: 'code', lang, content: buf.join('\n') });
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
      }
      out.push({ type: 'list', items });
      continue;
    }
    if (line.trim() === '') {
      i++;
      continue;
    }
    out.push({ type: 'p', content: line });
    i++;
  }
  return out;
}

/** 行内：加粗 **x** 与行内代码 `x` */
function renderInline(s: string): ReactNode {
  const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, k) => {
    if (p.startsWith('**') && p.endsWith('**')) {
      return <strong key={k}>{p.slice(2, -2)}</strong>;
    }
    if (p.startsWith('`') && p.endsWith('`')) {
      return <code key={k} className="md-inline-code">{p.slice(1, -1)}</code>;
    }
    return <span key={k}>{p}</span>;
  });
}
