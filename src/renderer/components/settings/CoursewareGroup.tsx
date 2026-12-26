/**
 * 课件分组（N05 + N12 + Valpha-fix7）：**每科课件改动幅度（0–5 档滑块）**与「改动处高亮」。
 *
 * ## 为什么从三档改成 1–5 档
 *
 * 三档（不改 / 小改 / 大改）的问题是**中间没有梯度**：老师在「只改错别字」和
 * 「把结论挖空」之间其实分得出四五种力度，三档逼他二选一，于是怎么调都"感觉没区别"。
 *
 * 现在每科是一条 0–5 的滑块：
 * - **0 = 不改**（滑块最左，课件一个字节都不动）；
 * - **1–5** 由轻到重，每一档到底改什么写在页面上（`TIER_TABLE` 那张表），
 *   不让老师靠猜；
 * - 拖动时右侧实时显示"当前第几档 · 名称"，下面立刻跟一句"这一档改什么"。
 *
 * ## 三条产品口径（老师必须能在页面上读到，而不是写在代码里）
 *
 * 1. **默认全 0**：不动老师课件的安全默认；
 * 2. **档位不等于放行**：档位只决定"能改多大"，真正写盘前仍逐次弹窗确认；
 * 3. **0 档也有输出**：档位为 0 时，图解与摘要照常可用，不是"关掉就什么都没有"。
 *
 * ## 档位表放在这里而不是只写在主进程
 *
 * `TIER_TABLE` 与主进程 `rewrite-plan.ts` 的 `SETTING_TIERS` 是同一套数值。
 * 为什么不直接 import 主进程模块：渲染层 import `main/**` 会把 Electron 依赖拖进
 * 渲染包（打包体积 + 可能崩）。所以这里有一份**只用于展示**的副本，
 * 并由 `tests/fix7-settings.test.mjs` 逐档比对两边数值与文案 —— 改了一边没改另一边，测试红。
 */
import { useEffect, useState } from 'react';
import type { PptRewriteLevel, SubjectKey } from '../../../shared/types';
import { Toggle } from './controls';
import type { GroupProps } from './types';

/**
 * 九科（顺序与 classisland 分组一致：语数英 → 理化生 → 政史地）。
 *
 * `settingId` 写成**完整字面量**（不用模板拼）：`scripts/audit-visibility.cjs`
 * 就是靠源码里能否找到完整 id 来判断「这一行到底画没画出来」。
 * 模板字符串拼接会让审计退化成「只按科目名匹配」——那等于谁都能蒙混过关。
 */
const SUBJECTS: Array<{ key: SubjectKey; label: string; settingId: string }> = [
  { key: 'chinese', label: '语文', settingId: 'pptRewrite.bySubject.chinese' },
  { key: 'math', label: '数学', settingId: 'pptRewrite.bySubject.math' },
  { key: 'english', label: '英语', settingId: 'pptRewrite.bySubject.english' },
  { key: 'physics', label: '物理', settingId: 'pptRewrite.bySubject.physics' },
  { key: 'chemistry', label: '化学', settingId: 'pptRewrite.bySubject.chemistry' },
  { key: 'biology', label: '生物', settingId: 'pptRewrite.bySubject.biology' },
  { key: 'politics', label: '政治', settingId: 'pptRewrite.bySubject.politics' },
  { key: 'history', label: '历史', settingId: 'pptRewrite.bySubject.history' },
  { key: 'geography', label: '地理', settingId: 'pptRewrite.bySubject.geography' },
];

/**
 * 0–5 档的**展示口径**（与主进程 SETTING_TIERS 对齐，测试会逐档比对）。
 *
 * 每一档都写清楚三件事：改什么 / 不改什么 / 适合什么场景。
 * 只写"轻/重"两个字等于没说 —— 老师要知道"这一档会不会动我的推导步骤"。
 */
