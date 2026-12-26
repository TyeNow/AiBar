/**
 * Onboarding.tsx（新增 UI 面）：首次启动的引导浮层。
 * 最后一步的快捷键卡片直接读取 settings.shortcuts 的真实值（不再硬编码 Alt+K 等），
 * 与设置页保持一致。「完成」写入 settings.onboarded=true；命令面板「查看引导」经 ui-store 重开。
 *
 * V1.8.6（文案与引导改进）：
 * - 在原第 1 步（欢迎 / 三个能力）之后插入「先填一步就能用了」——
 *   填模型密钥是整个 App 唯一的必经门槛，不填就什么都问不了；引导里必须先讲这件事，
 *   否则老师读完引导直接提问只会撞上报错。
 * - 该步带「现在去填写」：走已实现的深链 { cmd: 'show-settings', group: 'model' } 直接落到
 *   「模型与 API」分组，然后关掉引导（避免浮层盖在设置窗上）。
 * - 已填过 API Key 的老用户不看这一步（steps 里过滤），不啰嗦。
 * - 底部圆点本来就按 steps.map 渲染，步骤数变化自动跟着变，无需额外改动。
 */
import { useState, type ReactNode } from 'react';
import { useSettingsStore } from '../stores/settings-store';
import { useUiStore } from '../stores/ui-store';
import { Brand } from './Brand';
import { IconClose } from './Icons';
import './Onboarding.css';

interface Step {
  title: string;
  body: ReactNode;
}

const DEFAULT_SHORTCUTS = { live: 'Alt+Space', screenshot: 'Alt+S', quickAsk: 'Alt+Q', command: 'Alt+K' };

