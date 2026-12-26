/**
 * V1.0.1 图解交互的纯逻辑单测。
 *
 * 这批规则以前散在 DiagramPanel.tsx 的 DOM 操作里，只能靠真机上手试：
 * 「滚轮放大后目标跑了」「拆完件零件跳位」「点回同一层恢复不了」「帧和步混在一起两帧叠着」。
 * 抽到 diagram-interaction.ts 后就能逐条钉死。
 *
 * DOM 用**手写最小 stub**（只实现 querySelectorAll / getAttribute / style.setProperty）：
 * 本来就是「DOM 进、DOM 出」的函数，不需要 jsdom，也就不会因为 jsdom 的布局缺失而误判。
 * 用 tests/helpers/dom.mjs 的 loadModule 只为拿到 sucrase 的 .ts 编译钩子（项目已有，不新增依赖）。
 *
 * 运行：node --test tests/diagram-interaction.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './helpers/dom.mjs';

const {
  collectFrames,
  applyFrameVisibility,
  collectLayers,
  applyLayerFocus,
  applyPartExplode,
  clampScale,
  zoomAt,
  MIN_SCALE,
  MAX_SCALE,
} = loadModule('src/renderer/components/diagram-interaction.ts');

/* ------------------------------------------------------------------ */
/* 最小 DOM stub                                                       */
/* ------------------------------------------------------------------ */

/**
 * 一个假元素：属性表 + 只记录 setProperty 的 style。
 * 刻意**不实现** transform / getBoundingClientRect —— 被测函数一旦用上它们就会直接抛错，
 * 正好守住「这层逻辑不碰布局」的约定。
 */
