/**
 * 设置页控件总表（N18 可见性审计的**单一事实源**；Vbeta 升级为「描述 + 可用性」的唯一事实源）。
 *
 * ## 这张表解决什么问题
 *
 * 上一轮 24 项里 13 项标了 DONE，用户装完却说「没加上」「没有这个开关」——
 * 代码里确实写了，但控件没被画进任何分组（或写进了只在某种状态下才渲染的分支）。
 * 纯函数测试抓不到这种事：它测的是数据，不是「页面上有没有这一行」。
 *
 * `scripts/audit-visibility.cjs` 拿 id 集合与
 * ① `docs/ui-inventory.json`、② `SettingsWindow.tsx` + `settings/**` 的真实 JSX 三方比对。
 *
 * ## Vbeta 升级（老师要求：「对设置每个项都要添加描述并且检查是否可用」）
 *
 * 1. 每条新增 `description`：**给老师看的一句话**，写清「这项管什么 / 默认怎样 / 有什么代价」。
 *    描述由 `controls.tsx` 的通用控件按 label 自动补齐，自定义 JSX 行由
 *    `SettingsWindow.tsx` 的 `SettingHelp` 运行时补齐——两路都只读这张表，
 *    不在 11 个分组组件里手抄第二份，避免改了文案却漏改说明。
 * 2. 每条新增 `wiredTo`：这个控件**真正写到的设置键 / 走的通道**。
 *    `scripts/audit-settings.mjs` 用它在主进程与渲染层反查有没有人真的读这个值，
 *    抓「开关画出来了、点了也存了、但没有任何代码消费」的死开关。
 * 3. 补齐 fix23 起新增却漏登记的 5 项（三个隐私/社区开关、撤回按钮、图解图像模型容器）。
 *
 * ## 登记口径（宁少勿错）
 *
 * - **每条都必须写成字面量**（`id: '...'` / `label: '...'`），不要用 `.map()` 批量生成：
 *   审计脚本是用正则从这份源码里抽 id 的，生成出来的条目脚本读不到。
 * - `label` 与源码里的中文文案**逐字一致**（审计在找不到 `data-setting-id` 时按子串匹配源码）。
 * - 九科这种「同一控件复制九行」的情况，`label` 只用科目名（页面上真实可见的那两个字），
 *   具体是哪个科目的哪一项，靠 HTML 上的 `data-setting-id` 精确定位。
 * - `defaultVisible` 指「默认配置下、不展开任何折叠就能看到」。
 * - `group` 用导航分组键（与 `settings/types.ts` 的 `Group` 同名）。
 */

export interface SettingDescriptor {
  /** 稳定英文 id（不随文案变；点分命名，供脚本与验收单引用） */
  id: string;
  /** 所属导航分组键 */
  group: string;
  /** 页面上可见的文案（与 JSX 字面量逐字一致） */
  label: string;
  /** Vbeta：给老师看的说明——管什么、默认怎样、有什么代价。控件按 label 自动补齐 */
  description: string;
  /**
   * Vbeta：这项真正作用到哪里。设置键写点分路径（如 `cloud.token`）；
   * 按钮/动作写 `action:xxx`，IPC 通道写 `ipc:XXX`。审计脚本据此反查代码里有没有消费者。
   */
  wiredTo: string;
  /** 默认配置、不开折叠时是否直接可见 */
  defaultVisible: boolean;
}

