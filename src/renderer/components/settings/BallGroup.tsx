/**
 * 悬浮球分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 原函数名 Ball 与 components/Ball.tsx 的悬浮球组件同名，搬出时改名 BallGroup 避免冲突。
 *
 * N06（本轮）：新增「隐藏悬浮球」的两条**独立**规则——
 * ① 上课时段自动收起；② 指定程序运行时收起（老师上课要放视频/演示软件，球挡着）。
 * 两条各自独立开关：只开其中一条时另一条不生效，页面上也分别说明，不合并成"智能隐藏"。
 *
 * 「立即测试」在 Valpha-fix3 改成**真实探针**：
 * `HideRuleService.probeNow()` 早就写好了，但上一轮没有任何 IPC / preload / UI 调用它，
 * 于是这个按钮只能做输入格式的表面校验，还得明说读不到当前窗口——
 * 正是老师反复抱怨的「控件看得见、点了没反应」。现在走
 * `window.aibar.hideRules.probe()` → `IPC.HIDE_RULES_PROBE` → 主进程现读窗口快照，
 * 报出这一刻「会不会收起球、命中哪条规则、读到几个窗口」。
 *
 * 两条不妥协：探针没出帧时**如实说判不准**，绝不当成「未命中」；
 * 测试只读不改球状态，点一下不会把球变没。
 */
import { useState } from 'react';
import type { BallMaterial, BallStyle } from '../../../shared/types';
import { sanitizeHidePrograms } from '../../../shared/settings-migrate';
import { Segmented, SliderField, Toggle } from './controls';
import type { GroupProps } from './types';