function stubEl(attrs = {}) {
  const props = new Map();
  return {
    attrs,
    style: {
      setProperty(name, value) {
        props.set(name, String(value));
      },
    },
    /** 断言用：某个内联属性的最终值 */
    css(name) {
      return props.get(name);
    },
    /** 断言用：这个元素被写过哪些内联属性 */
    written() {
      return [...props.keys()];
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
  };
}

/**
 * 假 root：按选择器查表。表里没有的选择器直接抛错 ——
 * 这同时是一条契约检查：被测函数只允许查它该查的那几个选择器。
 */
function stubRoot(map) {
  return {
    querySelectorAll(selector) {
      if (!Object.prototype.hasOwnProperty.call(map, selector)) {
        throw new Error(`未预期的选择器：${selector}（被测逻辑只应查询 ${Object.keys(map).join(' / ')}）`);
      }
      return map[selector];
    },
  };
}

/* ------------------------------------------------------------------ */
/* 1. 关键帧 data-frame                                                */
/* ------------------------------------------------------------------ */

test('collectFrames：排序去重，只认正整数', () => {
  const root = stubRoot({
    '[data-frame]': [
      stubEl({ 'data-frame': '3' }),
      stubEl({ 'data-frame': '1' }),
      stubEl({ 'data-frame': '2' }),
      stubEl({ 'data-frame': '2' }),
      stubEl({ 'data-frame': 'x' }),
      stubEl({ 'data-frame': '0' }),
      stubEl({ 'data-frame': '-4' }),
      stubEl({}),
    ],
  });
  assert.deepEqual(collectFrames(root), [1, 2, 3]);
});

test('collectFrames：没有帧时返回空数组', () => {
  assert.deepEqual(collectFrames(stubRoot({ '[data-frame]': [] })), []);
});

test('applyFrameVisibility：互斥显示 —— 当前帧 1，其余 0', () => {
  const el1 = stubEl({ 'data-frame': '1' });
  const el2 = stubEl({ 'data-frame': '2' });
  const el3 = stubEl({ 'data-frame': '3' });
  const root = stubRoot({ '[data-frame]': [el1, el2, el3] });

  applyFrameVisibility(root, 2);

  assert.equal(el1.css('opacity'), '0');
  assert.equal(el2.css('opacity'), '1');
  assert.equal(el3.css('opacity'), '0');
});

test('applyFrameVisibility：不是累积点亮（与 data-step 的关键区别）', () => {
  const el1 = stubEl({ 'data-frame': '1' });
  const el2 = stubEl({ 'data-frame': '2' });
  applyFrameVisibility(stubRoot({ '[data-frame]': [el1, el2] }), 2);
  // 若误把帧当步做（<= current 都亮），第 1 帧会留在画面上叠着
  assert.equal(el1.css('opacity'), '0');
});

test('applyFrameVisibility：带着过渡，讲台上不跳变', () => {
  const el = stubEl({ 'data-frame': '1' });
  applyFrameVisibility(stubRoot({ '[data-frame]': [el] }), 1);
  assert.match(el.css('transition') ?? '', /opacity/);
});

test('applyFrameVisibility：传入不存在的帧 → 全部隐藏（宁可空白也不叠帧）', () => {
  const el1 = stubEl({ 'data-frame': '1' });
  const el2 = stubEl({ 'data-frame': '2' });
  applyFrameVisibility(stubRoot({ '[data-frame]': [el1, el2] }), 9);
  assert.equal(el1.css('opacity'), '0');
  assert.equal(el2.css('opacity'), '0');
});

/* ------------------------------------------------------------------ */
/* 2. 图层 data-layer                                                  */
/* ------------------------------------------------------------------ */

test('collectLayers：按文档顺序、同 id 只留一次、缺 label 时用 id 兜底', () => {
  const root = stubRoot({
    '[data-layer]': [
      stubEl({ 'data-layer': 'G', 'data-label': '重力 G' }),
      stubEl({ 'data-layer': 'N', 'data-label': '支持力 N' }),
      stubEl({ 'data-layer': 'G', 'data-label': '另一个动作画的重力' }),
      stubEl({ 'data-layer': 'f' }),
    ],
  });
  assert.deepEqual(collectLayers(root), [
    { id: 'G', label: '重力 G' },
    { id: 'N', label: '支持力 N' },
    { id: 'f', label: 'f' },
  ]);
});

test('collectLayers：空 id 忽略（否则会生成一个点不中的 chip）', () => {
  const root = stubRoot({
    '[data-layer]': [stubEl({ 'data-layer': '  ' }), stubEl({})],
  });
  assert.deepEqual(collectLayers(root), []);
});

test('applyLayerFocus：选中层 1，其余压到 0.15', () => {
  const a = stubEl({ 'data-layer': 'A' });
  const b = stubEl({ 'data-layer': 'B' });
  const c = stubEl({ 'data-layer': 'C' });
  applyLayerFocus(stubRoot({ '[data-layer]': [a, b, c] }), 'B');
  assert.equal(a.css('opacity'), '0.15');
  assert.equal(b.css('opacity'), '1');
  assert.equal(c.css('opacity'), '0.15');
});

test('applyLayerFocus：activeId = null 时全部恢复 1（再点同一层要能回到全显示）', () => {
  const a = stubEl({ 'data-layer': 'A' });
  const b = stubEl({ 'data-layer': 'B' });
  applyLayerFocus(stubRoot({ '[data-layer]': [a, b] }), null);
  assert.equal(a.css('opacity'), '1');
  assert.equal(b.css('opacity'), '1');
});

/* ------------------------------------------------------------------ */
/* 3. 拆件 data-part                                                   */
/* ------------------------------------------------------------------ */

test('applyPartExplode：拆开时按 data-explode 平移（CSS translate）', () => {
  const part = stubEl({ 'data-part': '1', 'data-explode': '40,-30' });
  applyPartExplode(stubRoot({ '[data-part][data-explode]': [part] }), true);
  assert.equal(part.css('translate'), '40px -30px');
});

test('applyPartExplode：合起时显式写回 0（清成空值会让过渡失效）', () => {
  const part = stubEl({ 'data-part': '1', 'data-explode': '40,-30' });
  applyPartExplode(stubRoot({ '[data-part][data-explode]': [part] }), false);
  assert.equal(part.css('translate'), '0px 0px');
});

test('applyPartExplode：绝不写 transform —— 否则会覆盖部件自带的旋转/斜投影', () => {
  const part = stubEl({ 'data-part': '1', 'data-explode': '60,0' });
  applyPartExplode(stubRoot({ '[data-part][data-explode]': [part] }), true);
  assert.equal(part.css('transform'), undefined);
  assert.deepEqual(part.written(), ['translate']);
});

test('applyPartExplode：data-explode 非法 → 该件不动（不退化成 NaN 位移把图撕开）', () => {
  const part = stubEl({ 'data-part': '1', 'data-explode': '很远' });
  applyPartExplode(stubRoot({ '[data-part][data-explode]': [part] }), true);
  assert.equal(part.css('translate'), '0px 0px');
});

test('applyPartExplode：支持空格分隔的坐标', () => {
  const part = stubEl({ 'data-part': '2', 'data-explode': '-25 45' });
  applyPartExplode(stubRoot({ '[data-part][data-explode]': [part] }), true);
  assert.equal(part.css('translate'), '-25px 45px');
});

test('applyPartExplode：没有 data-explode 的分组不在查询范围内（不应被改）', () => {
  // 查询选择器是 [data-part][data-explode]，容器里只有 [data-part] 时列表为空
  const root = stubRoot({ '[data-part][data-explode]': [] });
  assert.doesNotThrow(() => applyPartExplode(root, true));
});

/* ------------------------------------------------------------------ */
/* 4. 缩放：clampScale + zoomAt                                        */
/* ------------------------------------------------------------------ */

test('clampScale：夹在 1~4', () => {
  assert.equal(clampScale(0.5), 1);
  assert.equal(clampScale(1), 1);
  assert.equal(clampScale(2.5), 2.5);
  assert.equal(clampScale(4), 4);
  assert.equal(clampScale(9), 4);
});

test('clampScale：NaN 回落 1，±Infinity 落到边界', () => {
  assert.equal(clampScale(Number.NaN), 1);
  assert.equal(clampScale(Number.POSITIVE_INFINITY), 4);
  assert.equal(clampScale(Number.NEGATIVE_INFINITY), 1);
  assert.equal(MIN_SCALE, 1);
  assert.equal(MAX_SCALE, 4);
});

/** 屏幕坐标 → 内容坐标（transform-origin: 0 0，屏幕 = t + s·p） */
function contentPoint(view, anchor) {
  return { x: (anchor.x - view.tx) / view.scale, y: (anchor.y - view.ty) / view.scale };
}

test('zoomAt：**锚点下的内容坐标缩放前后不变**（正确性判据）', () => {
  const cases = [
    { scale: 1, tx: 0, ty: 0 },
    { scale: 2, tx: -40, ty: 25 },
    { scale: 3.7, tx: 120, ty: -60 },
  ];
  const anchors = [
    { x: 0, y: 0 },
    { x: 120, y: 80 },
    { x: 400, y: 300 },
  ];
  for (const prev of cases) {
    for (const deltaY of [-100, -20, 20, 100]) {
      for (const anchor of anchors) {
        const next = zoomAt(prev, deltaY, anchor);
        const before = contentPoint(prev, anchor);
        const after = contentPoint(next, anchor);
        const tol = 1e-9 * Math.max(1, Math.abs(before.x), Math.abs(before.y));
        assert.ok(
          Math.abs(after.x - before.x) <= tol && Math.abs(after.y - before.y) <= tol,
          `锚点漂移：prev=${JSON.stringify(prev)} deltaY=${deltaY} anchor=${JSON.stringify(anchor)} ` +
            `content ${JSON.stringify(before)} → ${JSON.stringify(after)}`,
        );
        assert.ok(next.scale >= MIN_SCALE && next.scale <= MAX_SCALE, '倍数必须夹在 1~4');
      }
    }
  }
});

test('zoomAt：滚轮向前（deltaY<0）放大，向后缩小', () => {
  const anchor = { x: 100, y: 50 };
  const zoomIn = zoomAt({ scale: 1, tx: 0, ty: 0 }, -100, anchor);
  assert.ok(zoomIn.scale > 1, `deltaY=-100 应该放大，实际 ${zoomIn.scale}`);
  const zoomOut = zoomAt({ scale: 2, tx: 0, ty: 0 }, 100, anchor);
  assert.ok(zoomOut.scale < 2, `deltaY=100 应该缩小，实际 ${zoomOut.scale}`);
});

test('zoomAt：具体数值对得上（1× → 约 1.1618×，锚点 (100,50)）', () => {
  const next = zoomAt({ scale: 1, tx: 0, ty: 0 }, -100, { x: 100, y: 50 });
  const factor = Math.exp(100 * 0.0015);
  assert.ok(Math.abs(next.scale - factor) < 1e-12);
  assert.ok(Math.abs(next.tx - (100 - 100 * factor)) < 1e-9);
  assert.ok(Math.abs(next.ty - (50 - 50 * factor)) < 1e-9);
});

test('zoomAt：缩到 1× 时平移必须归零（带着残余位移的「适配」是错状态）', () => {
  const next = zoomAt({ scale: 1.2, tx: -80, ty: 60 }, 600, { x: 200, y: 150 });
  assert.deepEqual(next, { scale: 1, tx: 0, ty: 0 });
});

test('zoomAt：已在 1× 继续往外滚仍是 1× 且无位移', () => {
  assert.deepEqual(zoomAt({ scale: 1, tx: 0, ty: 0 }, 500, { x: 10, y: 10 }), {
    scale: 1,
    tx: 0,
    ty: 0,
  });
});

test('zoomAt：连续放大不会越过 4×', () => {
  let view = { scale: 1, tx: 0, ty: 0 };
  for (let i = 0; i < 40; i += 1) view = zoomAt(view, -120, { x: 150, y: 90 });
  assert.equal(view.scale, MAX_SCALE);
  assert.ok(Number.isFinite(view.tx) && Number.isFinite(view.ty));
});

test('zoomAt：deltaY=0 不改变状态（放大态下也不该重置平移）', () => {
  const prev = { scale: 2.4, tx: -33, ty: 17 };
  const next = zoomAt(prev, 0, { x: 80, y: 40 });
  assert.equal(next.scale, prev.scale);
  assert.equal(next.tx, prev.tx);
  assert.equal(next.ty, prev.ty);
});

test('zoomAt：不合法的 deltaY / 非法 prev.scale 也能给出合法状态', () => {
  const next = zoomAt({ scale: Number.NaN, tx: 0, ty: 0 }, Number.NaN, { x: 10, y: 10 });
  assert.equal(next.scale, 1);
  assert.equal(next.tx, 0);
  assert.equal(next.ty, 0);
});
