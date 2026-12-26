/**
 * 设置页分组共享类型（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出）。
 * 这些定义此前都在 SettingsWindow.tsx 顶部，拆分后由各分组文件共用，字段与语义一字未改。
 */
import type { AiBarEventMap, Settings } from '../../../shared/types';

/**
 * 设置页分组键（导航与内容分叉共用）。
 *
 * 决策 #48：`'stats'` 已下线——「统计」这一整组从导航里删掉。
 * 决策 #56：原先接在「关于」页上的用量小字也删了，于是「用量 / 次数」这两个搜索关键词
 * 一并下架（它们是为「统计」分组迁移而加的，指向的页面已经没有用量信息了）。
 * 键从联合类型里一并删除，是为了让漏删的内容渲染分支在 typecheck 阶段直接报错。
 */
export type Group =
  | 'general'
  | 'courseware'
  | 'shortcuts'
  | 'model'
  | 'appearance'
  | 'personal'
  | 'classisland'
  | 'ball'
  | 'prompts'
  | 'backup'
  | 'about';

/** 侧边导航分区（V1.6）：分组标题清晰、当前项高亮明显；分组变多时导航区可滚动，480 窄窗不溢出 */
export interface NavSection {
  title: string;
  items: Array<{
    key: Group;
    label: string;
    keywords?: string[];
    /** Vbeta：这一页管什么、什么时候该来。渲染在设置页右侧页头，不再让老师靠猜 */
    summary?: string;
  }>;
}

/**
 * Vbeta 重型重整：类目按「老师第一次装机 → 上课 → 调手感 → 维护」的真实动线重排，
 * 每项补一句 `summary` 说明「这页管什么、什么时候该来」，渲染在右侧页头。
 *
 * 三点具体变化：
 * 1. 「模型与 API」提到**第一位**：新机器装完第一件事就是配 Key / 登录云端网关，
 *    之前压在「通用」后面，老师会先翻一堆看不懂的开关；
 * 2. 「悬浮球」提到「个性化」之前：一体机拖动手感、球大小、隐藏规则是同一类问题，
 *    连着放才不用在两页之间来回跳；
 * 3. 「其它」改名「账号与维护」并补齐关键词：更新、隐私、数据目录、版本都在这里，
 *    「其它」这个词等于告诉老师「这里没东西」。
 *
 * keywords 供顶部搜索框命中；Vbeta 起搜索还会匹配每个设置项的说明文字（见 SettingsWindow）。
 */
export const NAV_SECTIONS: NavSection[] = [
  {
    title: '常用',
    items: [
      {
        key: 'model', label: '模型与 API',
        keywords: ['api', 'key', 'deepseek', 'qwen', '视觉', '语音', '预设', '登录', '网关'],
        summary: '新机器装完先来这里：登录云端网关，或填自己的 API Key。云端网关排在最前面，登录后无需在终端保存 Key。下面几项分别管主聊天模型、图解、语音和文生图。',
      },
      {
        key: 'general', label: '通用',
        keywords: ['开机', '自启', '语言', '脱敏', 'ocr,识图,读字', '实验台', '隐私', '社区'],
        summary: '开机行为、悬浮球停靠、实验台兜底，以及隐私与社区三个开关都在这里。隐私相关项默认全部关闭，开启前请看清每项说明里写了会上传什么。',
      },
      {
        key: 'prompts', label: '提示词',
        keywords: ['prompt', '模板', '变量', '风格', '语气', '长度'],
        summary: '决定 AI 怎么讲：风格、详略、语气和模板。课堂投屏建议选简短，否则一屏放不下；模板只存本机，不会上传。',
      },
    ],
  },
  {
    title: '课堂',
    items: [
      {
        key: 'classisland', label: '课堂模式',
        keywords: ['课表', 'classisland', '科目', '主动', '备课', '调试'],
        summary: '按 ClassIsland 课表自动进入上课状态：课前询问、每科触发源、放映检测、调试模式。主动模式不触发时先来这页看「调试模式」。',
      },
      /*
       * Valpha-fix7（老师要求「把设置里面的『课件』移到课堂选项卡下面」）：
       * 「课件」从「常用」末尾挪到「课堂」里，紧跟「课堂模式」。
       * 「课堂」分区在导航里默认展开，老师第一屏依旧看得到，没有多一次点击。
       */
      {
        key: 'courseware', label: '课件',
        keywords: ['课件', 'ppt', '改写', '幅度', '小改', '大改', '高亮', '档位', '回执'],
        summary: '九个学科各自的 PPT 改写幅度（0–5 档）、是否静默改写、是否高亮改动处。涉及公式、年代、人名的科目建议低档；改错了去「打开改写回执文件夹」查。',
      },
      {
        key: 'backup', label: '备份',
        keywords: ['回滚', '时间轴', '自动备份', '空闲', '恢复', '预览'],
        summary: '自动备份默认开启，空闲时每小时一份、保留 5 份。恢复前一定先看预览：确认覆盖后无法撤销。',
      },
    ],
  },
  {
    title: '外观与交互',
    items: [
      {
        key: 'appearance', label: '外观',
        keywords: ['主题', '深色', '浅色', '配色', '字号', '高对比', '壁纸'],
        summary: '深浅色、配色、字号与高对比度。投影仪泛白或后排看不清时，先调「字号缩放」和「高对比度模式」。',
      },
      {
        key: 'ball', label: '悬浮球',
        keywords: ['球', '大小', '透明度', '材质', '触控', '拖动', '隐藏'],
        summary: '球的大小、材质、透明度与自动隐藏规则。一体机不好点就把球调大、关掉呼吸动画；上课被误拖走请开「主动模式禁用拖动」。',
      },
      {
        key: 'personal', label: '个性化',
        keywords: ['名字', '助手', 'ocr,识图,读字', '语音播报', '只读'],
        summary: '助手称呼、语音播报、截图读字、脱敏与课堂只读模式。公用机房建议开「敏感信息脱敏」和「课堂只读模式」。',
      },
      {
        key: 'shortcuts', label: '快捷键',
        keywords: ['按键', 'alt', '组合键', '录制'],
        summary: '四个全局快捷键：实况窗、截图提问、快问快答、命令面板。必须带 Ctrl/Alt/Shift 修饰键，裸键会被拒绝，避免劫持其它软件。',
      },
    ],
  },
  {
    title: '账号与维护',
    items: [
      {
        key: 'about', label: '关于',
        keywords: ['版本', '更新', '检查更新', '数据目录', '诊断', '账号'],
        summary: '版本号、检查更新与下载、本机数据目录。更新包会依次从 Gitee → GitHub → 官网取，每个源都单独校验 SHA-256；下载完只放到文件夹，不会静默安装。',
      },
    ],
  },
];