const TIER_TABLE: ReadonlyArray<{
  level: PptRewriteLevel;
  name: string;
  headline: string;
  detail: string;
}> = [
  {
    level: 0,
    name: '不改',
    headline: '课件一个字节都不动',
    detail: '只看不改：图解、摘要、答疑照常可用；自动模式下也不会碰你的 .pptx。',
  },
  {
    level: 1,
    name: '极轻',
    headline: '只补错别字、标点、单位写法',
    detail: '判为"答案"的门槛抬到最高（88 分）：只有带「答：」「所以 x＝3」这类明确引导词的句子会被动，答案内容一个字都不挖。',
  },
  {
    level: 2,
    name: '较轻',
    headline: '答案块的措辞微调',
    detail: '门槛取「最保守」与「该科常规」的中点：明确写出的结论句会被改成留白（如「答：3」→「答：___」），推导过程与知识点段落全部保留。',
  },
  {
    level: 3,
    name: '标准',
    headline: '挖掉写明的答案结论',
    detail: '就用该科的常规幅度（与升级前「大改」完全一致）：答案挖空，讲解步骤与知识点段落保留。多数课堂适用，也是推荐起步档。',
  },
  {
    level: 4,
    name: '较大',
    headline: '答案 + 推导过程一起留白',
    detail: '门槛往激进方向推一半：除了答案，含推导关键词的步骤句也会被改成留白（只留思路提示），让学生自己补中间步骤。',
  },
  {
    level: 5,
    name: '最大',
    headline: '放到该科允许的上限',
    detail: '门槛降到最低（35 分）：只要判定像答案就改，结论与推导都交给学生。标题、页码、页眉页脚与受保护形状仍然永不动。',
  },
];

/** 「手动改写」的说明文案（与档位无关：手动改写本来就不受档位限制） */
const MANUAL_HINT_TEXT =
  '手动从菜单或托盘发起的「改写课件」不受档位限制；写盘前默认逐次弹窗确认，也可在下面打开「静默改写」跳过确认。球隐藏时仍可从托盘菜单改写。';

/** 档位 → 展示行（脏值按 0 = 不改） */
function tierOf(raw: PptRewriteLevel | undefined): (typeof TIER_TABLE)[number] {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 0;
  return TIER_TABLE.find((t) => t.level === n) ?? TIER_TABLE[0];
}

