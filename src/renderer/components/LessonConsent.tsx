/**
 * LessonConsent.tsx（本节课许可协议弹窗）
 *
 * 为什么要有这个弹窗：主动模式在课上会「截屏识别题目」（理科）或「读取并改写老师打开的 PPT」（文科）。
 * 老师必须事先被告知——否则课前打开 PPT 会被莫名改写。故每节主课下课前 2 分钟弹一次，
 * 由老师确认本节点不点「用」。
 *
 * 职责（本文件只做「拿到 payload → 显示 → 回传结果」，不做窗口层级、不做事件订阅）：
 * - 由宿主窗口把主进程事件的 payload 作为 prop 传入；null 表示不显示（返回空 fragment）。
 * - **没有倒计时锁**：两个按钮一出现就可点（V1.8.6 裁决，原先的 5 秒锁已取消）。
 * - **不自动关闭**：弹窗一直显示，直到老师点了两个按钮之一；本组件不设任何自动收窗定时器。
 * - 按学科分两类文案（理科=截屏识题 / 文科=读取改写 PPT），文案写清「发生什么 / 不会发生什么 / 怎么关」。
 * - 用户点按钮后经 onDecide(accepted) 回传，由主进程据此决定本节课是否激活主动模式。
 *   两个动作落到同一个布尔契约上：确定 = true；取消 = false。
 *
 * 布局约束：主进程以 520×340 置顶小窗显示本组件；根节点 overflow:hidden + 固定高度内预算排版，
 * 保证任何情况下都不出现滚动条（见 LessonConsent.css 顶部的尺寸预算说明）。
 *
 * 纪律：颜色 / 圆角 / 阴影 / 字号 / 时长全部引用 tokens.css 的令牌，不硬编码任何色值。
 */
import { useEffect, useRef } from 'react';
import type { SubjectKey } from '../../shared/types';
import './LessonConsent.css';

/** 组件 props：payload 为 null 时不渲染任何内容 */
export interface LessonConsentProps {
  /** 触发时由主进程通过 window.aibar 事件传入 */
  payload: {
    /** 本轮提问唯一 id（主进程生成，答复时原样带回；也用于区分「同节课的两次提问」 */
    requestId: string;
    subject: SubjectKey | string;
    subjectLabel: string;
    lessonIndex: number;
  } | null;
  /** 用户选择结果回传（主进程据此决定本节课是否激活主动模式） */
  onDecide: (accepted: boolean) => void;
}

/** 便于接线方复用的 payload 别名，与上面 LessonConsentProps['payload'] 去掉 null 后完全等价 */
export type LessonConsentPayload = NonNullable<LessonConsentProps['payload']>;

/** 学科分类：用于选择文案 */
type ConsentCategory = 'science' | 'humanities';

/** 理科四科：截屏识别题目 → 生成图解 / 动态演示 */
const SCIENCE_SUBJECTS: readonly string[] = ['math', 'physics', 'chemistry', 'biology'];

/**
 * 底部那句「范围」提示：一句话说清这只管一节课（不占额外高度，装在 footer 同一行）
 *
 * Vbeta-fix12：措辞更明确——「仅这节课有效、随时可撤销、下节课重新征求」，
 * 让老师感到主动权始终在自己手里，而不是被软件默认接管。
 */
const SCOPE_HINT = '仅这节课有效 · 随时可点「取消」撤销 · 下节课重新征求';

/** 文案结构：三个必答项（发生什么 / 不会发生什么 / 怎么关） */
interface ConsentCopy {
  /** 标题：一句话说清这节课会发生什么 */
  title: string;
  /** 引言：为什么要有这个动作 + 请先读完再选 */
  lead: string;
  /** 「会发生」条目：2 条以内，保证 520×340 内单行排版 */
  doList: readonly string[];
  /** 「不会发生」条目：2 条以内，强调边界 */
  dontList: readonly string[];
  /** 「怎么关」：一句话给出两条关闭路径 */
  exit: string;
}