/**
 * 默认展开展示的分区（V1.8.5 导航折叠）。
 *
 * 除这些之外的分区默认收起，免得 10 项一次铺满、老师一眼找不到重点。
 *
 * Valpha-fix7：「课堂」也进这一组 —— 因为「课件」被移到了这一分区，
 * 若它还默认收起，「课件」就从"第一屏可见"退化成"要点两下才看得到"，
 * 等于把 N05 修过的缺陷又装回去。默认展开的代价只是导航多两行，可以接受。
 */
const PINNED_SECTION_TITLES: ReadonlySet<string> = new Set(['常用', '课堂']);

/** 兼容旧读点：单个「始终展开」的分区标题（= 列表里的第一个） */
export const PINNED_SECTION_TITLE = '常用';

/** 该分区是否默认展开 */
export function isSectionPinned(title: string): boolean {
  return PINNED_SECTION_TITLES.has(title);
}

/**
 * 导航里真实存在的分组键 → 自身的映射。
 * 由 NAV_SECTIONS 展开而不是再抄一份白名单：导航加了新分组，深链校验自动跟着生效。
 */
const NAV_GROUP_BY_KEY: Map<string, Group> = new Map(
  NAV_SECTIONS.flatMap((sec) => sec.items.map((it) => [it.key, it.key] as const)),
);

/**
 * 把外部送进来的分组键收敛成合法分组（深链 `show-settings.group` 用的是宽松字符串）。
 *
 * 只认 NAV_SECTIONS 里真实存在的键，非法值 / 空值一律回落到「通用」：
 * 主进程传什么都点不出白屏，也不需要在 shared/types 的契约层再维护一份分组白名单。
 */
export function normalizeGroup(raw: string | null | undefined): Group {
  const key = typeof raw === 'string' ? raw.trim() : '';
  return (key && NAV_GROUP_BY_KEY.get(key)) || 'general';
}

/** 主进程广播的备份状态（手动 auto=false / 自动 auto=true），用于设置页展示自动备份进度与结果 */
export type BackupStatusPayload = AiBarEventMap['aibar:backup:status'];

/**
 * 分组组件统一 props（8 个分组共用这份签名：通用 / 快捷键 / 模型与 API / 外观 /
 * 个性化 / 课堂模式 / 悬浮球 / 提示词；关于与备份各有自己的 props）。
 * `set` 即 useSettingsStore 的乐观写回：持久化 + 广播主题 + 快捷键热绑。
 */
export interface GroupProps {
  s: Settings;
  set: (p: Partial<Settings> | ((prev: Settings) => Partial<Settings>)) => Promise<void>;
  /** V1.8.2：分组内可请求壳层切换到另一个分组（如设置首页一键跳「模型与 API」） */
  onNavigate?: (g: Group) => void;
}