/** 悬浮球自定义：造型 / 大小 / 不透明度 / 呼吸动画 */
export function BallGroup({ s, set }: GroupProps): JSX.Element {
  const ballOpts: Array<{ value: BallStyle; label: string }> = [
    { value: 'halo', label: '曜石光环' },
    { value: 'porcelain', label: '瓷白' },
    { value: 'squircle', label: '圆角方' },
  ];

  /** 已有的隐藏规则列表（字段缺失 = 空列表，老配置不报错） */
  const programs = s.hideRules?.programs ?? [];
  const duringClass = s.hideRules?.duringClass === true;

  /** 输入框草稿（回车或点「添加」才清洗入库） */
  const [input, setInput] = useState('');
  /** 输入/测试的即时反馈（人话，直接显示在列表下方） */
  const [hint, setHint] = useState('');
  /** 「立即测试」的真实探针结果（人话，直接上屏） */
  const [testMsg, setTestMsg] = useState('');
  /** 探针请求在途时禁用按钮，避免连点刷出一串互相矛盾的结果 */
  const [probing, setProbing] = useState(false);

  /** 只改 programs，保留 duringClass */
  const writePrograms = (next: string[]): void => {
    const { value } = sanitizeHidePrograms(next);
    void set((prev) => ({
      hideRules: {
        duringClass: prev.hideRules?.duringClass === true,
        programs: value,
      },
    }));
  };

  const addProgram = (): void => {
    const raw = input.trim();
    if (!raw) {
      setHint('先输入一个程序名或窗口标题关键字，例如 notepad.exe。');
      return;
    }
    const { value, warnings } = sanitizeHidePrograms([...programs, raw]);
    if (warnings.length > 0) {
      // 超长等硬性问题：原样告诉老师哪一条不行，不静默丢弃
      setHint(warnings.join('；'));
      return;
    }
    if (value.length === programs.length) {
      setHint(`「${raw}」已经在列表里了（匹配不区分大小写）。`);
      return;
    }
    writePrograms(value);
    setInput('');
    setHint('');
    setTestMsg('');
  };

  const removeProgram = (target: string): void => {
    writePrograms(programs.filter((p) => p !== target));
    setTestMsg('');
  };

  /** 窗口标题可能很长，浮窗里截断，不让一条规则把整块设置页撑变形 */
  const clip = (t: string, max = 120): string => (t.length > max ? `${t.slice(0, max)}…` : t);

  /**
   * 「立即测试」：先本地校验写法，再调主进程的真实隐藏规则探针。
   *
   * 不造假的三处：
   * - 探针没出帧 → 明确说「判不准，等 2 秒再点」，不写成「未命中」；
   * - 只开了上课规则时，窗口不可用也不影响结论，会说明「结论只依据上课规则」；
   * - 调用失败 → 报出失败原因和「确认是最新版」，不假装成功。
   */
  const runTest = async (): Promise<void> => {
    const { value, warnings } = sanitizeHidePrograms(programs);
    if (warnings.length > 0) {
      setTestMsg(`规则写法有问题：${warnings.join('；')}`);
      return;
    }
    if (!duringClass && value.length === 0) {
      setTestMsg('还没有可测试的规则：先添加程序名，或打开上面的「上课时自动隐藏球」。');
      return;
    }

    setProbing(true);
    setTestMsg('正在读取当前窗口…');
    try {
      const r = await window.aibar.hideRules.probe();
      if (r.hide) {
        const back =
          r.rule === 'during-class'
            ? '下课或关掉这条规则后球会回来。'
            : '关掉命中的程序（或删掉这条规则）约 5 秒后球会回来。';
        setTestMsg(`现在会收起球：${clip(r.detail)}。${back}`);
      } else if (!r.windowsAvailable && r.programCount > 0) {
        setTestMsg(
          `这次判不准：窗口检测还没出第一帧（${clip(r.detail)}）。探针刚启动，等 2 秒再点一次——这不算「未命中」。`,
        );
      } else {
        const scope = r.windowsAvailable
          ? `当前读到 ${r.windowCount} 个窗口`
          : '窗口检测这次没出帧，本次结论只依据上课规则';
        setTestMsg(
          `现在不会收起球：${clip(r.detail)}。${scope}；${r.programCount} 条程序规则；` +
            `${r.inClass ? '判定在上课' : '判定不在上课'}。`,
        );
      }
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      setTestMsg(`这次没测成：${clip(why)}。请确认 AiBAR 已是最新版后重试。`);
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="settings-scroll">
      <div className="set-field">
        <span className="set-label">球造型</span>
        <Segmented value={s.ballStyle} options={ballOpts} onChange={(v) => void set({ ballStyle: v })} />
      </div>
      {/* V1.3 球体材质：黑曜石（透光）/ 白瓷（哑光）/ 磨砂玻璃（半透） */}
      <div className="set-field">
        <span className="set-label">球体材质</span>
        <Segmented
          value={s.ballMaterial ?? 'obsidian'}
          options={[
            { value: 'obsidian' as BallMaterial, label: '黑曜石' },
            { value: 'porcelain' as BallMaterial, label: '白瓷' },
            { value: 'frosted' as BallMaterial, label: '磨砂玻璃' },
          ]}
          onChange={(v) => void set({ ballMaterial: v })}
        />
      </div>
      <SliderField label="球大小" value={s.ballSize} min={48} max={160} step={1} onChange={(v) => void set({ ballSize: v })} />
      <SliderField label="不透明度" value={s.ballOpacity} min={0.3} max={1} step={0.05} onChange={(v) => void set({ ballOpacity: v })} />
      <Toggle label="呼吸动画" desc="驻留时球体轻微缩放呼吸" checked={s.ballBreathe} onChange={(v) => void set({ ballBreathe: v })} />

      {/* fix20 / F + E：排查开关与选通遥测，默认都关，不打扰课堂 */}
      <div className="set-divider" />
      <div className="classisland-section">排查与反馈</div>
      <Toggle
        label="显示点球判据"
        desc="开启后球窗右上角出现一条小诊断带：放映 / 上课 / 探测三个灯，以及这次点球会去实况窗还是生成题解。判据来自点球那一刻同一套判定，平时建议关着。"
        checked={s.ballDiagStrip === true}
        onChange={(v) => void set({ ballDiagStrip: v })}
      />
      <Toggle
        label="允许上报诊断摘要"
        desc="只发送结构化计数指标（生成耗时、失败次数等），用来看真机故障分布。任何 API Key、密码、题目原文都不会上传；默认关闭。"
        checked={s.telemetryOptIn === true}
        onChange={(v) => void set({ telemetryOptIn: v })}
      />

      <div className="set-divider" />

      {/* ——— N06：隐藏球的两种条件（各自独立，页面上分开写清） ——— */}
      <div className="classisland-section">什么时候把球收起来</div>

      <Toggle
        label="上课时自动隐藏球"
        desc="课表判定在上课中时，球整颗收起（不只是安静）；下课自动回来。没录课表时这条不生效。"
        checked={duringClass}
        settingId="hideRules.duringClass"
        onChange={(v) =>
          void set((prev) => ({
            hideRules: {
              programs: prev.hideRules?.programs ?? [],
              duringClass: v,
            },
          }))
        }
      />

      <div className="hide-rules" data-setting-id="hideRules.programs">
        <div className="hide-rules-head">
          <span className="set-label">运行时隐藏球的程序</span>
          <span className="hide-count" aria-live="polite">
            {programs.length} 条
          </span>
        </div>

        <div className="hide-input-row">
          <input
            className="text-input hide-input"
            value={input}
            spellCheck={false}
            placeholder="如 notepad.exe 或「游戏」"
            aria-label="要隐藏球的程序名或窗口标题关键字"
            onChange={(e) => {
              setInput(e.target.value);
              if (hint) setHint('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addProgram();
              }
            }}
          />
          <button type="button" className="set-btn hide-add" onClick={addProgram}>
            添加
          </button>
        </div>

        {programs.length === 0 ? (
          <p className="hide-empty">还没有添加程序。添加后，这些程序运行时球会自动收起。</p>
        ) : (
          <ul className="hide-list">
            {programs.map((p) => (
              <li className="hide-item" key={p}>
                <span className="hide-item-text" title={p}>
                  {p}
                </span>
                <button
                  type="button"
                  className="hide-remove"
                  aria-label={`删除规则 ${p}`}
                  title="删除这条规则"
                  onClick={() => removeProgram(p)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        <p className="hide-note">按程序名（exe）或窗口标题包含匹配，大小写不敏感。</p>

        {hint ? <p className="hide-hint">{hint}</p> : null}

        <div className="hide-test-row">
          <button type="button" className="set-btn" onClick={() => void runTest()} disabled={probing}>
            {probing ? '测试中…' : '立即测试'}
          </button>
          <span className="hide-test-note">读取当前窗口，报出这一刻是否命中</span>
        </div>
        {testMsg ? (
          <p className="hide-test-msg" aria-live="polite">
            {testMsg}
          </p>
        ) : null}
      </div>
    </div>
  );
}