export function CoursewareGroup({ s, set }: GroupProps): JSX.Element {
  const bySubject = s.pptRewrite?.bySubject;
  const highlight = s.pptRewrite?.highlight !== false;
  /** fix3：静默改写默认关；球隐藏时仍可改写默认开 */
  const silent = s.pptRewrite?.silent === true;
  const allowWhenBallHidden = s.pptRewrite?.allowWhenBallHidden !== false;

  /** N11：回执文件夹入口的即时反馈（显示真实路径，不假装成功） */
  const [receiptDir, setReceiptDir] = useState('');
  const [receiptBusy, setReceiptBusy] = useState(false);
  const openReceiptLog = async (): Promise<void> => {
    setReceiptBusy(true);
    try {
      const dir = await window.aibar.app.openReceiptLog();
      setReceiptDir(dir);
    } catch (err) {
      setReceiptDir(`没能打开：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setReceiptBusy(false);
    }
  };

  /** 当前科目档位：字段缺失 / 老配置 → 0（与迁移函数同口径） */
  const levelOf = (key: SubjectKey): PptRewriteLevel => bySubject?.[key] ?? 0;

  /**
   * 写回单科档位。
   *
   * 用函数式补丁（`set((prev) => ...)`）：老师连拖两科时，两次写入基于**最新**草稿求值，
   * 不会出现「第二科把第一科覆盖回去」。整份 `pptRewrite` 一起给主进程，
   * 由 store 的深合并保证未提及的键不被抹掉。
   */
  const setLevel = (key: SubjectKey, value: PptRewriteLevel): void => {
    void set((prev) => ({
      pptRewrite: {
        bySubject: {
          ...(prev.pptRewrite?.bySubject ?? {}),
          [key]: value,
        } as Record<SubjectKey, PptRewriteLevel>,
        highlight: prev.pptRewrite?.highlight !== false,
        silent: prev.pptRewrite?.silent === true,
        allowWhenBallHidden: prev.pptRewrite?.allowWhenBallHidden !== false,
      },
    }));
  };

  /** 「全部设为某档」：九科一起拖太麻烦，给一个批量入口（老师会问"能不能一次全设"） */
  const setAllLevels = (value: PptRewriteLevel): void => {
    void set((prev) => {
      const all = {} as Record<SubjectKey, PptRewriteLevel>;
      for (const subj of SUBJECTS) all[subj.key] = value;
      return {
        pptRewrite: {
          bySubject: { ...(prev.pptRewrite?.bySubject ?? {}), ...all },
          highlight: prev.pptRewrite?.highlight !== false,
          silent: prev.pptRewrite?.silent === true,
          allowWhenBallHidden: prev.pptRewrite?.allowWhenBallHidden !== false,
        },
      };
    });
  };

  const setHighlight = (value: boolean): void => {
    void set((prev) => ({
      pptRewrite: {
        bySubject: (prev.pptRewrite?.bySubject ?? {}) as Record<SubjectKey, PptRewriteLevel>,
        highlight: value,
        silent: prev.pptRewrite?.silent === true,
        allowWhenBallHidden: prev.pptRewrite?.allowWhenBallHidden !== false,
      },
    }));
  };

  /** fix3：两个新开关共用一个写回，显式保留其余字段，避免任何一处把 siblings 抹掉 */
  const setRewriteFlag = (key: 'silent' | 'allowWhenBallHidden', value: boolean): void => {
    void set((prev) => ({
      pptRewrite: {
        bySubject: (prev.pptRewrite?.bySubject ?? {}) as Record<SubjectKey, PptRewriteLevel>,
        highlight: prev.pptRewrite?.highlight !== false,
        silent: prev.pptRewrite?.silent === true,
        allowWhenBallHidden: prev.pptRewrite?.allowWhenBallHidden !== false,
        [key]: value,
      },
    }));
  };

  /** 已开启改写的科目：给老师一眼看清「我到底放开了几科」 */
  const active = SUBJECTS.filter((subj) => levelOf(subj.key) > 0);
  const activeText = active.map((subj) => `${subj.label}（${tierOf(levelOf(subj.key)).name}）`).join('、');

  /**
   * 拖动中的即时档位（光标位置），用于滑块下方那句话跟着变。
   *
   * 为什么需要：`<input type="range">` 拖动时值是连续变化的，但草稿写回是异步的；
   * 只读 `s` 会让下方说明慢半拍，老师会觉得"拖了没反应"。这里跟一个本地 state。
   */
  const [dragging, setDragging] = useState<SubjectKey | null>(null);
  useEffect(() => {
    if (!dragging) return;
    const end = (): void => setDragging(null);
    window.addEventListener('pointerup', end);
    return () => window.removeEventListener('pointerup', end);
  }, [dragging]);

  return (
    <div className="settings-scroll">
      {/*
        总说明放最上面（不是脚注）：老师要先知道「改了会不会直接落到我的课件上」，
        才敢动下面的档位。这句话是产品承诺，文案不要随便改。
      */}
      <p className="settings-note courseware-lead" data-setting-id="pptRewrite.lead">
        {silent
          ? '静默改写已开启：改写直接写回原 .pptx（先备份、写入后回读校验、并留回执），不再逐次弹窗确认。'
          : '改写在写盘前仍会逐次弹窗确认；0 档也能用图解与摘要。'}
      </p>

      <div className="classisland-section">每科课件改动幅度（0–5 档）</div>
      <p className="settings-note courseware-levels">
        拖到最左是「不改」；往右越大，AI 拿走的内容越多。<b>数字越大改得越多，但永远只改正文块</b>——
        标题、页码、受保护的形状一律不动。
      </p>
      <p className="settings-note courseware-levels">{MANUAL_HINT_TEXT}</p>
      <p className="settings-note courseware-levels">
        目前只改写 .pptx。选中希沃 .enbx 或旧版 .ppt 时会明确说明「能读不能改」和下一步该怎么做，不会写坏课件。
      </p>

      {/* Valpha-fix7：一次把九科设成同一档（老师会问"能不能全设"） */}
      <div className="set-field" data-setting-id="pptRewrite.setAll">
        <span className="set-label">九科一起设</span>
        <span className="set-field-control courseware-bulk">
          {TIER_TABLE.map((t) => (
            <button
              key={t.level}
              type="button"
              className="set-btn courseware-bulk-btn"
              onClick={() => setAllLevels(t.level)}
              title={t.headline}
            >
              {t.level === 0 ? '全不改' : `${t.level} ${t.name}`}
            </button>
          ))}
        </span>
      </div>

      <div className="subject-list" role="group" aria-label="每科课件改动幅度">
        {SUBJECTS.map((subj) => {
          const level = levelOf(subj.key);
          const tier = tierOf(level);
          return (
            <div
              className="subject-row courseware-row courseware-row-slider"
              key={subj.key}
              data-setting-id={subj.settingId}
              data-level={level}
            >
              <span className="subject-label">{subj.label}</span>
              <div className="courseware-slider-wrap">
                <input
                  className="slider courseware-slider"
                  type="range"
                  min={0}
                  max={5}
                  step={1}
                  value={level}
                  aria-label={`${subj.label}课件改动幅度`}
                  aria-valuetext={`${level} 档 · ${tier.name}`}
                  onChange={(e) => {
                    setDragging(subj.key);
                    setLevel(subj.key, Number(e.target.value) as PptRewriteLevel);
                  }}
                  onPointerUp={() => setDragging(null)}
                  onKeyUp={() => setDragging(null)}
                />
                <span
                  className={`courseware-level-badge ${level === 0 ? 'is-off' : ''}`}
                  aria-hidden={dragging === subj.key ? undefined : true}
                >
                  {level === 0 ? '不改' : `${level} · ${tier.name}`}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/*
        档位说明表：老师必须能在页面上读到「1 档和 5 档差在哪」。
        不做折叠 —— 藏起来的说明等于没写（这是上一轮"课件被藏起来"的同一类教训）。
      */}
      <details className="courseware-tier-help" open>
        <summary>0–5 档分别改什么（点开/收起）</summary>
        <ul className="courseware-tier-list">
          {TIER_TABLE.map((t) => (
            <li key={t.level} className={t.level === 0 ? 'is-off' : ''}>
              <span className="courseware-tier-no">{t.level === 0 ? '不改' : `${t.level}`}</span>
              <span className="courseware-tier-body">
                <b>{t.level === 0 ? t.name : `${t.name}：${t.headline}`}</b>
                <br />
                {t.detail}
              </span>
            </li>
          ))}
        </ul>
        <p className="settings-note courseware-tier-axis">
          五档是同一把尺子上的五个落点：<b>3 档 = 该科的常规幅度</b>，往左走越保守、往右走越激进，
          1 档几乎只认「答：」开头的句子，5 档只要能判定就改。语文、英语这类本来就保守的科目，
          轴顶（88 分）剩下的余量不多，所以它们在 1→2 档的变化会比理科小 —— 越往右差距越大。
          <br />
          另外：<b>「知识点 / 课文段落要不要保留」由学科决定，不随滑块变</b> ——
          语文、英语、历史、政治即使拉到 5 档也只会挖答案与推导，不会把课文原句做成填空。
        </p>
      </details>

      <p className="settings-note courseware-hint">
        {active.length === 0
          ? '现在九科都是「不改」：AiBAR 只看课件、不落笔。想让它补答案时，把对应科目往右拖。'
          : `已放开 ${active.length} 科：${activeText}。${silent ? '静默改写已开启，写盘前不再逐次确认。' : '写盘前每一处改动仍会单独弹窗确认。'}`}
      </p>
      <p className="settings-note courseware-levels" data-setting-id="pptRewrite.realtime">
        改写直接作用于你选中的那份 .pptx 原文件并立刻回读校验，不另存副本；写盘后重新打开课件即可看到改动。
        PowerPoint 正在全屏放映时会独占锁定该文件，此时请先退出放映再改写，以免写坏课件。
      </p>

      <div className="set-divider" />

      {/*
        N12：改写后给改动处加深橙色高亮。
        默认开——「改了什么」必须可见；关掉是为了投屏时不想让高亮抢注意力。
      */}
      <Toggle
        label="改写后给改动处加深橙色高亮"
        desc="被 AI 改过的文字会加一层橙色底，方便老师一眼核对；投屏时不想抢眼可以关掉。"
        checked={highlight}
        settingId="pptRewrite.highlight"
        onChange={setHighlight}
      />

      <div className="set-divider" />

      {/* fix3：静默改写 —— 跳过逐次确认弹窗，备份/令牌/回读/回执一条不减 */}
      <Toggle
        label="静默改写 PPT（跳过逐次确认）"
        desc="开启后不再每份课件问一遍，直接写回原 .pptx：仍会先备份、写入后回读校验、并留下改写回执。关闭时每次写盘前都逐条弹窗确认。"
        checked={silent}
        settingId="pptRewrite.silent"
        onChange={(v) => setRewriteFlag('silent', v)}
      />

      {/* fix3：球隐藏时仍可改写 —— 默认开，入口是独立于球的托盘菜单 */}
      <Toggle
        label="球隐藏时仍可改写"
        desc="改写走托盘/菜单命令，本来就不依赖悬浮球可见。关掉后，球被隐藏时改写会被明确拦下并提示原因。"
        checked={allowWhenBallHidden}
        settingId="pptRewrite.allowWhenBallHidden"
        onChange={(v) => setRewriteFlag('allowWhenBallHidden', v)}
      />

      <div className="set-divider" />

      {/* N11：回执落盘后必须有个三次点击内能到的入口，否则存档等于不存在 */}
      <div className="set-field" data-setting-id="pptRewrite.receiptLog">
        <span className="set-label">改写回执</span>
        <button type="button" className="set-btn" onClick={() => void openReceiptLog()} disabled={receiptBusy}>
          {receiptBusy ? '打开中…' : '打开改写回执文件夹'}
        </button>
      </div>
      <p className="settings-note courseware-levels">
        每改写一次课件，就会在「文档/AiBAR/rewrite-log」留一份回执：改了几页几处、为什么跳过某页、
        改写前后的文件指纹。改写完成的摘要浮窗也会标出本次回执是否存档成功。
        {receiptDir ? `当前位置：${receiptDir}` : ''}
      </p>
    </div>
  );
}
