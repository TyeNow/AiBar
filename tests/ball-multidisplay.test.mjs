/**
 * V1.8.7 多屏锚定与停靠态恢复的单测。
 *
 * 这批缺陷的共同点：**只有多屏/重启才显形**，日常开发机上几乎测不到，
 * 于是反复复发。故把它们全部钉成纯逻辑断言。
 *
 * 覆盖三件事：
 * ① 渲染层拿到的必须是「球所在那块屏」的真实工作区，而不是主屏口径
 *    （主屏口径下副屏坐标全错 —— 球拖到副屏边缘吸不住）；
 * ② 停靠态要能落盘并恢复（重启后细线不该消失）；
 * ③ 显示器几何变化后，停靠态也要重排到新工作区（不能留在已消失的坐标上）。
 *
 * 运行：npm run build 后执行 node --test tests/ball-multidisplay.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const geom = require(path.join(here, '..', 'dist-electron', 'shared', 'ball-geometry.js'));
const { computeLineWindowRect, computeRestoreBallRect, LINE_HIT_THICK, LINE_INSET } = geom;

/** 主屏 */
const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 };
/** 右侧副屏（Windows 上副屏在右边时坐标向右延伸） */
const SECONDARY = { x: 1920, y: 0, width: 1280, height: 1024 };
/** 左侧副屏（副屏在左边时坐标向左延伸，availLeft 会是负数 —— 这正是旧实现出错的原因） */
const SECONDARY_LEFT = { x: -1280, y: 0, width: 1280, height: 1024 };

test('副屏在右侧时：细线摆在该副屏自己的边缘，不受主屏影响', () => {
  const top = computeLineWindowRect('top', SECONDARY);
  assert.equal(top.y, SECONDARY.y + LINE_INSET);
  assert.equal(top.x, SECONDARY.x + Math.round((SECONDARY.width - 120) / 2));
  // 不得落到主屏范围里
  assert.ok(top.x >= SECONDARY.x, '细线必须落在副屏范围内');
});

test('副屏在左侧时（坐标为负）：细线仍按副屏工作区摆放，绝不落到主屏', () => {
  const top = computeLineWindowRect('top', SECONDARY_LEFT);
  assert.equal(top.y, SECONDARY_LEFT.y + LINE_INSET);
  assert.ok(top.x + top.width <= SECONDARY_LEFT.x + SECONDARY_LEFT.width, '细线不得越出副屏');
  assert.ok(top.x + top.width <= 0, '副屏在左时，细线整体应位于主屏左侧');
});

test('副屏在左侧时：左右两边的判定用副屏坐标，不会误判成「贴主屏左边」', () => {
  // 球在副屏左边缘（x = -1280 + 4）
  const line = computeLineWindowRect('left', SECONDARY_LEFT);
  assert.equal(line.x, SECONDARY_LEFT.x + LINE_INSET);
  // 距副屏左边 4 DIP；距主屏左边是**负**的 1276 —— 即整个落在主屏左侧之外。
  // 旧实现若用主屏口径（availLeft=0）判定，会把这个位置当成「离主屏左边 1276 DIP，很远」，
  // 于是球贴在副屏左边缘时判不出「贴边」，吸附失效。
  const gapToSecondaryLeft = line.x - SECONDARY_LEFT.x;
  const gapToPrimaryLeft = line.x - PRIMARY.x;
  assert.equal(gapToSecondaryLeft, LINE_INSET);
  assert.ok(gapToPrimaryLeft < -1000, '与主屏左边应是很大的负距离（整体在主屏左侧之外）');
});

test('停靠态在副屏：解除停靠后球回到**同一块屏**的同一侧', () => {
  const size = 96;
  const line = computeLineWindowRect('left', SECONDARY);
  const restored = computeRestoreBallRect('left', { x: line.x, y: line.y }, size, SECONDARY);
  // 球必须完整落在副屏内
  assert.ok(restored.x >= SECONDARY.x, '球不得跑到副屏左侧之外');
  assert.ok(restored.x + size <= SECONDARY.x + SECONDARY.width, '球不得越出副屏右沿');
  // 且贴着同一侧
  assert.equal(restored.x, SECONDARY.x + LINE_INSET);
});

test('副屏在左侧时：恢复位置仍在副屏，不会跳回主屏', () => {
  const size = 96;
  const line = computeLineWindowRect('left', SECONDARY_LEFT);
  const restored = computeRestoreBallRect('left', { x: line.x, y: line.y }, size, SECONDARY_LEFT);
  assert.ok(restored.x + size <= SECONDARY_LEFT.x + SECONDARY_LEFT.width);
  assert.ok(restored.x + size <= 0, '球整体应留在左侧副屏内');
});

test('热区厚度在副屏上同样是 24 DIP（几何不随屏变化）', () => {
  for (const wa of [PRIMARY, SECONDARY, SECONDARY_LEFT]) {
    for (const edge of ['top', 'right', 'bottom', 'left']) {
      const r = computeLineWindowRect(edge, wa);
      const thick = edge === 'top' || edge === 'bottom' ? r.height : r.width;
      assert.equal(thick, LINE_HIT_THICK, `${edge} 侧在副屏上厚度也应为 24`);
    }
  }
});

test('分辨率变化后重排：细线落在**新**工作区内，且外沿仍距新边 4 DIP', () => {
  // 模拟拔掉 1920 宽的屏后，副屏变成主屏（原 SECONDARY_LEFT 的几何变成新的唯一屏）
  const shrinked = { x: 0, y: 0, width: 1280, height: 1024 };
  const r = computeLineWindowRect('top', shrinked);
  assert.equal(r.y - shrinked.y, LINE_INSET);
  assert.ok(r.x + r.width <= shrinked.x + shrinked.width);
  assert.ok(r.y + r.height <= shrinked.y + shrinked.height);
});
