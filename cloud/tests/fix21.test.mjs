/**
 * fix21 回归：校本知识库（★★★）+ 桌面端 UI 打磨（fix21）。
 *
 * 全部是本地静态/纯函数断言，不需要连数据库，也不改任何数据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
/** 桌面端源码目录（跨仓库，用绝对路径读） */
const DESK = path.resolve(ROOT, '..', 'AiBAR-Valpha-fix15', 'source');
const desk = (rel) => fs.readFileSync(path.join(DESK, rel), 'utf8');
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const { tokenize, chunkText } = await import('../src/services/knowledge.js');

/* ============================================================
   校本知识库：迁移与表结构
   ============================================================ */
test('知识库迁移幂等，且带账号/学科/可见性索引', () => {
  const sql = read('src/migrations/0007_knowledge_base.sql');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS knowledge_docs/);
  assert.match(sql, /owner_id\s+BIGINT/);
  assert.match(sql, /visibility\s+VARCHAR\(16\)\s+NOT NULL DEFAULT 'private'/);
  assert.match(sql, /KEY idx_kd_owner/);
  assert.match(sql, /KEY idx_kd_subject/);
  assert.match(sql, /KEY idx_kd_visibility/);
  // 幂等：可重复跑
  assert.doesNotMatch(sql, /DROP TABLE/i);
});

/* ============================================================
   校本知识库：检索纯函数
   ============================================================ */
test('分词：中文切 bigram、英文数字成词，且停用词可识别', () => {
  const t = tokenize('斜面上的木块 friction 0.2');
  assert.ok(t.includes('friction'), '英文应保留整词');
  assert.ok(t.includes('0.2'), '数字应保留');
  assert.ok(t.includes('斜面'), '中文应切 bigram');
});

test('切段：空行与编号小节都切得过，超长段会被切开而不是整段塞进去', () => {
  const chunks = chunkText('第一段内容。\n\n第二段内容。\n1. 小节一\n2. 小节二');
  assert.ok(chunks.length >= 3, `应切成多段，实际 ${chunks.length}`);
  const long = chunkText('长'.repeat(2000), 600);
  assert.ok(long.length >= 3, '超长段应被切开');
  for (const c of long) assert.ok(c.length <= 700, '切出来的段不应过长');
});

/* ============================================================
   校本知识库：账号隔离与默认私有
   ============================================================ */
test('召回只在「自己的 + 显式共享的」范围内找，绝不跨账号泄露', () => {
  const kb = read('src/services/knowledge.js');
  const recall = kb.slice(kb.indexOf('export async function recallKnowledge'), kb.indexOf('export function formatKnowledgeContext'));
  assert.match(recall, /owner_id = \? OR visibility = 'shared'/);
  assert.ok(!/owner_id = \? OR/.test(recall.replace(/owner_id = \? OR visibility = 'shared'/, '')),
    '不应有别的跨账号条件');
});

test('资料默认私有；共享要显式传 visibility=shared', () => {
  const kb = read('src/services/knowledge.js');
  assert.match(kb, /const vis = visibility === 'shared' \? 'shared' : 'private'/);
  const routes = read('src/routes/fix20.js');
  assert.match(routes, /visibility === 'shared' \? 'shared' : 'private'/);
});

