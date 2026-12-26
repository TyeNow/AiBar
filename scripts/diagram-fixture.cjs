/**
 * 图解面板探针夹具：一份「故意塞满交互标记」的 SVG。
 *
 * 为什么要它：图解面板的三类新交互（动点关键帧 / 拆件 / 图层）全靠模型在 SVG 里写
 * `data-frame` / `data-part` / `data-layer` 才出现。真模型十次有九次不写这些标记，
 * 所以想验证前端到底认不认，只能自己造一份「标记全齐」的图塞进去。
 *
 * 用法：
 *   1) 打印到 stdout（配合重定向）：
 *        node scripts/diagram-fixture.cjs > fixture.svg
 *   2) 写到指定文件：
 *        node scripts/diagram-fixture.cjs --out C:/tmp/fixture.svg
 *   3) 别的脚本 require：
 *        const { SVG, EXPECT } = require('./diagram-fixture.cjs');
 *
 * 内容说明（960×600 白底）：
 *   - 3 个动点帧 data-frame=1..3：首帧=到最小值（可见），2/3 帧 opacity="0"（互斥切换）
 *   - 2 个可拆件 data-part=1/2，data-explode 给正反两个方向的位移
 *   - 3 个图层 data-layer=F1/F2/F3，其中 F1/F2 带 data-label（F3 故意不给 label，
 *     用来验证前端对「缺 label」的兜底）
 *   - 刻意不含 data-step：契约规定 frame 与 step 不许混用，混在一起就没法单独验证 frame
 */
const fs = require('node:fs');
const path = require('node:path');

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">
  <rect width="960" height="600" fill="#fff"/>
  <g data-frame="1" data-frame-label="到最小值"><circle cx="200" cy="300" r="10" fill="#c00"/></g>
  <g data-frame="2" data-frame-label="中间位置" opacity="0"><circle cx="480" cy="300" r="10" fill="#c00"/></g>
  <g data-frame="3" data-frame-label="到最大值" opacity="0"><circle cx="760" cy="300" r="10" fill="#c00"/></g>
  <g data-part="1" data-explode="60,-40"><polygon points="300,200 400,200 400,300" fill="#eef"/></g>
  <g data-part="2" data-explode="-60,40"><polygon points="500,300 600,200 600,300" fill="#fee"/></g>
  <g data-layer="F1" data-label="重力 G"><line x1="450" y1="300" x2="450" y2="420" stroke="#06c" stroke-width="3"/></g>
  <g data-layer="F2" data-label="支持力 N"><line x1="450" y1="300" x2="450" y2="180" stroke="#0a6" stroke-width="3"/></g>
  <g data-layer="F3"><line x1="450" y1="300" x2="560" y2="300" stroke="#c60" stroke-width="3"/></g>
</svg>`;

/** 探针断言用的期望值（与上面的 SVG 一一对应，改 SVG 记得同步改这里） */
const EXPECT = {
  frames: [
    { id: '1', label: '到最小值' },
    { id: '2', label: '中间位置' },
    { id: '3', label: '到最大值' },
  ],
  parts: [
    { id: '1', explode: [60, -40] },
    { id: '2', explode: [-60, 40] },
  ],
  layers: [
    { id: 'F1', label: '重力 G' },
    { id: 'F2', label: '支持力 N' },
    { id: 'F3', label: null },
  ],
};

/** 把夹具写到文件（目录不存在会自动建），返回绝对路径 */
function writeTo(filePath) {
  const abs = path.resolve(filePath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, SVG, 'utf8');
  return abs;
}

module.exports = { SVG, EXPECT, writeTo };

// 直接 node 运行时才走 CLI（被 require 时不打印）
if (require.main === module) {
  const i = process.argv.indexOf('--out');
  if (i > 0 && process.argv[i + 1]) {
    const abs = writeTo(process.argv[i + 1]);
    process.stderr.write(`已写入 ${abs}（${SVG.length} 字符）\n`);
  } else {
    process.stdout.write(SVG + '\n');
  }
}
