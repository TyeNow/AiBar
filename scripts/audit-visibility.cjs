#!/usr/bin/env node
/**
 * audit-visibility.cjs —— N18：设置页控件的**可见性审计**（防复发）。
 *
 * ## 为什么需要它
 *
 * 上一轮 13 项标了 DONE，老师装完却说「没加上」。代码在、测试绿、界面上没有——
 * 这类缺陷纯函数测试抓不到，因为它测的是数据不是「页面上有没有这一行」。
 * 这个脚本就干一件事：把「应该有」和「真的画出来」对一遍，谁少一条就红。
 *
 * ## 三方比对
 *
 * | 来源 | 位置 | 角色 |
 * | --- | --- | --- |
 * | 控件总表 | `src/renderer/components/settings/registry.ts` | **应该有**（唯一事实源） |
 * | 验收清单 | `docs/ui-inventory.json` | 给产品/验收看的那份，必须与总表一致 |
 * | 真实 JSX | `SettingsWindow.tsx` + `settings/**\/*.tsx` | **真的画出来** 的证据 |
 *
 * 输出三段差集：
 * - `registry-only`：表里有、清单里没有（清单漏了同步）
 * - `inventory-only`：清单里有、表里没有（清单在描述不存在的东西）
 * - `not-rendered`：表里有、JSX 里找不到（**最危险的一段：代码写了但页面没有**）
 *
 * 三段全空 → 退出码 0；任意一段非空或有重复 id → 退出码 1。
 *
 * ## 「画出来」的判定口径（由强到弱，输出里会标出来）
 *
 * 1. `data-setting-id="<id>"`：最强。JSX 上直接挂了稳定 id。
 * 2. `settingId="<id>"`：控件组件的 prop（Toggle 用它转成 data-setting-id）。
 * 3. `id 字面量`：源码里出现了完整 id（例如直接写在注释外的常量里）。
 * 4. `label`：最弱。只要求这段中文文案在任一设置分组源码里出现过——
 *    九科这种「同一个控件复制九行」的项只能退到这一档，因为行文案是科目名。
 *
 * 判定为 4 档时不会假装「精确验证过」：脚本在 verbose 模式会标 `[label]`。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/audit-visibility.cjs            # 审计（CI / 提交前跑）
 * node scripts/audit-visibility.cjs --verbose  # 逐项列出证据等级
 * node scripts/audit-visibility.cjs --write-inventory  # 用总表重写 docs/ui-inventory.json
 * ```
 *
 * ## 自测
 *
 * `tests/visibility-audit.test.mjs` 直接 require 本文件导出的纯函数，
 * 用合成数据验证「三段差集能被检出 / 全空时通过 / JSON 坏了要报错 / 重复 id 要报警」。
 */
'use strict';

const fs = require('fs');
const path = require('path');

/** 仓库根（本文件在 scripts/ 下） */
const PROJECT_ROOT = path.resolve(__dirname, '..');

const REGISTRY_PATH = path.join(PROJECT_ROOT, 'src', 'renderer', 'components', 'settings', 'registry.ts');
const INVENTORY_PATH = path.join(PROJECT_ROOT, 'docs', 'ui-inventory.json');
const SETTINGS_DIR = path.join(PROJECT_ROOT, 'src', 'renderer', 'components', 'settings');
const SETTINGS_SHELL_PATH = path.join(PROJECT_ROOT, 'src', 'renderer', 'components', 'SettingsWindow.tsx');

/**
 * 从 registry.ts 源码抽条目。
 *
 * 只认字面量写法（`id: '...' / group: '...' / label: '...' / defaultVisible: true|false`），
 * 这也是 registry.ts 顶部写死的要求：`.map()` 生成的条目脚本读不到 = 等于没登记。
 *
 * @param {string} src registry.ts 全文
 * @returns {{ entries: Array<{id:string,group:string,label:string,defaultVisible:boolean}>, duplicates: string[] }}
 */
