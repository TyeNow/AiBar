import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 网页版管理后台（静态单页）。
 * 不引第三方静态插件：一个 HTML 文件读进内存即可，零新依赖、重启后自动生效。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const consoleHtmlPath = path.join(here, '..', '..', 'public', 'console', 'index.html');
let consoleHtml = '';

export async function webRoutes(fastify) {
  try {
    consoleHtml = fs.readFileSync(consoleHtmlPath, 'utf8');
  } catch (err) {
    fastify.log.warn(`[web] 后台页面未找到：${consoleHtmlPath}（${err.message}）`);
  }

  /**
   * fix21 / D 自动更新：静态资源下载（更新安装包 + 版本清单）。
   *
   * 只放行**两个固定子目录**下的文件：
   *   /releases/*  —— 安装包
   *   /update/*    —— 版本清单
   * 别的路径一律 404。这样既不用引第三方静态插件（保持零新依赖），
   * 又不会变成「任意文件都能读」的服务端。
   *
   * 路径校验做两遍：① 归一化后必须仍落在允许目录内（防 ../ 穿越）
   * ② 必须真实存在且是普通文件（防目录软链指到别处）。
   */
  const allowDirs = [
    { prefix: '/releases/', dir: path.join(here, '..', '..', 'public', 'releases') },
    { prefix: '/update/', dir: path.join(here, '..', '..', 'public', 'update') },
  ];

  fastify.get('/releases/:file', async (request, reply) => serveStaticFile(request, reply, allowDirs));
  fastify.get('/update/:file', async (request, reply) => serveStaticFile(request, reply, allowDirs));
  // 注：/update/latest.json 由 /update/:file 这条通配覆盖，不再单独注册（否则路由冲突）

  fastify.get('/', async (_request, reply) => reply.redirect('/console/'));
  fastify.get('/console', async (_request, reply) => reply.redirect('/console/'));
  fastify.get('/console/', async (_request, reply) => {
    if (!consoleHtml) {
      reply.code(503);
      return { error: 'console_missing', message: '网页后台文件缺失，请确认 public/console/index.html 已部署' };
    }
    return reply.type('text/html; charset=utf-8').send(consoleHtml);
  });
}

/**
 * 从允许目录里读一个静态文件并回给客户端。
 * 目录穿越防护：解析后的绝对路径必须仍在允许目录内。
 */
async function serveStaticFile(request, reply, allowDirs) {
  const raw = String(request.params?.file || '');
  if (!raw || raw.includes('\0')) {
    reply.code(404);
    return { error: 'not_found', message: '文件不存在' };
  }
  // 只取最后一段文件名：目录结构由上面的固定路由决定，不接受用户传路径
  const fileName = path.basename(raw);
  if (!fileName || fileName === '.' || fileName === '..') {
    reply.code(404);
    return { error: 'not_found', message: '文件不存在' };
  }
  const rule = allowDirs.find((r) => request.url.startsWith(r.prefix));
  if (!rule) {
    reply.code(404);
    return { error: 'not_found', message: '文件不存在' };
  }
  const target = path.join(rule.dir, fileName);
  // 归一化后必须仍在允许目录内（防软链 / ../ 绕过）
  const norm = path.resolve(target);
  if (!norm.startsWith(path.resolve(rule.dir) + path.sep)) {
    reply.code(404);
    return { error: 'not_found', message: '文件不存在' };
  }
  let st;
  try {
    st = await fs.promises.stat(norm);
  } catch {
    reply.code(404);
    return { error: 'not_found', message: '文件不存在' };
  }
  if (!st.isFile()) {
    reply.code(404);
    return { error: 'not_found', message: '文件不存在' };
  }
  // 安装包是 exe：明确给 attachment，避免浏览器把它当页面执行
  const isExe = fileName.toLowerCase().endsWith('.exe');
  reply
    .type(isExe ? 'application/vnd.microsoft.portable-executable' : 'application/octet-stream')
    .header('Content-Length', String(st.size))
    .header('Cache-Control', 'public, max-age=3600');
  if (isExe) reply.header('Content-Disposition', `attachment; filename="${fileName}"`);
  return reply.send(fs.createReadStream(norm));
}
