/**
 * 关于分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 本组 props 只有 `{ s: Settings }`（About），不使用 9 个分组共用的那份共享 props 类型。
 *
 * 决策 #48：「统计」分组已下线，其导航项与分组键一并删除。
 * 决策 #56：原「本次安装已对话 N 次」这行用量小字也已删除——它是会话列表长度的直读，
 * 不提供老师用得上的信息，却让关于页多一次 IPC 和一个可能渲染失败的状态。
 * 注意 `formatDate` 仍是导出：GeneralGroup 的备份时间戳格式化在用（别顺手删）。
 *
 * V1.8.5：About 分组新增「导出诊断包」按钮——老师/客服遇到问题时，
 * 不用再来回问「什么系统、装了哪个版本、配置是什么、报什么错」，
 * 点一下把 zip 发回来即可定位。
 *
 * V1.8.5：About 分组新增「重新观看引导」——引导此前只能在命令面板里打开，
 * 老师点过「跳过引导」之后就再也没有入口；这里给它一个想得起来、找得到的位置。
 */
import { useState } from 'react';
import type { Settings, ToastKind } from '../../../shared/types';
import { useUiStore } from '../../stores/ui-store';
import { Brand } from '../Brand';

/** 弹一条统一 toast（主进程浮层窗渲染，任何窗口都能看见） */
function toast(kind: ToastKind, title: string, message: string): void {
  void window.aibar.app.toast({
    id: `diagnostics-export-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    kind,
    title,
    message,
  });
}

/** 把 IPC / DOM 抛出的异常收敛成一句可读中文 */
function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const raw = String(err ?? '');
  return raw || '未知错误';
}

export function About({ s }: { s: Settings }): JSX.Element {
  // 导出诊断包（V1.8.5）：busy 防止连点；status 是按钮下方的就地反馈
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState('');
  // 重新观看引导（V1.8.5）：中间有 show-live + 200ms 等待，期间禁用以防连点重复唤起窗口
  const [replaying, setReplaying] = useState(false);
  /**
   * 导出诊断包。
   *
   * 契约（见 shared/types.ts 的 AiBarApi.app.exportDiagnostics）：
   * - 返回落盘路径 → 成功，弹成功 toast（带路径，用户能直接找到这个文件）；
   * - 返回 null → 用户取消了保存对话框，**或**导出失败。
   *   失败原因由主进程通过统一 Toast 通道给出（红字），这里只做就地提示，
   *   避免再弹一条「已取消」和红色失败提示打架。
   */
  const runExport = async (): Promise<void> => {
    if (exporting) return;
    setExporting(true);
    setStatus('正在打包诊断包…');
    try {
      const savedPath = await window.aibar.app.exportDiagnostics();
      if (savedPath) {
        setStatus(`已导出：${savedPath}`);
        toast('success', '诊断包已导出', `已保存到：${savedPath}`);
      } else {
        setStatus('未生成诊断包（已取消保存，或导出失败——失败原因见错误提示）。');
      }
    } catch (err) {
      // 正常路径下主进程已把失败收敛成 null，走到这里说明 IPC 通道本身出了问题
      const message = errorText(err);
      setStatus(`导出失败：${message}`);
      toast('error', '导出诊断包失败', message);
    } finally {
      setExporting(false);
    }
  };

  /**
   * 重新观看引导（V1.8.5）。
   *
   * 为什么需要这一步：引导原本只能在命令面板（Alt+K）里打开，老师点过「跳过引导」之后
   * 就再也找不到入口了。关于页给它一个稳定的落脚点。
   *
   * 顺序不能反：引导浮层是挂在窗口上的全屏遮罩（OnboardingGate 在实况窗与设置窗都会挂载），
   * 窗口没显示出来时开引导，老师点完什么也看不见。所以先把实况窗叫出来，
   * 等 200ms（够主进程 show + 渲染首帧）再 openOnboarding。
   * 开关直接 getState() 取用：这里只需要「开一次」这个动作，不需要订阅它的变化。
   */
  const replayOnboarding = async (): Promise<void> => {
    if (replaying) return;
    setReplaying(true);
    try {
      await window.aibar.window.command({ cmd: 'show-live' });
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 200);
      });
      useUiStore.getState().openOnboarding();
    } finally {
      setReplaying(false);
    }
  };

  return (
    <div className="settings-scroll">
      <Brand variant="icon" className="about-brand" />
      <div className="about-name">{s.assistantName || 'AiBAR'}</div>
      <div className="about-ver">版本 {s.version}</div>
      {/* 决策 #56：原「本次安装已对话 N 次」用量小字已删除，不占这一行 */}
      <p className="settings-note">常驻桌面的 AI 悬浮助手：截图即问、拖到悬浮球上即问。</p>
      <div className="set-row">
        <span className="set-label">数据目录</span>
        <span className="about-dim">userData / aibar-files</span>
      </div>

      {/* V1.8.5 一键导出诊断包：遇到问题不用再来回问「什么系统/什么版本/什么报错」 */}
      <div className="about-export">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => void runExport()}
          disabled={exporting}
        >
          {exporting ? '正在导出…' : '导出诊断包'}
        </button>
        <p className="settings-note">
          诊断包里是版本号、电脑配置、去掉敏感信息的设置和错误日志，方便我们判断问题出在哪；
          <strong>不含任何 API Key</strong>，可以放心直接发给我们。
        </p>
        {status && <p className="settings-note about-export-status">{status}</p>}
      </div>

      {/* V1.8.5 重新观看引导：与「导出诊断包」同一视觉层级（同一个 btn-secondary + 同规格容器），
          但它讲的是「怎么用」，不是「怎么报障」，所以单独一段并在下方说明用途 */}
      <div className="about-export about-replay">
        <button
          type="button"
          className="btn-secondary"
          onClick={() => void replayOnboarding()}
          disabled={replaying}
        >
          {replaying ? '正在打开引导…' : '重新观看引导'}
        </button>
        <p className="settings-note">
          带你重走一遍新手引导：悬浮球怎么用、截图怎么问、常用快捷键是哪几个。
          <strong>不会改动任何设置</strong>，看完点「完成」或右上角关闭即可。
        </p>
      </div>
    </div>
  );
}

/* —— 共用日期格式化（GeneralGroup 的备份时间戳也在用，导出不可删）—— */

/** 本地时区 YYYY-MM-DD（避免 toISOString 的 UTC 偏移） */
export function formatDate(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