function parseRegistry(src) {
  /*
   * Vbeta：label 与 defaultVisible 之间新增了 description / wiredTo 两个字段。
   * 用 [^\n]*? 容忍同一行里的任意中间字段，但**不许跨行**——
   * 跨行会把相邻两条登记项吞成一条，反而漏报。
   */
  const re =
    /id:\s*'([^']+)'\s*,\s*group:\s*'([^']+)'\s*,\s*label:\s*'([^']+)'[^\n]*?defaultVisible:\s*(true|false)/g;
  const entries = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    entries.push({ id: m[1], group: m[2], label: m[3], defaultVisible: m[4] === 'true' });
  }

  const seen = new Map();
  const duplicates = [];
  for (const e of entries) {
    seen.set(e.id, (seen.get(e.id) ?? 0) + 1);
  }
  for (const [id, n] of seen) {
    if (n > 1) duplicates.push(`${id}（出现 ${n} 次）`);
  }
  return { entries, duplicates };
}

/**
 * 解析清单 JSON。
 *
 * 解析失败必须**抛错**（而不是当成空清单）：空清单会让「inventory-only」全量报红，
 * 老师/CI 看到的是几十条假问题，真正的原因（文件写坏了）反而被埋掉。
 *
 * @param {string} text docs/ui-inventory.json 全文
 */