test('资料正文只在召回时进提示词，不进缓存指纹 / 遥测 / 用量', () => {
  const gateway = code(read('src/routes/gateway.js'));
  // 召回只发生在 scene 任务、且在缓存未命中的路径上
  assert.match(gateway, /if \(task === 'scene'\) \{[\s\S]{0,400}recallKnowledge/);
  // 遥测载荷里不含 knowledge
  assert.doesNotMatch(gateway, /metrics:\s*\{[^}]*knowledge/i);
  // 用量记录里不含资料正文
  const rec = gateway.slice(gateway.indexOf('recordUsage({'), gateway.indexOf('recordUsage({') + 600);
  assert.doesNotMatch(rec, /knowledge/i);
});

test('召回失败必须降级，不能让生成失败', () => {
  const gateway = read('src/routes/gateway.js');
  assert.match(gateway, /catch \(err\) \{[\s\S]{0,200}knowledge recall failed/);
});

test('召回只在上游调用之前、且不影响缓存命中路径', () => {
  const gateway = read('src/routes/gateway.js');
  // 缓存命中分支必须**直接 return**（不 return 的话同题命中还会白召回一次）
  const hitIdx = gateway.indexOf('if (cached?.scene) {');
  const hitSeg = gateway.slice(hitIdx, hitIdx + 2200);
  assert.ok(hitIdx > 0, '应存在缓存命中分支');
  assert.match(hitSeg, /return \{/, '缓存命中必须直接 return');
  // 召回来源在缓存分支之后（即：命中时根本走不到召回）
  // 注意：要找**调用处**而不是 import 行（import 里也有这个名字）
  const recallIdx = gateway.indexOf('await recallKnowledge(');
  assert.ok(recallIdx > hitIdx, '召回调用应排在缓存命中分支之后');
  // 召回必须在上游调用之前
  const callIdx = gateway.indexOf('callModel({');
  assert.ok(callIdx > recallIdx, '召回必须发生在调用上游之前');
});

/* ============================================================
   校本知识库：接口
   ============================================================ */
test('知识库接口齐备且都要登录', () => {
  const routes = read('src/routes/fix20.js');
  const want = [
    "fastify.get('/api/knowledge'",
    "fastify.post('/api/knowledge'",
    "fastify.get('/api/knowledge/:id'",
    "fastify.put('/api/knowledge/:id'",
    "fastify.delete('/api/knowledge/:id'",
    "fastify.get('/api/knowledge/stats'",
    "fastify.post('/api/knowledge/recall'",
  ];
  for (const w of want) {
    assert.ok(routes.includes(w), `缺少接口 ${w}`);
    const seg = routes.slice(routes.indexOf(w), routes.indexOf(w) + 200);
    assert.match(seg, /requireAuth/, `${w} 必须要求登录`);
  }
});

/* ============================================================
   UI 打磨：CSS 完整性与结构修正
   ============================================================ */
test('所有 CSS 文件花括号平衡（fix21 曾因缺一个 } 导致整块规则静默失效）', () => {
  const base = path.join(DESK, 'src', 'renderer');
  const files = [
    'styles.css',
    'styles/tokens.css',
    'components/Ball.css',
    'components/LabWindow.css',
    'components/SettingsWindow.css',
  ];
  for (const f of files) {
    const s = fs.readFileSync(path.join(base, f), 'utf8');
    let depth = 0;
    for (const c of s) {
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      assert.ok(depth >= 0, `${f} 出现了多余的 }`);
    }
    assert.equal(depth, 0, `${f} 花括号不平衡（差 ${depth}）`);
  }
});

test('UI 打磨：组标题有层级、悬停有反馈、说明文字提到二档色', () => {
  const css = desk('src/renderer/styles.css');
  assert.match(css, /\.settings-root \.classisland-section \{[\s\S]{0,400}letter-spacing/);
  assert.match(css, /\.settings-root \.set-toggle:hover/);
  assert.match(css, /\.settings-root \.set-desc \{ color: var\(--text-2\)/);
});

test('UI 打磨：未配置状态用中性灰而不是琥珀（未配置不是错误）', () => {
  const css = desk('src/renderer/components/SettingsWindow.css');
  assert.match(css, /\.ai-status-card\[data-state='empty'\] \{ border-left-color: var\(--status-off\); \}/);
  assert.match(css, /\.ai-status-card\[data-state='empty'\] \.ai-status-dot \{ background: var\(--status-off\)/);
});

test('UI 打磨：球窗诊断带与球心对齐（不再是贴窗口顶边悬空）', () => {
  const ball = desk('src/renderer/components/Ball.css');
  assert.match(ball, /top: var\(--ball-center-y/);
  const tsx = desk('src/renderer/components/Ball.tsx');
  assert.match(tsx, /--ball-center-y/);
  assert.match(tsx, /dockSide === 'above' \? DOCK_H \+ ballSize \/ 2 : ballSize \/ 2/);
});

test('UI 打磨：实验台工具栏改为两行分组，按钮与行为一个没少', () => {
  const css = desk('src/renderer/components/LabWindow.css');
  assert.match(css, /\.lab-toolbar \{[\s\S]{0,200}flex-direction: column/);
  assert.match(css, /\.lab-tool-row \{/);
  const tsx = desk('src/renderer/components/LabWindow.tsx');
  for (const label of ['播放', '速度', '视角', '显示']) {
    assert.ok(tsx.includes(`>${label}</span>`), `工具栏缺少分组标签「${label}」`);
  }
  // 原有功能一个都不能少
  for (const fn of ['单步', '复位', '网格', '自动旋转', '保存截图', 'SPEEDS.map', 'LAB_CAMERA_PRESETS']) {
    assert.ok(tsx.includes(fn), `工具栏丢了「${fn}」`);
  }
});

test('UI 打磨：设置页结构修正（Toggle 不再套在横排容器里，只读块改竖排）', () => {
  const mg = desk('src/renderer/components/settings/ModelGroup.tsx');
  // 「优先走云端」应是独立 Toggle，不再塞进 .api-status-row
  assert.ok(!/api-status-row[\s\S]{0,200}<Toggle/.test(mg), 'Toggle 不该再被塞进 .api-status-row');
  assert.match(mg, /label="优先走云端"/);
  // 只读的三块改竖排
  assert.match(mg, /set-field set-field-stack/);
});

test('UI 打磨：此前没有样式的 .set-select 补上了，且跟随主题令牌', () => {
  const css = desk('src/renderer/styles.css');
  assert.match(css, /\.set-select \{[\s\S]{0,400}var\(--surface-2\)/);
  assert.match(css, /\.set-select \{[\s\S]{0,600}appearance: none/);
});

/* ============================================================
   私有化部署（★★★ 合规刚需）
   ============================================================ */
test('私有化：docker-compose 带应用与数据库，且代码零改动', () => {
  const yml = read('docker-compose.yml');
  assert.match(yml, /services:/);
  assert.match(yml, /image: mysql:8\.4/);
  assert.match(yml, /build:/);
  assert.match(yml, /depends_on:/);
  // 数据库不对外暴露端口（只在 compose 网络内可达）
  assert.match(yml, /expose:\s*\n\s*- "3306"/);
  assert.doesNotMatch(yml, /db:[\s\S]{0,400}ports:/, '数据库容器不应映射到宿主机端口');
});

test('私有化：数据库口令与密钥不写死在 compose 里', () => {
  const yml = read('docker-compose.yml');
  assert.match(yml, /\$\{DB_PASSWORD:\?/);
  assert.match(yml, /\$\{JWT_SECRET:\?/);
  assert.match(yml, /\$\{GATEWAY_MASTER_KEY:\?/);
  // 不该出现真实的默认口令
  assert.doesNotMatch(yml, /password:\s*(?!\$\{)[a-zA-Z0-9]{8,}/);
});

test('私有化：默认用本地账号密码、不依赖 Halo；遥测默认关', () => {
  const yml = read('docker-compose.yml');
  assert.match(yml, /HALO_AUTH_MODE: \$\{HALO_AUTH_MODE:-local\}/);
  assert.match(yml, /TELEMETRY_ENABLED: \$\{TELEMETRY_ENABLED:-false\}/);
});

test('私有化：部署脚本自动生成随机密钥、幂等、可备份', () => {
  const sh = read('scripts/private-deploy.sh');
  assert.match(sh, /openssl rand -hex/);
  assert.match(sh, /chmod 600 \.env/);
  assert.match(sh, /docker compose up -d --build/);
  assert.match(sh, /mysqldump/);
  // 重复跑不能删数据（只看真正执行的行，末尾的「提示文本」里提到 down -v 是警告用户慎用）
  // heredoc 里的提示文本（缩进行）不算执行
  const execLines = sh.split('\n').filter((l) => /^[a-zA-Z]/.test(l) && !/^#/.test(l));
  assert.doesNotMatch(execLines.join('\n'), /docker compose down -v/);
});

test('私有化：Dockerfile 非 root 运行、带健康检查、先跑迁移', () => {
  const df = read('Dockerfile');
  assert.match(df, /USER aibar/);
  assert.match(df, /HEALTHCHECK/);
  assert.match(df, /node src\/migrate\.js && node src\/server\.js/);
  assert.match(df, /npm ci --omit=dev/);
});

test('私有化：文档写清了公益定位与「不托管、不设额度」', () => {
  const doc = read('私有化部署指南.md');
  assert.match(doc, /公益非盈利/);
  assert.match(doc, /不设额度/);
  assert.match(doc, /不托管/);
  assert.match(doc, /备份/);
  assert.match(doc, /mysqldump/);
});

/* ============================================================
   自动更新：静态下载路由（受控目录，防穿越）
   ============================================================ */
test('更新下载路由只放行固定子目录，且做目录穿越防护', () => {
  const web = read('src/routes/web.js');
  assert.match(web, /\/releases\//);
  assert.match(web, /\/update\//);
  // 只取文件名，不接受用户传路径
  assert.match(web, /path\.basename\(raw\)/);
  // 归一化后必须仍在允许目录内
  assert.match(web, /norm\.startsWith\(path\.resolve\(rule\.dir\) \+ path\.sep\)/);
  // 必须是普通文件
  assert.match(web, /if \(!st\.isFile\(\)\)/);
});

test('更新下载路由不发第三方静态插件（保持零新依赖）', () => {
  const pkg = JSON.parse(read('package.json'));
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  assert.ok(!('@fastify/static' in deps), '不应引入 @fastify/static');
});

test('版本清单带下载源与 sha256（缺一不可下载）', () => {
  const m = JSON.parse(read('public/update/latest.json'));
  assert.match(m.version, /^Valpha-fix/);
  assert.ok(m.downloadUrl, '清单必须有 downloadUrl');
  assert.ok(/^[0-9a-f]{64}$/.test(m.sha256), '清单必须有 64 位小写 sha256');
  assert.ok(m.size > 0, '清单必须有文件大小');
});
