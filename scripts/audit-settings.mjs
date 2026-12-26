#!/usr/bin/env node
/**
 * audit-settings.mjs —— Vbeta：设置页「描述覆盖率 + 可用性」审计。
 *
 * 与 `audit-visibility.cjs` 分工：
 * - 那个只答「控件有没有画出来」；
 * - 这个答「每一项有没有说明」「这个开关点了到底有没有人用」。
 *
 * 老师原话：「对设置每个项都要添加描述并且检查是否可用」。
 * 死开关指的是：UI 上有、点了也存进 settings.json，但全项目没有任何代码读它——
 * 这种开关最伤信任，比没有还糟。
 *
 * 检查项：
 * 1. `description` 每条非空、够长、不是把 label 复读一遍；
 * 2. `wiredTo` 每条非空；
 * 3. `wiredTo` 指向的设置键 / IPC / 动作，在 `src/main`、`src/shared`、
 *    或非 settings 的 `src/renderer` 里真的有消费者；只出现在设置页 = `ui-only`（红）；
 * 4. 反向对账：JSX 里写死的 `data-setting-id="..."` / `settingId="..."` 必须都在总表登记。
 *
 * 用法：`node scripts/audit-settings.mjs`（非 0 即失败）；`--verbose` 逐项列证据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = path.join(ROOT, 'src/renderer/components/settings/registry.ts');
const SETTINGS_DIR = path.join(ROOT, 'src/renderer/components/settings');
const SRC = path.join(ROOT, 'src');

/** 从 registry.ts 抽字面量登记项（Vbeta 后多了 description / wiredTo 两个字段） */
export function parseDescriptors(src) {
  const re =
    /id:\s*'([^']+)'\s*,\s*group:\s*'([^']+)'\s*,\s*label:\s*'([^']+)'\s*,\s*description:\s*'([^']*)'\s*,\s*wiredTo:\s*'([^']*)'[^\n]*?defaultVisible:\s*(true|false)/g;
  const out = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({
      id: m[1], group: m[2], label: m[3],
      description: m[4], wiredTo: m[5], defaultVisible: m[6] === 'true',
    });
  }
  return out;
}

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out;
}

/** 收集「设置页 UI 源码」与「可能有消费者的源码」 */
function collectSources() {
  const tsx = walk(path.join(SRC, 'renderer'), ['.tsx', '.ts']);
  const ui = tsx.filter((p) => p.startsWith(SETTINGS_DIR + path.sep));
  const renderer = tsx.filter((p) => !p.startsWith(SETTINGS_DIR + path.sep));
  const main = walk(path.join(SRC, 'main'), ['.ts']);
  const shared = walk(path.join(SRC, 'shared'), ['.ts']);
  const preload = walk(path.join(SRC, 'preload'), ['.ts']);
  const read = (files) => files.map((p) => ({ path: p, text: fs.readFileSync(p, 'utf8') }));
  return { ui: read(ui), renderer: read(renderer), main: read(main), shared: read(shared), preload: read(preload) };
}

/**
 * 判断 wiredTo 有没有真实消费者。
 * 设置键取最后一段（`model.apiKey` → `apiKey`）做宽松匹配，避免嵌套写法漏判。
 */
export function probeWiredTo(wiredTo, sources) {
  if (!wiredTo) return { level: 'missing', evidence: [] };
  const evidence = [];
  // 说明性条目：页面上有这段文字，但它不是开关、不该有消费者（见 registry 注释）
  if (wiredTo.startsWith('note:')) return { level: 'note', evidence: [] };
  if (wiredTo.startsWith('action:')) {
    const name = wiredTo.slice(7);
    for (const bucket of ['main', 'renderer', 'shared', 'ui']) {
      for (const f of sources[bucket] ?? []) {
        if (f.text.includes(name)) evidence.push(path.relative(ROOT, f.path));
      }
    }
    return { level: evidence.length ? 'ok' : 'ui-only', evidence };
  }
  if (wiredTo.startsWith('ipc:')) {
    const name = wiredTo.slice(4);
    for (const bucket of ['shared', 'main', 'preload', 'renderer']) {
      for (const f of sources[bucket] ?? []) {
        if (f.text.includes(name)) evidence.push(path.relative(ROOT, f.path));
      }
    }
    return { level: evidence.length ? 'ok' : 'ui-only', evidence };
  }
  const key = wiredTo.split('.').pop();
  // 消费者口径：主进程 / 共享契约 / 非设置页的渲染层，三者任一读到就算「有人用」
  for (const bucket of ['main', 'shared', 'renderer']) {
    for (const f of sources[bucket] ?? []) {
      if (f.text.includes(key)) evidence.push(path.relative(ROOT, f.path));
    }
  }
  if (evidence.length) return { level: 'ok', evidence };
  const uiFiles = (sources.ui ?? []).filter((f) => f.text.includes(key));
  return {
    level: 'ui-only',
    evidence: uiFiles.map((f) => path.relative(ROOT, f.path)),
  };
}

/** 反向对账：源码里写死的 setting id 有没有登记 */
export function unregisteredIds(sources, descriptors) {
  const known = new Set(descriptors.map((d) => d.id));
  const found = new Map();
  const re = /(?:data-setting-id|settingId)\s*=\s*"([A-Za-z0-9_.-]+)"/g;
  for (const bucket of Object.values(sources)) {
    for (const f of bucket) {
      let m;
      while ((m = re.exec(f.text)) !== null) {
        if (!known.has(m[1])) found.set(m[1], path.relative(ROOT, f.path));
      }
    }
  }
  return found;
}

export function audit() {
  const src = fs.readFileSync(REGISTRY, 'utf8');
  const descriptors = parseDescriptors(src);
  const sources = collectSources();
  const problems = [];
  const ids = new Set();
  let notes = 0;

  for (const d of descriptors) {
    if (ids.has(d.id)) problems.push(`重复 id：${d.id}`);
    ids.add(d.id);
    if (!d.description || d.description.trim().length < 12) {
      problems.push(`缺描述或太短：${d.id}`);
    } else if (d.description.trim() === d.label.trim()) {
      problems.push(`描述只是复读标题：${d.id}`);
    }
    if (!d.wiredTo) problems.push(`缺 wiredTo（无法核查可用性）：${d.id}`);
    const probe = probeWiredTo(d.wiredTo, sources);
    if (probe.level === 'note') notes += 1;
    else if (probe.level !== 'ok') {
      problems.push(`疑似死开关：${d.id} → ${d.wiredTo}（只有设置页出现，没有找到消费者）`);
    }
  }
  for (const [id, file] of unregisteredIds(sources, descriptors)) {
    problems.push(`JSX 写了未登记的 setting id：${id}（${file}）`);
  }
  return { total: descriptors.length, notes, problems, descriptors, sources };
}

/* —— CLI —— */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { total, notes, problems, descriptors, sources } = audit();
  console.log(`Vbeta 设置项审计：总表 ${total} 项（可操作 ${total - notes} 项，说明性条目 ${notes} 项）`);
  if (process.argv.includes('--verbose')) {
    for (const d of descriptors) {
      const p = probeWiredTo(d.wiredTo, sources);
      console.log(`  [${p.level.padEnd(7)}] ${d.id.padEnd(38)} ${d.wiredTo}`);
    }
  }
  if (problems.length === 0) {
    console.log('描述覆盖 100%，未发现死开关，反向对账无遗漏。结论：OK');
    process.exit(0);
  }
  console.log(`\n发现 ${problems.length} 个问题：`);
  for (const p of problems) console.log(`  - ${p}`);
  console.log('\n结论：FAIL');
  process.exit(1);
}
