/**
 * 设置页控件总表（N18：可见性审计的**单一事实源**）。
 *
 * ## 这张表解决什么问题
 *
 * 上一轮 24 项里 13 项标了 DONE，用户装完却说「没加上」「没有这个开关」——
 * 代码里确实写了，但控件没被画进任何分组（或写进了只在某种状态下才渲染的分支）。
 * 纯函数测试抓不到这种事：它测的是数据，不是「页面上有没有这一行」。
 *
 * 所以把「设置页**应该**有哪些控件」集中成一张可被脚本读取的表：
 * `scripts/audit-visibility.cjs` 拿它的 id 集合去和
 * ① `docs/ui-inventory.json`（给产品/验收看的那份清单）、
 * ② `SettingsWindow.tsx` + `settings/**` 的真实 JSX
 * 做三方比对。任何一边少一条，脚本就以非 0 退出码报红。
 *
 * ## 登记口径（宁少勿错）
 *
 * - **每条都必须写成字面量**（`id: '...'` / `label: '...'`），不要用 `.map()` 批量生成：
 *   审计脚本是用正则从这份源码里抽 id 的，生成出来的条目脚本读不到，
 *   于是「表里有、脚本看不见」= 白登记。
 * - `label` 与源码里的中文文案**逐字一致**（审计在找不到 `data-setting-id` 时按子串匹配源码）。
 * - 九科这种「同一控件复制九行」的情况，`label` 只用科目名（页面上真实可见的那两个字），
 *   具体是哪个科目的哪一项，靠 HTML 上的 `data-setting-id` 精确定位。
 * - `defaultVisible` 指「默认配置下、不展开任何折叠就能看到」：
 *   收在「高级设置」里的三项一律 `false`（温度 / 翻译目标语言 / 润色风格）。
 * - `group` 用导航分组键（与 `settings/types.ts` 的 `Group` 同名）。
 */

export interface SettingDescriptor {
  /** 稳定英文 id（不随文案变；点分命名，供脚本与验收单引用） */
  id: string;
  /** 所属导航分组键 */
  group: string;
  /** 页面上可见的文案（与 JSX 字面量逐字一致） */
  label: string;
  /** 默认配置、不开折叠时是否直接可见 */
  defaultVisible: boolean;
}

