import fs from 'node:fs';
import path from 'node:path';
import { pool } from './db.js';

/**
 * 极简迁移：按顺序执行 migrations/*.sql（按文件名排序）。
 * 语句按 ';' 切分后逐条执行；CREATE ... IF NOT EXISTS 保证幂等可重复跑。
 */
async function main() {
  const dir = path.join(process.cwd(), 'src', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    // 先按行剥掉 -- 注释（避免把「-- 注释\nCREATE TABLE」整段误删），再按 ; 切分
    const stripped = sql.replace(/--[^\n]*/g, '');
    const statements = stripped
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const stmt of statements) {
      await pool.query(stmt);
    }
    console.log(`[migrate] applied ${file} (${statements.length} statements)`);
  }

  const [rows] = await pool.query('SHOW TABLES');
  console.log('[migrate] tables now:', rows.map((r) => Object.values(r)[0]).join(', '));
  await pool.end();
  console.log('[migrate] done.');
}

main().catch((err) => {
  console.error('[migrate] FAILED:', err);
  process.exit(1);
});