/**
 * 理科文案：会截屏识别黑板/屏幕上的题目并画图。
 * 必答项对照——发生什么：识题 + 生成图解/演示；不会发生什么：不录屏、不上传整段录像、不认不出也截；
 * 怎么关：「取消」或设置里长期关。
 *
 * Vbeta-fix12 文案升级：把「边界」和「主动权」讲清楚，让老师放心——
 * 数据只在识别到题目的那一刻短暂使用、不当场留存、随时可撤销。
 */
const SCIENCE_COPY: ConsentCopy = {
  title: '本节课，AiBAR 会看屏幕上的题目',
  lead: '只在识别到题目的那一刻工作，把题目当场画成图解和动画。用前请花几秒看清它做什么、不做什么，选择权在您。',
  doList: [
    '识别黑板或投影上的题目，当场画出图解和动态演示',
    '只在画面上出现题目时，截取那一小块',
  ],
  dontList: ['不会录屏，不会上传整段屏幕录像', '没有题目就不截，认不出的画面不截'],
  exit: '怎么关：点「取消」即可，或到 设置 → 主动模式 里长期关闭',
};

/**
 * 文科文案：会读取当前打开的 PPT 并改写文字/排版。
 * 必答项对照——发生什么：读这份 PPT、改写重点页；不会发生什么：只本课生效、不带出本课；
 * 怎么关：「取消」或设置里随时关。
 *
 * Vbeta-fix12 文案升级：明确「只读当前这份课件、只改重点页、改动当场告知、
 * 下课后即停止」，消除老师对课件被改动或外传的顾虑。
 */
const HUMANITIES_COPY: ConsentCopy = {
  title: '本节课，AiBAR 会读您打开的 PPT',
  lead: '只读取您当前打开的这份课件，把重点页的文字和排版改得更清楚。是否启用由您决定，随时可撤销。',
  doList: [
    '读取这份 PPT 的文字，改写重点页的字句和排版',
    '改了哪几页，会当场告诉您',
  ],
  dontList: ['只在这一节课内生效，下课后自动停止', '不会把课件发到别处，也不会带到别的课上'],
  exit: '怎么关：点「取消」即可，或到 设置 → 主动模式 里随时关闭',
};

/**
 * 判定学科类别（纯函数，便于推理与测试）。
 *
 * 入参做防御性收敛：主进程理论上只发九科 key，但事件来自 IPC，缺字段/脏值的成本很高，
 * 这里一律降级 —— 认不出的学科按**文科**文案处理：文科文案只承诺「本课生效、可随时关」，
 * 不含任何关于截屏范围的声明，对任何学科都是更保守的说法。
 *
 * @param subject 学科 key（可能是运行时脏值）
 * @returns 'science' 理科 / 'humanities' 文科
 */
function categoryOf(subject: unknown): ConsentCategory {
  if (typeof subject !== 'string') return 'humanities';
  return SCIENCE_SUBJECTS.includes(subject) ? 'science' : 'humanities';
}

/**
 * 「本节课许可协议」弹窗。
 *
 * 两个动作，两种结果（契约就是一枚布尔）：
 * - 「确定」→ onDecide(true)：本节课启用主动模式；
 * - 「取消」→ onDecide(false)：本节课不启用，且本节课不再弹。
 *
 * 弹窗**不会**自己关：没有倒计时、没有自动 resolve，收窗完全由老师的答复驱动
 * （主进程收到答复后 hide）。老师不点，它就一直在——这是「必须被告知」的成本。
 *
 * @param props.payload 主进程触发时下发的学科/学段/节次；null → 不渲染
 * @param props.onDecide 用户点「确定」(true) / 「取消」(false) 时回调
 * @returns 弹窗节点，或 payload 为 null 时的空 fragment
 */