export const SETTINGS_REGISTRY: SettingDescriptor[] = [
  /* ——— 通用（general）——— */
  { id: 'general.autoStart', group: 'general', label: '开机自启动', description: '开机后自动在后台启动 AiBAR 并挂出悬浮球；关掉后只能从开始菜单手动打开。', wiredTo: 'autoStart', defaultVisible: true },
  { id: 'general.closeToTray', group: 'general', label: '关闭最小化到托盘', description: '点关闭按钮时缩到托盘区而不是退出，方便课上误点；要彻底退出请用托盘菜单。', wiredTo: 'closeToTray', defaultVisible: true },
  { id: 'general.clearHistoryOnQuit', group: 'general', label: '退出时清空历史', description: '退出时清掉本机会话历史，公用机房建议开；注意清掉后「恢复历史备份」也找不回这些会话。', wiredTo: 'clearHistoryOnQuit', defaultVisible: true },
  { id: 'general.dockToLine', group: 'general', label: '停靠为细线', description: '把悬浮球贴到屏幕边缘收成一条细线，减少遮挡板书；再次点边缘可展开。', wiredTo: 'dockToLine', defaultVisible: true },
  { id: 'general.dockAutoHide', group: 'general', label: '细线自动隐藏', description: '细线停靠后一段时间无操作自动隐去，鼠标靠近边缘再出现；只在「停靠为细线」开启时生效。', wiredTo: 'dockAutoHide', defaultVisible: true },
  { id: 'general.ballAlwaysVisible', group: 'general', label: '始终显示悬浮球', description: '关闭后，上课/放映等场景会按「隐藏球规则」自动把球藏起来；排查「球不见了」时先看这项。', wiredTo: 'ballAlwaysVisible', defaultVisible: true },
  /* fix4：实况窗任务栏可见性（控制的是实况窗，不是悬浮球） */
  { id: 'general.liveShowInTaskbar', group: 'general', label: '实况窗显示在任务栏', description: '控制实况窗是否出现在 Windows 任务栏；关掉后仍可用快捷键或悬浮球唤出，一体机上更干净。', wiredTo: 'liveShowInTaskbar', defaultVisible: true },
  /* Valpha-fix5：3D 可互动实验台（默认实验选择 + 设置页直接打开按钮） */
  { id: 'general.labDefaultExperiment', group: 'general', label: '内置兜底实验', description: '点球生成实验失败、或断网时直接打开的本机实验；不消耗任何模型调用，也不需要联网。', wiredTo: 'labDefaultExperiment', defaultVisible: true },
  { id: 'general.labAutoAi', group: 'general', label: '点球时按屏幕题目自动生成实验', description: '点悬浮球时截屏并按题目生成 3D 实验；关掉后点球只走普通问答，适合只想讲题不想等生成的课。', wiredTo: 'labAutoAi', defaultVisible: true },
  { id: 'general.openLab', group: 'general', label: '打开 3D 可互动实验台', description: '不截屏、不调模型，直接打开实验台窗口；可用来手动调整参数或载入共享库里的实验。', wiredTo: 'action:open-lab', defaultVisible: true },
  { id: 'general.runPriority', group: 'general', label: '运行优先级', description: '在省电 / 均衡 / 流畅之间切换；一体机上若拖动跟手发涩可试「流畅」，代价是略增耗电。', wiredTo: 'runPriority', defaultVisible: true },
  /* Vbeta 补登：fix23 的三个隐私/社区开关与撤回动作 */
  { id: 'general.communityFirst', group: 'general', label: '解题时优先从社区获得', description: '默认开启。只在同一道题的题目指纹 100% 精确命中社区时直接复用现成实验，0 次模型调用、0 等待；绝不按「同学科/看起来像」替换。', wiredTo: 'communityFirst', defaultVisible: true },
  { id: 'general.shareQuestionSamples', group: 'general', label: '同意上传题目样本', description: '默认关闭。开启后只贡献「结构合格」的实验与不可逆题目指纹；不上传题目原文、截图、账号、学校或 API Key。', wiredTo: 'shareQuestionSamples', defaultVisible: true },
  { id: 'general.telemetryOptIn', group: 'general', label: '匿名用户信息收集', description: '默认关闭。只上报版本/系统/学科/事件类型等枚举计数，以及崩溃、实验生成失败的原因分类；服务端白名单二次过滤，错误原文与堆栈一律不收。', wiredTo: 'telemetryOptIn', defaultVisible: true },
  { id: 'general.communityWithdraw', group: 'general', label: '我的社区贡献', description: '按本机的匿名 ID 一次性撤回你贡献过的全部题目样本；不需要账号信息，撤回后别处也不会再命中这些样本。', wiredTo: 'action:communityWithdraw', defaultVisible: true },

  /* ——— N05 课件：九科改动幅度（courseware）——— */
  { id: 'pptRewrite.lead', group: 'courseware', label: '改写确认口径（随静默设置变化）', description: '说明当前改写是「逐次确认」还是「静默直接改」；文案随下面的静默开关变化，本身不可点击。', wiredTo: 'pptRewrite.silent', defaultVisible: true },
  { id: 'pptRewrite.setAll', group: 'courseware', label: '九科一起设', description: '把九个学科的改动幅度一次设成同一档（0–5）；想逐科区分时不要用它，会覆盖已单独设过的科目。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.chinese', group: 'courseware', label: '语文', description: '语文课件改写幅度：0 档只改错别字，5 档允许大幅重组；课堂放映中建议 2 档以内。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.math', group: 'courseware', label: '数学', description: '数学课件改写幅度：公式与解题步骤对改动敏感，建议低档；高档可能改动题干数值。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.english', group: 'courseware', label: '英语', description: '英语课件改写幅度：含原文例句时建议低档，避免把要讲的语法点一起改掉。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.physics', group: 'courseware', label: '物理', description: '物理课件改写幅度：涉及单位、符号与图示标注，建议低档以免改动物理量。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.chemistry', group: 'courseware', label: '化学', description: '化学课件改写幅度：方程式与下标容易被误改，建议低档并复核回执。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.biology', group: 'courseware', label: '生物', description: '生物课件改写幅度：专有名词多，建议低档；高档可能替换术语。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.politics', group: 'courseware', label: '政治', description: '政治课件改写幅度：表述口径要求准确，建议低档，避免改出与教材不一致的说法。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.history', group: 'courseware', label: '历史', description: '历史课件改写幅度：年代、人名、事件不可改动，建议低档。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.bySubject.geography', group: 'courseware', label: '地理', description: '地理课件改写幅度：地名与数据敏感，建议低档；图表中的标注不受改写影响。', wiredTo: 'pptRewrite.bySubject', defaultVisible: true },
  { id: 'pptRewrite.highlight', group: 'courseware', label: '改写后给改动处加深橙色高亮', description: '在改写过的文字上加高亮，讲课时能一眼指出改了哪里；导出回执里也会记录改动位置。', wiredTo: 'pptRewrite.highlight', defaultVisible: true },
  { id: 'pptRewrite.silent', group: 'courseware', label: '静默改写 PPT（跳过逐次确认）', description: '开启后不再逐次弹确认框、直接改写；课堂节奏更顺，但改错了要从事后回执里回滚，建议先低档试用。', wiredTo: 'pptRewrite.silent', defaultVisible: true },
  { id: 'pptRewrite.allowWhenBallHidden', group: 'courseware', label: '球隐藏时仍可改写', description: '悬浮球因上课规则被隐藏时，是否仍允许后台继续改写 PPT；关掉可避免看不见球时发生意外改动。', wiredTo: 'pptRewrite.allowWhenBallHidden', defaultVisible: true },
  /*
   * Vbeta 可用性核查发现：这一条从 N18 起就被登记成「设置项」，但真实 JSX 只是一段
   * `<p className="settings-note">` 说明文字 —— 没有开关、没有 onChange、也没有任何设置键。
   * 「直接改原文件、放映时被锁定就先退出放映」是产品既定行为，不可配置。
   * 用 `note:` 明确标成说明性条目：仍参与可见性对账，但不再被当成开关去查消费者，
   * 免得以后有人照着这张表给它「补」一个其实不存在的开关。
   */
  { id: 'pptRewrite.realtime', group: 'courseware', label: '改写直接作用于原 pptx（放映锁定说明）', description: '说明文字，不是开关：改写固定落在你选中的 .pptx 原文件并立刻回读校验，不另存副本；放映中文件被锁定，请先退出放映再改写。', wiredTo: 'note:pptRewrite.realtime', defaultVisible: true },
  { id: 'pptRewrite.receiptLog', group: 'courseware', label: '打开改写回执文件夹', description: '打开本机改写回执目录，每次改了哪些页、哪些文字、能否回滚都在这里；排查「课件被改坏了」先看这里。', wiredTo: 'action:openReceiptLog', defaultVisible: true },

  /* ——— 悬浮球（ball）——— */
  { id: 'ball.style', group: 'ball', label: '球造型', description: '切换悬浮球外观造型；只影响视觉，不影响拖动、点击与点球判据。', wiredTo: 'ball.style', defaultVisible: true },
  { id: 'ball.material', group: 'ball', label: '球体材质', description: '切换球面材质（纯色/玻璃/金属等）；一体机上若 GPU 较弱建议用纯色，减少重绘开销。', wiredTo: 'ball.material', defaultVisible: true },
  { id: 'ball.size', group: 'ball', label: '球大小', description: '调整悬浮球直径；大屏触控建议 56–72px，太小在一体机上不好点，太大挡板书。', wiredTo: 'ball.size', defaultVisible: true },
  { id: 'ball.opacity', group: 'ball', label: '不透明度', description: '调整球体不透明度；调太低会看不清球，投影仪上建议不低于 70%。', wiredTo: 'ball.opacity', defaultVisible: true },
  { id: 'ball.breathe', group: 'ball', label: '呼吸动画', description: '球体缓慢明暗呼吸提示待命状态；关掉可省一点 GPU，一体机卡顿时可试。', wiredTo: 'ball.breathe', defaultVisible: true },
  { id: 'hideRules.duringClass', group: 'ball', label: '上课时自动隐藏球', description: '按 ClassIsland 课表判定上课时段后自动藏球；课表没配好时不会生效，可用「调试模式」排查。', wiredTo: 'hideRules.duringClass', defaultVisible: true },
  { id: 'hideRules.programs', group: 'ball', label: '运行时隐藏球的程序', description: '指定哪些程序在前台时隐藏悬浮球（如放映软件、展台）；按进程名匹配，填写时每行一个。', wiredTo: 'hideRules.programs', defaultVisible: true },

  /* ——— 课堂模式 / 主动模式（classisland）——— */
  { id: 'activeMode.enabled', group: 'classisland', label: '主动模式', description: '总开关。开启后按课表与放映状态自动触发课件改写、点球等课堂行为；关掉后所有主动行为都停。', wiredTo: 'activeMode.enabled', defaultVisible: true },
  { id: 'preclassConsent.enabled', group: 'classisland', label: '课前 2 分钟提醒（可取消）', description: '上课前 2 分钟弹窗询问本节是否启用主动模式；关掉后本节默认不启用，不再打扰。', wiredTo: 'preclassConsent.enabled', defaultVisible: true },
  { id: 'preclassConsent.askAgainNextLesson', group: 'classisland', label: '点拒绝后，下一节课继续弹', description: '这节点了「拒绝」只管本节；开启后下节课重新询问，关掉则整段时间都不再弹。', wiredTo: 'preclassConsent.askAgainNextLesson', defaultVisible: true },
  { id: 'preclassConsent.clearMemory', group: 'classisland', label: '清除当前所有弹窗记忆', description: '清掉本机「本次不再询问」的记录，让课前弹窗恢复默认行为；不改变其它设置。', wiredTo: 'action:clearConsentMemory', defaultVisible: true },
  { id: 'debugMode.enabled', group: 'classisland', label: '调试模式：无视 ClassIsland 课表，读到 PPT 就启动主动模式', description: '排查「主动模式不触发」用：跳过课表判定，只要检测到 PPT 放映就启动。正式上课请关掉。', wiredTo: 'debugMode.enabled', defaultVisible: true },
  { id: 'debugMode.includeWhiteboard', group: 'classisland', label: '连同希沃白板 / 视频展台一起放宽', description: '调试模式下把白板、展台也算作「在上课」；仅在调试模式开启时生效。', wiredTo: 'debugMode.includeWhiteboard', defaultVisible: false },
  { id: 'debugMode.notice', group: 'classisland', label: '调试模式已开启。当前不依赖课表：只要 PPT 在放映，主动模式就会工作。', description: '调试模式开启后的状态提示，说明当前不依赖课表；不是开关，关掉上面那项即可消失。', wiredTo: 'debugMode.enabled', defaultVisible: false },
  { id: 'activeMode.classIslandCompat', group: 'classisland', label: 'classisland 兼容模式', description: '兼容旧版 ClassIsland 的课表文件格式；只在读不到课表或科目全错时打开。', wiredTo: 'activeMode.classIslandCompat', defaultVisible: true },
  { id: 'activeMode.detectBoard', group: 'classisland', label: '检测 PPT / 希沃白板 / 视频展台', description: '主动模式的触发源；关掉后即使放映 PPT 也不会自动启动，适合只想手动点球的课。', wiredTo: 'activeMode.detectBoard', defaultVisible: true },
  { id: 'activeMode.pptAuthorized', group: 'classisland', label: '已授权修改教师 PPT', description: '改写 PPT 的授权确认；不勾就不会动原课件，只会给建议。公共机房请保持关闭。', wiredTo: 'activeMode.pptAuthorized', defaultVisible: true },
  { id: 'activeMode.disableDrag', group: 'classisland', label: '主动模式禁用拖动', description: '主动模式开启时锁住悬浮球位置，防止课上误触把球拖走；关掉主动模式后恢复可拖动。', wiredTo: 'activeModeDisableDrag', defaultVisible: true },
  { id: 'activeMode.quietInClass', group: 'classisland', label: '上课时让悬浮球安静', description: '上课时段关闭呼吸动画与提示音，只保留必要交互；不影响点球生成实验。', wiredTo: 'activeMode.quietInClass', defaultVisible: true },
  { id: 'classisland.mainSubjects', group: 'classisland', label: '主科（可多选）', description: '标记主科，用于课表匹配与触发策略分组；不影响九科改写幅度的设置。', wiredTo: 'classisland.mainSubjects', defaultVisible: true },
  { id: 'activeSubjectTriggers.selectAll', group: 'classisland', label: '全选三源（应用到所有科目）', description: '把三路触发源一次应用到全部九个学科；会覆盖逐科已设的触发方式。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.chinese', group: 'classisland', label: '每节课触发方式（可多选）', description: '语文课允许哪些信号触发主动模式（课表 / 放映 / 麦克风）；多选表示任一满足即触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.math', group: 'classisland', label: '每节课触发方式（可多选）', description: '数学课允许哪些信号触发主动模式；数学常用板书，若无 PPT 可只留课表触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.english', group: 'classisland', label: '每节课触发方式（可多选）', description: '英语课允许哪些信号触发主动模式；听力课若开麦克风触发，注意先确认录音授权。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.physics', group: 'classisland', label: '每节课触发方式（可多选）', description: '物理课允许哪些信号触发主动模式；实验课常放演示视频，建议保留放映触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.chemistry', group: 'classisland', label: '每节课触发方式（可多选）', description: '化学课允许哪些信号触发主动模式；与物理同理，建议保留放映触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.biology', group: 'classisland', label: '每节课触发方式（可多选）', description: '生物课允许哪些信号触发主动模式；图示多，建议保留放映触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.politics', group: 'classisland', label: '每节课触发方式（可多选）', description: '政治课允许哪些信号触发主动模式；纯讲授时可只留课表触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.history', group: 'classisland', label: '每节课触发方式（可多选）', description: '历史课允许哪些信号触发主动模式；时间线类课件建议低改写幅度。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'activeSubjectTriggers.geography', group: 'classisland', label: '每节课触发方式（可多选）', description: '地理课允许哪些信号触发主动模式；地图类图片较多，建议保留放映触发。', wiredTo: 'activeSubjectTriggers', defaultVisible: true },
  { id: 'classisland.dir', group: 'classisland', label: 'ClassIsland 目录（留空＝自动找）', description: 'ClassIsland 安装目录；留空会自动探测。课表一直读不到时，在这里手动指到正确目录。', wiredTo: 'classisland.dir', defaultVisible: true },

  /* ——— 模型与 API（model）——— */
  { id: 'model.baseUrl', group: 'model', label: '接口地址', description: '大模型服务的 OpenAI 兼容端点；用云端网关时这里由登录态接管，不必手填。', wiredTo: 'model.baseUrl', defaultVisible: true },
  { id: 'model.apiKey', group: 'model', label: 'API Key', description: '你自己的模型 Key，只保存在本机；用云端网关时终端不接触 Key。多人共用一台机器请勿保存。', wiredTo: 'model.apiKey', defaultVisible: true },
  { id: 'model.model', group: 'model', label: '模型', description: '主聊天模型，负责问答与题解；视觉、语音、图解可各自单独指定模型。', wiredTo: 'model.model', defaultVisible: true },
  { id: 'model.testConnection', group: 'model', label: '测试连接', description: '发一条最小请求验证地址/Key/模型是否可用；不消耗题目，不写入历史。', wiredTo: 'action:testConnection', defaultVisible: true },
  { id: 'model.temperature', group: 'model', label: '温度', description: '回答随机度，越低越稳定；讲题建议 0.2–0.4。收在「高级设置」里，需展开才能看到。', wiredTo: 'model.temperature', defaultVisible: false },
  { id: 'model.translateTargetLang', group: 'model', label: '翻译目标语言', description: '翻译类指令的默认目标语言；不影响问答与题解。收在「高级设置」里。', wiredTo: 'model.translateTargetLang', defaultVisible: false },
  { id: 'model.polishStyle', group: 'model', label: '润色风格', description: '润色类指令的默认文风（简洁/正式/口语等）。收在「高级设置」里。', wiredTo: 'model.polishStyle', defaultVisible: false },
  { id: 'model.ttsEnabled', group: 'model', label: '启用听声', description: '开启语音识别相关能力；关闭后麦克风转写与「高见」识别都不可用，可省资源。', wiredTo: 'model.ttsEnabled', defaultVisible: true },
  { id: 'model.diagramApi', group: 'model', label: '图解模型', description: '生成图解 SVG 用的模型与接口；与聊天模型分开配置，可用更便宜的模型。', wiredTo: 'model.diagramApi', defaultVisible: true },
  { id: 'model.imageGenEnabled', group: 'model', label: '启用图解生成图像', description: 'SVG 图解拿不到时，是否允许调用文生图模型兜底出一张静态示意图；关闭可省一次调用与费用。', wiredTo: 'imageGen', defaultVisible: true },
  { id: 'model.imageGenModel', group: 'model', label: '图解图像模型', description: '文生图兜底用的模型；出图是 /images/generations 独立端点，和聊天模型不是同一家，Key 也不通用。', wiredTo: 'imageGen', defaultVisible: true },
  { id: 'model.imageGenSize', group: 'model', label: '图像尺寸', description: '文生图输出尺寸；尺寸越大越慢越贵，课堂投屏 1024×1024 通常够用。', wiredTo: 'imageGen', defaultVisible: true },
  /* Vbeta 补登：图解（图像生成）整块容器的登记 id */
  { id: 'model.imageGen', group: 'model', label: '图解（图像生成）', description: '图解 SVG 失败时的文生图兜底配置区；包含总开关、独立端点、模型与尺寸，Key 与聊天模型不通用。', wiredTo: 'imageGen', defaultVisible: true },

  /* ——— 外观（appearance）——— */
  { id: 'appearance.theme', group: 'appearance', label: '页面主题', description: '浅色 / 深色 / 跟随系统；投影仪与一体机上深色对比更强，教室灯亮时浅色更清楚。', wiredTo: 'appearance.theme', defaultVisible: true },
  { id: 'appearance.palette', group: 'appearance', label: '主题配色', description: '主题的主色与强调色；高对比度模式开启时部分配色会被覆盖以保证可读性。', wiredTo: 'appearance.palette', defaultVisible: true },
  { id: 'appearance.highContrast', group: 'appearance', label: '高对比度模式', description: '加大文字与背景反差、加粗描边，适合投影泛白或视力辅助；会覆盖部分主题配色。', wiredTo: 'contrast', defaultVisible: true },
  { id: 'appearance.fontScale', group: 'appearance', label: '字号缩放', description: '整体放大/缩小界面文字；大屏后排看不清时调大，注意过大时部分面板需要滚动。', wiredTo: 'appearance.fontScale', defaultVisible: true },
  { id: 'appearance.themeSchedule', group: 'appearance', label: '定时切换深浅色', description: '按下面的时段自动切换深浅色；不开启时两个时段设置不生效。', wiredTo: 'themeSchedule', defaultVisible: true },
  { id: 'appearance.lightStart', group: 'appearance', label: '浅色时段', description: '自动切到浅色主题的起始时间；仅在「定时切换深浅色」开启时生效。', wiredTo: 'themeSchedule', defaultVisible: true },
  { id: 'appearance.darkStart', group: 'appearance', label: '深色时段', description: '自动切到深色主题的起始时间；与浅色时段共同决定全天分段。', wiredTo: 'themeSchedule', defaultVisible: true },
  { id: 'appearance.wallpaper', group: 'appearance', label: '配套壁纸', description: '选择随主题附带的壁纸；只影响本机外观，不上传任何数据。', wiredTo: 'appearance.wallpaper', defaultVisible: true },

  /* ——— 个性化（personal）——— */
  { id: 'personal.name', group: 'personal', label: '助手称呼', description: '界面里对助手的称呼；也会用于语音播报的开头，不上传到云端。', wiredTo: 'personal.name', defaultVisible: true },
  { id: 'personal.tts', group: 'personal', label: '语音播报', description: '回答是否自动朗读；教室公放时建议关掉，避免打断讲课。', wiredTo: 'personal.tts', defaultVisible: true },
  { id: 'personal.ocr', group: 'personal', label: '截图读字（模型识图）', description: '截图时用视觉模型识别题目文字；关闭后只走本地 OCR，速度更快但公式识别会差一些。', wiredTo: 'personal.ocr', defaultVisible: true },
  { id: 'personal.redact', group: 'personal', label: '敏感信息脱敏', description: '发送前把姓名、手机号、学号等从题文里抹掉；公共机房建议保持开启。', wiredTo: 'personal.redact', defaultVisible: true },
  { id: 'personal.classroomMode', group: 'personal', label: '课堂只读模式', description: '开启后除「关闭只读」外所有设置改动都会被拦截并置灰；防止课上被学生误改配置。', wiredTo: 'personal.classroomMode', defaultVisible: true },

  /* ——— 快捷键（shortcuts）——— */
  { id: 'shortcuts.live', group: 'shortcuts', label: '打开实况窗', description: '全局快捷键， anywhere 唤出实况窗；必须带 Ctrl/Alt/Shift 修饰键，裸键会被拒绝。', wiredTo: 'shortcuts.live', defaultVisible: true },
  { id: 'shortcuts.screenshot', group: 'shortcuts', label: '截图提问', description: '全局截屏并把题目送给 AI；与点球生成实验共用同一套截图链路。', wiredTo: 'shortcuts.screenshot', defaultVisible: true },
  { id: 'shortcuts.quickAsk', group: 'shortcuts', label: '快问快答', description: '打开轻量输入框直接提问，不留存会话历史；适合课上一个临时问题。', wiredTo: 'shortcuts.quickAsk', defaultVisible: true },
  { id: 'shortcuts.command', group: 'shortcuts', label: '命令面板', description: '打开命令面板，可搜设置项、课堂纪要、实验台等；设置项说明文字也可被搜到。', wiredTo: 'shortcuts.command', defaultVisible: true },

  /* ——— 提示词（prompts）——— */
  { id: 'prompts.answerStyle', group: 'prompts', label: '回答风格', description: '回答的默认组织方式（分步讲解 / 直接给结论 / 苏格拉底式提问）；会拼进每次请求的提示词。', wiredTo: 'prompts.answerStyle', defaultVisible: true },
  { id: 'prompts.answerLength', group: 'prompts', label: '长度', description: '回答详略；课堂投屏建议「简短」，否则一屏放不下要滚动。', wiredTo: 'answerStyle', defaultVisible: true },
  { id: 'prompts.answerTone', group: 'prompts', label: '语气', description: '回答语气（严谨 / 亲和 / 鼓励）；只影响措辞，不影响解题内容。', wiredTo: 'answerStyle', defaultVisible: true },
  { id: 'prompts.templateLibrary', group: 'prompts', label: '提示词模板库', description: '本机保存的模板列表；可新建、编辑、删除，模板不会上传云端。', wiredTo: 'promptTemplates', defaultVisible: true },
  { id: 'prompts.templateName', group: 'prompts', label: '名称', description: '当前模板的名称；同名会覆盖，建议按「学科 + 用途」命名。', wiredTo: 'promptTemplates', defaultVisible: true },
  { id: 'prompts.templateContent', group: 'prompts', label: '内容', description: '当前模板正文，支持 {题目} {学科} 等变量；保存后立即用于后续请求。', wiredTo: 'promptTemplates', defaultVisible: true },
  { id: 'prompts.gallery', group: 'prompts', label: '模板广场', description: '浏览并一键载入内置模板；载入后仍可在本机继续编辑，不覆盖已有同名模板前会提示。', wiredTo: 'action:templateGallery', defaultVisible: true },

  /* ——— 备份（backup）——— */
  { id: 'backup.enabled', group: 'backup', label: '启用自动备份', description: '默认开启。在空闲时按间隔自动备份本机设置与会话；公用机房建议保持开启。', wiredTo: 'autoBackup', defaultVisible: true },
  { id: 'backup.interval', group: 'backup', label: '备份间隔', description: '两次自动备份之间的分钟数（5–1440）；太短会增加磁盘写入，一体机建议 60 分钟。', wiredTo: 'autoBackup', defaultVisible: true },
  { id: 'backup.keep', group: 'backup', label: '保留份数', description: '最多保留几份自动备份（1–50），超出后删最旧的；磁盘小的机器建议 5 份。', wiredTo: 'autoBackup', defaultVisible: true },
  { id: 'backup.restore', group: 'backup', label: '恢复历史备份', description: '先预览备份内容（时间 / 大小 / 条数）再确认覆盖；覆盖后无法撤销，请先看预览。', wiredTo: 'action:restoreBackup', defaultVisible: true },

  /* ——— 关于（about）——— */
  { id: 'about.dataDir', group: 'about', label: '数据目录', description: '本机设置、会话、回执与备份的存放位置；导出诊断包或迁移机器时从这里取。', wiredTo: 'action:openDataDir', defaultVisible: true },
];

/** label → 描述项索引。同名 label（九科等）会收敛成数组，取第一条的描述即可 */
const BY_LABEL: Map<string, SettingDescriptor[]> = new Map();
for (const d of SETTINGS_REGISTRY) {
  const list = BY_LABEL.get(d.label) ?? [];
  list.push(d);
  BY_LABEL.set(d.label, list);
}

/** id → 描述项索引 */
const BY_ID: Map<string, SettingDescriptor> = new Map(SETTINGS_REGISTRY.map((d) => [d.id, d]));

/**
 * 控件按可见 label 拿描述与 id。
 *
 * `SliderField` 之类会把当前值拼进 label（「球大小（56）」），所以先做一次去括号归一化；
 * 仍然匹配不上时返回 null，由调用方保持原样（不硬塞错误说明）。
 */
export function settingByLabel(rawLabel: string): SettingDescriptor | null {
  const key = String(rawLabel ?? '').replace(/（[^）]*）\s*$/, '').trim();
  const list = BY_LABEL.get(key) ?? BY_LABEL.get(String(rawLabel ?? '').trim());
  return list?.[0] ?? null;
}

/**
 * label 唯一对应一条登记项时返回它的 id，供通用控件自动挂 `data-setting-id`。
 * 九科那种同名 label 返回 undefined —— 挂错 id 比不挂更糟，交给调用方显式传。
 */
export function uniqueSettingIdByLabel(rawLabel: string): string | undefined {
  const key = String(rawLabel ?? '').replace(/（[^）]*）\s*$/, '').trim();
  const list = BY_LABEL.get(key) ?? BY_LABEL.get(String(rawLabel ?? '').trim());
  return list?.length === 1 ? list[0].id : undefined;
}

/** 按稳定 id 取描述项（运行时描述注入、搜索命中、审计脚本共用） */
export function settingById(id: string): SettingDescriptor | null {
  return BY_ID.get(id) ?? null;
}

/** 全表按分组归类，供设置页页头与搜索使用 */
export function settingsOfGroup(group: string): SettingDescriptor[] {
  return SETTINGS_REGISTRY.filter((d) => d.group === group);
}