function parseInventory(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`docs/ui-inventory.json 不是合法 JSON：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.controls)) {
    throw new Error('docs/ui-inventory.json 结构不对：顶层必须是 { "controls": [...] }');
  }
  for (const c of data.controls) {
    if (!c || typeof c.id !== 'string' || !c.id.trim()) {
      throw new Error('docs/ui-inventory.json 里有控件缺少 id');
    }
  }
  return data.controls;
}

/** 递归收集目录下的 .tsx（同步，简单可靠；设置分组只有一层） */
function listTsx(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...listTsx(p));
    else if (name.endsWith('.tsx')) out.push(p);
  }
  return out;
}

/** 读出「真实 JSX」的全部源码文本（设置壳 + 所有分组组件） */
function readSettingsSourceText(root = PROJECT_ROOT) {
  const shell = path.join(root, 'src', 'renderer', 'components', 'SettingsWindow.tsx');
  const dir = path.join(root, 'src', 'renderer', 'components', 'settings');
  const files = [shell, ...listTsx(dir)];
  return files
    .map((f) => `/* ==== ${path.relative(root, f)} ==== */\n${fs.readFileSync(f, 'utf8')}`)
    .join('\n');
}

/**
 * 找「这个控件真的被画出来」的证据。
 *
 * @returns {'data-setting-id'|'settingId'|'id-literal'|'label'|null}
 */
function findEvidence(descriptor, sourceText) {
  if (sourceText.includes(`data-setting-id="${descriptor.id}"`)) return 'data-setting-id';
  if (sourceText.includes(`settingId="${descriptor.id}"`)) return 'settingId';
  /*
   * id 字面量这一档要求 id **足够长且带点**（真实的 id 都是 `分组.字段` 形式）。
   * 否则 `id: 'c'` 这种短 id 会在源码里到处命中（一个字母到处都是），
   * 于是「控件被删了」也被判成「画出来了」——审计假绿比不审计更糟。
   */
  if (descriptor.id.includes('.') && descriptor.id.length >= 6 && sourceText.includes(descriptor.id)) {
    return 'id-literal';
  }
  if (descriptor.label && sourceText.includes(descriptor.label)) return 'label';
  return null;
}

/**
 * 三方比对（纯函数：入参全是文本，方便自测）。
 *
 * @param {{ registrySrc: string, inventoryText: string, sourceText: string }} input
 */
function audit({ registrySrc, inventoryText, sourceText }) {
  const { entries, duplicates } = parseRegistry(registrySrc);
  const inventory = parseInventory(inventoryText);

  const registryIds = new Set(entries.map((e) => e.id));
  const inventoryIds = new Set(inventory.map((c) => c.id));

  const registryOnly = entries.filter((e) => !inventoryIds.has(e.id)).map((e) => e.id);
  const inventoryOnly = inventory.filter((c) => !registryIds.has(c.id)).map((c) => c.id);

  const notRendered = [];
  const evidence = [];
  for (const e of entries) {
    const kind = findEvidence(e, sourceText);
    evidence.push({ id: e.id, label: e.label, evidence: kind });
    if (!kind) notRendered.push(`${e.id}（${e.label}）`);
  }

  const ok = registryOnly.length === 0 && inventoryOnly.length === 0 && notRendered.length === 0 && duplicates.length === 0;

  return {
    ok,
    total: entries.length,
    registryOnly,
    inventoryOnly,
    notRendered,
    duplicates,
    evidence,
  };
}

/** 用总表重写清单（保持与 registry 同序、同字段） */
function writeInventory(entries, inventoryPath = INVENTORY_PATH) {
  const controls = entries.map((e) => ({
    id: e.id,
    label: e.label,
    group: e.group,
    defaultVisible: e.defaultVisible,
  }));
  fs.mkdirSync(path.dirname(inventoryPath), { recursive: true });
  fs.writeFileSync(inventoryPath, `${JSON.stringify({ controls }, null, 2)}\n`, 'utf8');
}

/** 打印一段差集 */
function printSection(title, items, emptyText) {
  console.log(`\n== ${title} ==`);
  if (items.length === 0) {
    console.log(`  ${emptyText}`);
    return;
  }
  for (const it of items) console.log(`  - ${it}`);
}

function main(argv) {
  const verbose = argv.includes('--verbose');
  const writeMode = argv.includes('--write-inventory');

  if (!fs.existsSync(REGISTRY_PATH)) {
    console.error(`找不到控件总表：${REGISTRY_PATH}`);
    return 1;
  }
  const registrySrc = fs.readFileSync(REGISTRY_PATH, 'utf8');

  if (writeMode) {
    const { entries, duplicates } = parseRegistry(registrySrc);
    if (duplicates.length > 0) {
      console.error('总表里有重复 id，拒绝写清单：');
      for (const d of duplicates) console.error(`  - ${d}`);
      return 1;
    }
    writeInventory(entries);
    console.log(`已用总表重写清单：${path.relative(PROJECT_ROOT, INVENTORY_PATH)}（${entries.length} 项）`);
    return 0;
  }

  const inventoryText = fs.readFileSync(INVENTORY_PATH, 'utf8');
  const sourceText = readSettingsSourceText();

  let result;
  try {
    result = audit({ registrySrc, inventoryText, sourceText });
  } catch (err) {
    // 解析类错误（清单坏了）要原样报出来，不能退化成「一堆差集」
    console.error(`审计失败：${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  console.log(`设置页可见性审计：总表 ${result.total} 项`);
  printSection('registry-only（表里有、清单里没有）', result.registryOnly, '无');
  printSection('inventory-only（清单里有、表里没有）', result.inventoryOnly, '无');
  printSection('not-rendered（表里有、JSX 里没画出来）', result.notRendered, '无');
  if (result.duplicates.length > 0) {
    printSection('duplicate-id（总表里 id 重复）', result.duplicates, '无');
  }

  if (verbose) {
    console.log('\n== 逐项证据等级 ==');
    for (const e of result.evidence) {
      console.log(`  ${e.evidence ? `[${e.evidence}]` : '[MISSING]'} ${e.id}  ←  ${e.label}`);
    }
  }

  console.log(
    result.ok
      ? `\n结论：OK —— ${result.total} 项控件全部在清单与 JSX 里落地。`
      : '\n结论：FAIL —— 上面任一段非空都意味着「代码写了、用户看不见」。',
  );
  return result.ok ? 0 : 1;
}

module.exports = {
  PROJECT_ROOT,
  REGISTRY_PATH,
  INVENTORY_PATH,
  parseRegistry,
  parseInventory,
  readSettingsSourceText,
  findEvidence,
  audit,
  writeInventory,
  main,
};

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