export function Onboarding(): JSX.Element {
  const settings = useSettingsStore((s) => s.settings);
  const [step, setStep] = useState(0);
  const shortcuts = settings?.shortcuts ?? DEFAULT_SHORTCUTS;
  const assistantName = settings?.assistantName || 'AiBAR';
  // 仅「被主动重开（onboardingOpen）」时显示关闭按钮；首次启动必须点「开始使用」才算完成
  const showClose = settings?.onboarded === true;

  /**
   * 智能跳过判断：settings.apiKey 已经有值（去掉首尾空格后非空）就说明模型已配好，
   * 「先填密钥」这一步不再出现。
   *
   * 为什么用 trimmed：设置里清空 Key 时可能残留空格，只判空串会把「其实已经清空」误判成已配置；
   * 反过来「只填了空格」也不该被当成已配置——两种方向都按 trimmed 判。
   */
  const hasApiKey = (settings?.apiKey ?? '').trim().length > 0;

  /**
   * 「现在去填写」：深链到设置窗的「模型与 API」分组，再关掉引导。
   *
   * 顺序不能反：先发命令（主进程 show + 切分组），后关引导——
   * 反过来会出现「引导已关、设置窗还在路上」的一小段空档，老师会以为按钮没反应。
   * 命令是 invoke 且不等结果：关引导不必等设置窗真正渲染完。
   */
  function goFillKey(): void {
    void window.aibar.window.command({ cmd: 'show-settings', group: 'model' });
    useUiStore.getState().closeOnboarding();
  }

  /** 第 1 步：欢迎 + 三个能力（原有步骤，措辞未改） */
  const welcomeStep: Step = {
    title: `欢迎使用 ${assistantName}`,
    body: (
      <div className="ob-body">
        <p>{assistantName} 是常驻桌面的 AI 悬浮助手，帮你随手提问：</p>
        <ul>
          <li><b>悬浮球</b>（屏幕上那个小球）：常驻桌面，单击进入实况窗，悬停展开快捷操作。</li>
          {/* V1.8.4：划词气泡已下线，"选中文字弹气泡"不再成立，换成仍然做得到的拖放即问 */}
          <li><b>拖放即问</b>：把文件或文字拖到悬浮球上，松开即可带着内容提问。</li>
          <li><b>截图问答</b>：随时截图，把画面内容丢给 AI 解读。</li>
        </ul>
      </div>
    ),
  };

  /**
   * 第 2 步（新增）：先填模型密钥。
   * 只讲老师需要动手做的三件事：备好地址 + 密钥、填进去、点测试看到「连接正常」。
   * 不解释「端点 / provider / 回落」这些词——那是设置页文档的事。
   */
  const apiKeyStep: Step = {
    title: '先填一步就能用了',
    body: (
      <div className="ob-body">
        <p>回答问题的能力来自你选的模型服务，所以要先填一次下面两样东西：</p>
        <ul>
          <li><b>接口地址</b>：用的是哪家模型服务（常见服务商可以从下拉里直接选）。</li>
          <li><b>API Key</b>：服务商给你的那串密钥，相当于登录用的密码。</li>
        </ul>
        <p>填完点一次<b>「测试连接」</b>，看到<b>「连接正常」</b>就可以关掉设置、回来提问了。</p>
        <p className="ob-key-hint">这一步只需要做一次，之后一直有效。没填之前提问会直接报错。</p>
        <button type="button" className="ob-btn ob-btn-primary ob-goto" onClick={goFillKey}>
          现在去填写
        </button>
      </div>
    ),
  };

  /** 第 3 步：如何使用悬浮球（原有步骤，术语统一为「悬浮球」） */
  const usageStep: Step = {
    title: '如何使用悬浮球',
    body: (
      <div className="ob-body">
        <ul>
          <li><b>拖动</b>悬浮球可自由移动；靠近屏幕边缘自动收为细线。</li>
          <li><b>单击</b>悬浮球进入实况窗，与 AI 连续对话。</li>
          <li><b>悬停</b>悬浮球展开技能坞：截图 / 快问 / 最近 / 设置。</li>
          {/* V1.8.4：同上——改为仍可用的 Alt+Q 快问与拖放 */}
          <li>在任意界面按 <b>Alt + Q</b> 快问，或把内容拖到悬浮球上，即可带着上下文追问。</li>
        </ul>
      </div>
    ),
  };

  /** 第 4 步：快捷键一览（原有步骤，措辞未改） */
  const shortcutsStep: Step = {
    title: '快捷键一览',
    body: (
      <div className="ob-body">
        <p>以下是开箱即用的全局快捷键（可在设置中自定义）：</p>
        <div className="ob-shortcuts">
          {[
            { label: '打开实况窗', val: shortcuts.live },
            { label: '截图提问', val: shortcuts.screenshot },
            { label: '快问快答', val: shortcuts.quickAsk },
            { label: '命令面板', val: shortcuts.command },
          ].map((s) => (
            <div className="ob-shortcut-row" key={s.label}>
              <span className="ob-shortcut-label">{s.label}</span>
              <span className="kbd">{s.val}</span>
            </div>
          ))}
        </div>
      </div>
    ),
  };

  /** 步骤表：已配好 Key 的用户跳过「先填密钥」一步 */
  const steps: Step[] = hasApiKey
    ? [welcomeStep, usageStep, shortcutsStep]
    : [welcomeStep, apiKeyStep, usageStep, shortcutsStep];

  /**
   * 下标收敛：settings 是异步加载的，加载完成回填 API Key 后 steps 会从 4 项缩到 3 项，
   * 若此时 step 恰好停在最后一项就会取到 undefined（白屏 / 抛错）。
   * 统一用 safeStep 渲染与判断，越界自动落到最后一项。
   */
  const safeStep = Math.min(Math.max(step, 0), steps.length - 1);
  const isLast = safeStep === steps.length - 1;

  function complete(): void {
    // fix22：课堂只读拦截会抛错，这里吞掉（引导流程不该因只读模式崩掉）
    void useSettingsStore.getState().set({ onboarded: true }).catch(() => undefined);
    useUiStore.getState().closeOnboarding();
  }
  function close(): void {
    useUiStore.getState().closeOnboarding();
  }

  return (
    <div className="ob-overlay">
      <div className="ob-card" role="dialog" aria-modal="true" aria-label="新手引导">
        <div className="ob-head">
          <Brand variant="icon" className="ob-brand" />
          <span className="ob-title">{steps[safeStep].title}</span>
          {showClose && (
            <button className="ob-close" onClick={close} aria-label="关闭引导" title="关闭">
              <IconClose size={16} />
            </button>
          )}
        </div>
        <div className="ob-content">{steps[safeStep].body}</div>
        <div className="ob-footer">
          <div className="ob-dots">
            {steps.map((_, i) => (
              <span key={i} className={`ob-dot ${i === safeStep ? 'ob-dot-on' : ''}`} />
            ))}
          </div>
          <div className="ob-actions">
            {safeStep > 0 && (
              <button className="ob-btn ob-btn-ghost" onClick={() => setStep(safeStep - 1)}>
                上一步
              </button>
            )}
            {isLast ? (
              <button className="ob-btn ob-btn-primary" onClick={complete}>
                开始使用
              </button>
            ) : (
              <button className="ob-btn ob-btn-primary" onClick={() => setStep(safeStep + 1)}>
                下一步
              </button>
            )}
          </div>
        </div>
        {!isLast && (
          <button className="ob-skip" onClick={complete}>
            跳过引导
          </button>
        )}
      </div>
    </div>
  );
}
