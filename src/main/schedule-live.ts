/**
 * V1.12 课表实时重读（主进程）——**每次重算都重读一遍 ClassIsland 档案**。
 *
 * 为什么要有这个文件：
 * `schedule-service.ts` 刻意不 import fs / electron（它要能被 `node --test` 直接指着
 * 编译产物跑单测）。所以「真正去磁盘上读档案」这件事单独住在这里，主进程把它作为
 * 一个**可注入的读取器**塞给 ScheduleService：
 *
 * ```ts
 * new ScheduleService(() => store.getSettings(), createLiveScheduleReader(() => dir));
 * ```
 *
 * 读的是什么、按什么口径读（逐条都对齐 ClassIsland 的真实语义，不是猜的）：
 * - **档案位置**：`Settings.classIslandDirPath`（设置页里老师填的目录）。
 *   便携版填解压目录本身（`D:\ClassIsland`）或它下面的 `data` 文件夹都行——
 *   `resolveProfilesDir` 两种都认（先找 `<dir>\Profiles`，再找 `<dir>\Data\Profiles`、
 *   `<dir>\data\Profiles`）。
 * - **档案文件**：Profiles 目录下**修改时间最新**的那份（老师最近保存的那份才是当前在用的），
 *   与 `readClassIsland` 的既有口径一致。
 * - **周次**：每次都按**当天日期**重新算（`makeWeekResolution` + ClassIsland 的
 *   `Settings.json` 里的 `SingleWeekStartTime` / 轮换偏移）。这样跨周之后轮换判定不会停在旧周次。
 * - **今天的调课**：**必须**开 `honorOrderedSchedules`（`OrderedSchedules` 里键=今天日期的
 *   条目所指向的那份课表要顶替常规课表）。不开的话，ClassIsland 里改了课 / 临时调了课，
 *   AiBAR 看到的还是老样子——那正是本次要修的缺陷。
 *
 * 纪律：**绝不抛异常**。读不到（目录没填 / 文件被删 / JSON 坏 / ClassIsland 正忙）
 * 一律返回 null，由调用方回落到导入快照。
 */
import fs from 'node:fs';
import type { ScheduleLesson } from '../shared/types';
import { parseProfileDetailed, toScheduleLessons } from './classisland-parse';
import { resolveProfilesDir, profileFilesDetailed } from './classisland-paths';
import { loadSettingsFor } from './classisland-settings';
import { makeWeekResolution } from './classisland-week';
import type { LiveScheduleRead, LiveScheduleReader } from './schedule-service';

/** 单份档案最多读多少字节：防止误选一个巨大的无关文件把主进程拖住 */
const MAX_PROFILE_BYTES = 32 * 1024 * 1024;

/**
 * 读一个目录里的 ClassIsland 档案 → 今天的课表来源。
 *
 * @param dir ClassIsland 数据目录（老师填的那个；留空则读不到）
 * @param now 「现在」——决定周次与「今天是谁」
 */
export function readLiveSchedule(dir: string, now: Date): LiveScheduleRead | null {
  const dirPath = (dir ?? '').trim();
  if (!dirPath) return null;

  const profilesDir = resolveProfilesDir(dirPath);
  if (!profilesDir) return null;

  const infos = profileFilesDetailed(profilesDir);
  if (infos.length === 0) return null;

  /* ---------- 周次：每次都按当天日期重新算（跨周不滞留） ---------- */
  const settings = loadSettingsFor(profilesDir, [dirPath]);
  const week = makeWeekResolution({
    date: now,
    start: settings.weekStart,
    offsets: settings.offsets,
    maxCycle: settings.maxCycle,
  });

  /**
   * ---------- 逐份档案解析：取**第一份读得出来的** ----------
   *
   * `infos` 已按 mtime 倒序（见 `profileFilesDetailed`），第一份就是「老师最近改过的那份」，
   * 也就是他当前在用的课表。
   *
   * ⚠️ 不能加「且这份有课」的条件（V1.0.0-alpha 发售前审查查出的阻塞缺陷）：
   * 老师建多份档案是受支持场景（「高一(3)班」「高二(1)班」各一份）。若最新那份**本周开轮空**
   * （单双周/多周轮换的空白周，这正是实时重读要支持的能力）、或在 ClassIsland 里被停用、
   * 或已超大小上限被跳过，加了这个条件就会继续往下翻，**用旧档案（另一个班）的课表顶替** ——
   * 于是课表面板显示另一个班的课，兜底还把那个班的科目喂给主动模式
   * （老师上高二物理，球却按「数学」出图解），而且全程零提示。
   *
   * 现在：**只要读得出就用它**；「读到但这周没课」= 今天真的没课（返回空课表），
   * 不是「换一份档案试试」。只有读不出来（坏 JSON / 非对象 / 无课表）才继续下一份。
   */
  for (const info of infos) {
    let text = '';
    try {
      const stat = fs.statSync(info.file);
      if (!stat.isFile() || stat.size > MAX_PROFILE_BYTES) continue;
      text = fs.readFileSync(info.file, 'utf8');
    } catch {
      // 单份档案读不动就跳过：绝不因为一份坏文件整批失败（ClassIsland 正忙时正是这样）
      continue;
    }
    const parsed = parseProfileDetailed(text, {
      week,
      referenceDate: now,
      // 今天的调课必须生效，否则「ClassIsland 改了课 AiBAR 不知道」这个缺陷还在
      honorOrderedSchedules: true,
    });
    if (parsed.ok) {
      return toLiveRead(parsed, info.name);
    }
  }

  /*
   * 走到这里 = 所有档案都**读不出来**（损坏 / 非对象 / 没有课表结构）。
   * 这是「读不到档案」，交给上层回落到导入快照并给出 liveError 提示 ——
   * 与「读到了、但这周没课」是两件事，后者在上面的 `parsed.ok` 分支就返回了。
   */
  return null;
}

/**
 * ParsedProfile → LiveScheduleRead（整周节次 + 今天调课 / 轮换的事实）
 *
 * @param profileName 这份课表来自哪个档案文件 —— 拼进 reason，让老师/排查者能看出
 *   「用的是哪一份档案」。多档案场景下不写这一句，出问题时无从判断用的是哪个班的课表。
 */
function toLiveRead(
  parsed: ReturnType<typeof parseProfileDetailed>,
  profileName: string,
): LiveScheduleRead {
  const lessons: ScheduleLesson[] = toScheduleLessons(parsed.lessons);
  const from = profileName ? `（档案 ${profileName}）` : '';
  return {
    lessons,
    adjustedToday: parsed.adjustedToday,
    hasRotation: parsed.hasRotation,
    tempPlanDetected: parsed.tempPlanDetected,
    reason: parsed.ok
      ? `从 ClassIsland 读到 ${lessons.length} 节${parsed.adjustedToday ? '（含今天的调课）' : ''}${from}`
      : parsed.errorText || '读不到 ClassIsland 课表',
  };
}

/**
 * 造一个「每次重算都重读」的读取器。
 *
 * @param getDir 取当前的 ClassIsland 目录（每次调用都现取——老师随时可能在设置里改）
 */
export function createLiveScheduleReader(getDir: () => string): LiveScheduleReader {
  return (now: Date): LiveScheduleRead | null => {
    try {
      return readLiveSchedule(getDir(), now);
    } catch (err) {
      console.warn('[schedule] 读取 ClassIsland 课表失败，回落到已导入的课表：', err);
      return null;
    }
  };
}
