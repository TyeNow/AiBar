/**
 * ActiveModeDiagPanel.tsx（N10）——主动模式八行门控自检面板（纯展示组件）。
 *
 * ## 它在解决什么
 *
 * 用户说「主动模式仍没用」。客服需要的不是「未触发」，而是「第 4 行红了：你勾的是白板，
 * 现在检测到的是 PPT」。所以面板只做一件事：把八行 `DiagRow` 摆出来，
 * 绿灯给值、红灯给人话（怎么办）。
 *
 * ## 纪律
 *
 * - **不调 `window.aibar`**：数据全从 props 进来，`onCopy` 也由宿主注入。
 *   这样它既能塞进设置窗，也能塞进独立的诊断窗，还能在单测里直接渲染。
 * - 文案 / 绿红判定全在 `shared/active-mode-diag.ts`（纯函数），本文件不做任何判断 ——
 *   避免「面板说绿、判定说不绿」的两套口径。
 * - 颜色一律用 tokens.css 的令牌（`--ok` / `--danger` / `--surface-2` / `--text-*` / `--fs-*`），
 *   深浅主题与四套外观轴自动跟随，不新造色板。
 */
import type { DiagRow } from '../../shared/active-mode-diag';
import { formatDiagText, summarizeDiag } from '../../shared/active-mode-diag';
import './ActiveModeDiagPanel.css';

export interface ActiveModeDiagPanelProps {
  /** 八行门控（顺序由 buildDiag 固定，本组件不再排序） */
  rows: DiagRow[];
  /** 点「复制诊断文本」时由宿主执行（写剪贴板 / 弹 toast 都由宿主决定） */
  onCopy?: () => void;
}

/**
 * 八行门控面板。
 *
 * @param props 见 `ActiveModeDiagPanelProps`
 */
export function ActiveModeDiagPanel({ rows, onCopy }: ActiveModeDiagPanelProps) {
  const summary = summarizeDiag(rows);

  return (
    <section className="amdiag" aria-label="主动模式自检">
      <header className="amdiag-head">
        <span className="amdiag-title">主动模式自检</span>
        <span className={summary.ok === summary.total ? 'amdiag-sum is-ok' : 'amdiag-sum is-bad'}>
          {summary.text}
        </span>
      </header>

      <ol className="amdiag-list">
        {rows.map((row) => (
          <li key={row.key} className={row.ok ? 'amdiag-row is-ok' : 'amdiag-row is-bad'}>
            <span
              className={row.ok ? 'amdiag-dot is-ok' : 'amdiag-dot is-bad'}
              aria-hidden="true"
            />
            <span className="amdiag-label">{row.label}</span>
            <span className="amdiag-value" title={row.value}>
              {row.value}
            </span>
            {/* 红灯才展示人话：绿灯时 hint 只是解释，摆出来会让八行变成十六行 */}
            {!row.ok && <span className="amdiag-hint">{row.hint}</span>}
          </li>
        ))}
      </ol>

      <footer className="amdiag-foot">
        <button
          type="button"
          className="amdiag-copy"
          onClick={onCopy}
          disabled={!onCopy}
          title={onCopy ? '把这份自检结果复制成纯文本，方便发给客服' : '当前窗口不支持复制'}
        >
          复制诊断文本
        </button>
        <span className="amdiag-tip">复制后可直接发给客服：不含 API Key 与任何截图</span>
      </footer>
    </section>
  );
}

/**
 * 便于宿主一次拿到「复制出去的文本」：
 * 宿主通常写成 `onCopy={() => void navigator.clipboard.writeText(diagTextOf(rows))}`。
 *
 * 放在这里而不是组件内部，是因为剪贴板是宿主的能力（组件不碰 window）。
 */
export function diagTextOf(rows: DiagRow[]): string {
  return formatDiagText(rows);
}

export default ActiveModeDiagPanel;