export const SETTINGS_REGISTRY: SettingDescriptor[] = [
  /* ——— 通用（general）——— */
  { id: 'general.autoStart', group: 'general', label: '开机自启动', defaultVisible: true },
  { id: 'general.closeToTray', group: 'general', label: '关闭最小化到托盘', defaultVisible: true },
  { id: 'general.clearHistoryOnQuit', group: 'general', label: '退出时清空历史', defaultVisible: true },
  { id: 'general.dockToLine', group: 'general', label: '停靠为细线', defaultVisible: true },
  { id: 'general.dockAutoHide', group: 'general', label: '细线自动隐藏', defaultVisible: true },
  { id: 'general.ballAlwaysVisible', group: 'general', label: '始终显示悬浮球', defaultVisible: true },
  /* fix4：实况窗任务栏可见性（控制的是实况窗，不是悬浮球） */
  { id: 'general.liveShowInTaskbar', group: 'general', label: '实况窗显示在任务栏', defaultVisible: true },
  /* Valpha-fix5：3D 可互动实验台（默认实验选择 + 设置页直接打开按钮） */
  { id: 'general.labDefaultExperiment', group: 'general', label: '内置兜底实验', defaultVisible: true },
  { id: 'general.labAutoAi', group: 'general', label: '点球时按屏幕题目自动生成实验', defaultVisible: true },
  { id: 'general.openLab', group: 'general', label: '打开 3D 可互动实验台', defaultVisible: true },
  { id: 'general.runPriority', group: 'general', label: '运行优先级', defaultVisible: true },

  /* ——— N05 课件：九科改动幅度（courseware）———
   *
   * Valpha-fix7：这一组从「常用」分区末尾挪到「课堂」分区（老师要求「把课件移到课堂选项卡下面」）。
   * group 字段仍是 'courseware'（它是**分组键**，与导航分区是两个概念）——
   * 导航里放在哪个分区由 types.ts 的 NAV_SECTIONS 决定，这里只管"这一项属于哪一页"。
   */
  { id: 'pptRewrite.lead', group: 'courseware', label: '改写确认口径（随静默设置变化）', defaultVisible: true },
  /* fix7：九科一起设的快捷按钮组（0–5 档一键铺开） */
  { id: 'pptRewrite.setAll', group: 'courseware', label: '九科一起设', defaultVisible: true },
  { id: 'pptRewrite.bySubject.chinese', group: 'courseware', label: '语文', defaultVisible: true },
  { id: 'pptRewrite.bySubject.math', group: 'courseware', label: '数学', defaultVisible: true },
  { id: 'pptRewrite.bySubject.english', group: 'courseware', label: '英语', defaultVisible: true },
  { id: 'pptRewrite.bySubject.physics', group: 'courseware', label: '物理', defaultVisible: true },
  { id: 'pptRewrite.bySubject.chemistry', group: 'courseware', label: '化学', defaultVisible: true },
  { id: 'pptRewrite.bySubject.biology', group: 'courseware', label: '生物', defaultVisible: true },
  { id: 'pptRewrite.bySubject.politics', group: 'courseware', label: '政治', defaultVisible: true },
  { id: 'pptRewrite.bySubject.history', group: 'courseware', label: '历史', defaultVisible: true },
  { id: 'pptRewrite.bySubject.geography', group: 'courseware', label: '地理', defaultVisible: true },
  /* N12：改写后高亮 */
  { id: 'pptRewrite.highlight', group: 'courseware', label: '改写后给改动处加深橙色高亮', defaultVisible: true },
  /* fix3：静默改写 / 球隐藏下改写 / 实时改写口径 */
  { id: 'pptRewrite.silent', group: 'courseware', label: '静默改写 PPT（跳过逐次确认）', defaultVisible: true },
  { id: 'pptRewrite.allowWhenBallHidden', group: 'courseware', label: '球隐藏时仍可改写', defaultVisible: true },
  { id: 'pptRewrite.realtime', group: 'courseware', label: '改写直接作用于原 pptx（放映锁定说明）', defaultVisible: true },
  /* N11：回执落盘后的可达入口（不登记就等于老师永远找不到存档） */
  { id: 'pptRewrite.receiptLog', group: 'courseware', label: '打开改写回执文件夹', defaultVisible: true },

  /* ——— 悬浮球（ball）——— */
  { id: 'ball.style', group: 'ball', label: '球造型', defaultVisible: true },
  { id: 'ball.material', group: 'ball', label: '球体材质', defaultVisible: true },
  { id: 'ball.size', group: 'ball', label: '球大小', defaultVisible: true },
  { id: 'ball.opacity', group: 'ball', label: '不透明度', defaultVisible: true },
  { id: 'ball.breathe', group: 'ball', label: '呼吸动画', defaultVisible: true },
  /* N06：隐藏球的两条独立规则 */
  { id: 'hideRules.duringClass', group: 'ball', label: '上课时自动隐藏球', defaultVisible: true },
  { id: 'hideRules.programs', group: 'ball', label: '运行时隐藏球的程序', defaultVisible: true },

  /* ——— 课堂模式 / 主动模式（classisland）——— */
  { id: 'activeMode.enabled', group: 'classisland', label: '主动模式', defaultVisible: true },
  /* fix3：课前提醒开关（关掉即取消课前协议弹窗） */
  { id: 'preclassConsent.enabled', group: 'classisland', label: '课前 2 分钟提醒（可取消）', defaultVisible: true },
  /* Valpha-fix7：拒绝后下一节继续弹 + 清除当前所有弹窗记忆 */
  { id: 'preclassConsent.askAgainNextLesson', group: 'classisland', label: '点拒绝后，下一节课继续弹', defaultVisible: true },
  { id: 'preclassConsent.clearMemory', group: 'classisland', label: '清除当前所有弹窗记忆', defaultVisible: true },
  /* Valpha-fix7：调试模式（无视课表，读到 PPT 就启动主动模式） */
  { id: 'debugMode.enabled', group: 'classisland', label: '调试模式：无视 ClassIsland 课表，读到 PPT 就启动主动模式', defaultVisible: true },
  { id: 'debugMode.includeWhiteboard', group: 'classisland', label: '连同希沃白板 / 视频展台一起放宽', defaultVisible: false },
  { id: 'debugMode.notice', group: 'classisland', label: '调试模式已开启。当前不依赖课表：只要 PPT 在放映，主动模式就会工作。', defaultVisible: false },
  { id: 'activeMode.classIslandCompat', group: 'classisland', label: 'classisland 兼容模式', defaultVisible: true },
  { id: 'activeMode.detectBoard', group: 'classisland', label: '检测 PPT / 希沃白板 / 视频展台', defaultVisible: true },
  { id: 'activeMode.pptAuthorized', group: 'classisland', label: '已授权修改教师 PPT', defaultVisible: true },
  { id: 'activeMode.disableDrag', group: 'classisland', label: '主动模式禁用拖动', defaultVisible: true },
  { id: 'activeMode.quietInClass', group: 'classisland', label: '上课时让悬浮球安静', defaultVisible: true },
  { id: 'classisland.mainSubjects', group: 'classisland', label: '主科（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.selectAll', group: 'classisland', label: '全选三源（应用到所有科目）', defaultVisible: true },
  /*
   * N07：每科触发方式（多选）。
   * 九行共用同一句小节标题，页面上真正区分它们的是科目名 + 三个勾选项；
   * 审计靠行上的 `data-setting-id="activeSubjectTriggers.<科目>"` 精确定位，
   * 所以这里 label 写「每节课触发方式（可多选）」这一句真实可见的标题即可。
   */
  { id: 'activeSubjectTriggers.chinese', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.math', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.english', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.physics', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.chemistry', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.biology', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.politics', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.history', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'activeSubjectTriggers.geography', group: 'classisland', label: '每节课触发方式（可多选）', defaultVisible: true },
  { id: 'classisland.dir', group: 'classisland', label: 'ClassIsland 目录（留空＝自动找）', defaultVisible: true },

  /* ——— 模型与 API（model）——— */
  { id: 'model.baseUrl', group: 'model', label: '接口地址', defaultVisible: true },
  { id: 'model.apiKey', group: 'model', label: 'API Key', defaultVisible: true },
  { id: 'model.model', group: 'model', label: '模型', defaultVisible: true },
  { id: 'model.testConnection', group: 'model', label: '测试连接', defaultVisible: true },
  { id: 'model.temperature', group: 'model', label: '温度', defaultVisible: false },
  { id: 'model.translateTargetLang', group: 'model', label: '翻译目标语言', defaultVisible: false },
  { id: 'model.polishStyle', group: 'model', label: '润色风格', defaultVisible: false },
  { id: 'model.ttsEnabled', group: 'model', label: '启用听声', defaultVisible: true },
  /* fix4：图解 SVG 模型的独立 API Key / 接口地址 / 模型选择 */
  { id: 'model.diagramApi', group: 'model', label: '图解模型', defaultVisible: true },
  { id: 'model.imageGenEnabled', group: 'model', label: '启用图解生成图像', defaultVisible: true },
  { id: 'model.imageGenModel', group: 'model', label: '图解图像模型', defaultVisible: true },
  { id: 'model.imageGenSize', group: 'model', label: '图像尺寸', defaultVisible: true },

  /* ——— 外观（appearance）——— */
  { id: 'appearance.theme', group: 'appearance', label: '页面主题', defaultVisible: true },
  { id: 'appearance.palette', group: 'appearance', label: '主题配色', defaultVisible: true },
  { id: 'appearance.highContrast', group: 'appearance', label: '高对比度模式', defaultVisible: true },
  { id: 'appearance.fontScale', group: 'appearance', label: '字号缩放', defaultVisible: true },
  { id: 'appearance.themeSchedule', group: 'appearance', label: '定时切换深浅色', defaultVisible: true },
  { id: 'appearance.lightStart', group: 'appearance', label: '浅色时段', defaultVisible: true },
  { id: 'appearance.darkStart', group: 'appearance', label: '深色时段', defaultVisible: true },
  { id: 'appearance.wallpaper', group: 'appearance', label: '配套壁纸', defaultVisible: true },

  /* ——— 个性化（personal）——— */
  { id: 'personal.name', group: 'personal', label: '助手称呼', defaultVisible: true },
  { id: 'personal.tts', group: 'personal', label: '语音播报', defaultVisible: true },
  { id: 'personal.ocr', group: 'personal', label: '截图读字（模型识图）', defaultVisible: true },
  { id: 'personal.redact', group: 'personal', label: '敏感信息脱敏', defaultVisible: true },
  { id: 'personal.classroomMode', group: 'personal', label: '课堂只读模式', defaultVisible: true },

  /* ——— 快捷键（shortcuts）——— */
  { id: 'shortcuts.live', group: 'shortcuts', label: '打开实况窗', defaultVisible: true },
  { id: 'shortcuts.screenshot', group: 'shortcuts', label: '截图提问', defaultVisible: true },
  { id: 'shortcuts.quickAsk', group: 'shortcuts', label: '快问快答', defaultVisible: true },
  { id: 'shortcuts.command', group: 'shortcuts', label: '命令面板', defaultVisible: true },

  /* ——— 提示词（prompts）——— */
  { id: 'prompts.answerStyle', group: 'prompts', label: '回答风格', defaultVisible: true },
  { id: 'prompts.answerLength', group: 'prompts', label: '长度', defaultVisible: true },
  { id: 'prompts.answerTone', group: 'prompts', label: '语气', defaultVisible: true },
  { id: 'prompts.templateLibrary', group: 'prompts', label: '提示词模板库', defaultVisible: true },
  { id: 'prompts.templateName', group: 'prompts', label: '名称', defaultVisible: true },
  { id: 'prompts.templateContent', group: 'prompts', label: '内容', defaultVisible: true },
  { id: 'prompts.gallery', group: 'prompts', label: '模板广场', defaultVisible: true },

  /* ——— 备份（backup）——— */
  { id: 'backup.enabled', group: 'backup', label: '启用自动备份', defaultVisible: true },
  { id: 'backup.interval', group: 'backup', label: '备份间隔', defaultVisible: true },
  { id: 'backup.keep', group: 'backup', label: '保留份数', defaultVisible: true },
  { id: 'backup.restore', group: 'backup', label: '恢复历史备份', defaultVisible: true },

  /* ——— 关于（about）——— */
  { id: 'about.dataDir', group: 'about', label: '数据目录', defaultVisible: true },
];