export function LessonConsent(props: LessonConsentProps): JSX.Element {
  const { payload, onDecide } = props;

  /** 已经回过结果就不再重复回传（防双击 / 回车连击让主进程收到两次 decisions） */
  const decidedRef = useRef<boolean>(false);

  /**
   * 稳定的 payload 指纹。
   * 为什么不用 payload 对象本身做依赖：宿主每次重渲染都可能传新对象引用，
   * 若以引用为依赖，防连击标记会在无关渲染时被清掉（老师点第二下会又发一次）。
   *
   * Vbeta-fix9：指纹必须带上 `requestId`。旧实现只由「学科 + 节次」构成，于是「同一节课被
   * 重新弹出」（换了一轮提问、requestId 不同）时指纹不变 → `decidedRef` 防连击锁不复位 →
   * 取消按钮变死键，点了没反应，窗口每 30s 重弹一次（见 ipc.ts 课前弹窗修复说明）。
   * 带上 requestId 后：同一轮提问（同 requestId）连击只发一次；新一轮提问（新 requestId）
   * 自动复位，老师可以再次作答。这正是「点取消能关掉窗口」的关键。
   */
  const payloadKey: string = payload
    ? `${typeof payload.subject === 'string' ? payload.subject : '?'}#${String(payload.lessonIndex)}#${typeof payload.requestId === 'string' ? payload.requestId : ''}`
    : '';

  // 换了一轮提问 → 允许再答一次。这里**没有**任何定时器：不倒计时、不自动关闭。
  useEffect(() => {
    decidedRef.current = false;
    // payloadKey 已覆盖 payload 的全部语义字段，故不必把 payload 放进依赖
  }, [payloadKey]);

  /**
   * 回传用户选择。
   *
   * 防抖只靠 `decidedRef`（按钮不再有 disabled 态）：同一轮只回传一次，
   * 程序化 click 与连击都拦得住。
   *
   * @param accepted true = 确定 / false = 取消
   */
  const decide = (accepted: boolean): void => {
    if (decidedRef.current) return;
    decidedRef.current = true;
    onDecide(accepted);
  };

  // payload 为 null：表示本节课没有待确认的许可，不渲染任何东西（不占位、不拦截点击）
  if (!payload) return <></>;

  const category: ConsentCategory = categoryOf(payload.subject);
  const copy: ConsentCopy = category === 'science' ? SCIENCE_COPY : HUMANITIES_COPY;

  // 学科展示名：主进程给的 subjectLabel 优先，缺失时兜底「本学科」，避免出现空白标签
  const subjectLabel: string =
    typeof payload.subjectLabel === 'string' && payload.subjectLabel.trim() !== ''
      ? payload.subjectLabel.trim()
      : '本学科';

  // 节次：非正整数（0 / NaN / 负数）一律视为未知，只显示学科名，不显示「第 N 节」
  const lessonIndex: number =
    Number.isFinite(payload.lessonIndex) && payload.lessonIndex > 0
      ? Math.floor(payload.lessonIndex)
      : 0;

  return (
    <div
      className="lesson-consent"
      role="dialog"
      aria-modal="true"
      aria-labelledby="lc-title"
      aria-describedby="lc-lead"
      data-category={category}
    >
      <header className="lc-head">
        <span className="lc-chip">
          {subjectLabel}
          {lessonIndex > 0 ? <span className="lc-chip-sep">·</span> : null}
          {lessonIndex > 0 ? `第 ${lessonIndex} 节` : null}
        </span>
        <h1 className="lc-title" id="lc-title">
          {copy.title}
        </h1>
        <p className="lc-lead" id="lc-lead">
          {copy.lead}
        </p>
      </header>

      <div className="lc-blocks">
        <section className="lc-block lc-block-do">
          <div className="lc-block-label">会发生</div>
          <ul className="lc-list">
            {copy.doList.map((line: string) => (
              <li className="lc-item" key={line}>
                {line}
              </li>
            ))}
          </ul>
        </section>

        <section className="lc-block lc-block-dont">
          <div className="lc-block-label">不会发生</div>
          <ul className="lc-list">
            {copy.dontList.map((line: string) => (
              <li className="lc-item" key={line}>
                {line}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <p className="lc-exit">{copy.exit}</p>

      <footer className="lc-foot">
        <span className="lc-hint">{SCOPE_HINT}</span>
        <div className="lc-actions">
          <button
            type="button"
            className="lc-btn lc-btn-ghost"
            onClick={() => decide(false)}
          >
            取消
          </button>
          <button
            type="button"
            className="lc-btn lc-btn-primary"
            onClick={() => decide(true)}
          >
            确定
          </button>
        </div>
      </footer>
    </div>
  );
}
