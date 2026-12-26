import mysql from 'mysql2/promise';
import { config } from './config.js';

/**
 * 连接池：指向现有 MySQL 8.4 上的独立 schema `aibar_cloud`，
 * 使用权限仅限该库的专用账号 aibar_app，绝不触碰 halo 或 umami 等其它库。
 */
export const pool = mysql.createPool({
  host: config.db.host,
  port: config.db.port,
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 5,
  enableKeepAlive: true,
});

/** 事务助手：自动 commit / rollback，归还连接 */
export async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
