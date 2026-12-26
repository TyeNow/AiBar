# AiBAR Cloud —— Phase 0 部署记录（你的服务器）

> 部署时间：2026-11-07
> 目标机：阿里云 ECS `<YOUR_SERVER_IP>`（root，SSH 端口 <PORT>）

## 一、服务器现状（部署前只读侦察）
- 4C / 8G / 51G 盘（已用 88%，剩 ~6.2G）；Ubuntu 20.04；1Panel 管理。
- 现有容器：Halo(8090)、Umami(3000)、MySQL 8.4(`1Panel-mysql-kPch`，仅绑 `127.0.0.1:3306`)、Postgres(5432)、openresty(80/443)。
- 本机已有 Node v20（`/opt/node-v20.12.2-linux-x64`）。

## 二、共存策略（未动任何现有服务）
- **复用现有 MySQL 8.4**：新建独立 schema `aibar_cloud` + 专用账号 `aibar_app`，授权仅限该库（同时授权了 `127.0.0.1` / `localhost` / Docker 网桥 `172.19.0.1` 三个来源，因为主机的 node 经 docker-proxy 转发，MySQL 看到的源是网桥网关）。
- **不起新 Docker / 新数据库**（磁盘与内存吃紧）。
- 后端用**本机 Node 原生运行**，端口 **3001**（空闲），绑 `127.0.0.1`（暂不直接暴露公网）。
- 以 **systemd 服务** `aibar-cloud` 部署（自启、journalctl 看日志）。

## 三、已部署内容
- 代码：`/opt/aibar-cloud`（Fastify + mysql2 + @fastify/cors，零 JWT 第三方库）
- 配置：`/opt/aibar-cloud/.env`（权限 600，含 DB 密码 + 随机 JWT 密钥）
- 数据库表：`aibar_cloud.tenants` / `users` / `sessions`（已建）
- 服务：`aibar-cloud.service` → `systemctl enable --now aibar-cloud`

## 四、验证结果
| 检查 | 结果 |
|---|---|
| `systemctl is-active aibar-cloud` | `active` |
| `GET /health` | `{"ok":true,...,"giteeConfigured":false}` |
| `GET /api/me`（未登录） | `401 {"error":"unauthenticated"}` |
| `GET /api/auth/gitee/login`（未配置） | `503 gitee_not_configured` |
| `POST /api/auth/logout` | `200` |
| 现有端口 3306/3000/8090 | 未被占用或改动 |

## 五、要让「真实 Gitee 登录」跑通，还差两步（需你提供）
1. **Gitee OAuth 应用凭证**：在 https://gitee.com/oauth/applications 创建应用，把 `client_id` / `client_secret` 填入服务器 `/opt/aibar-cloud/.env`，并把 `GITEE_REDIRECT_URI` 设为公网可达地址。
2. **公网可达 + 回调可达**：当前后端绑 `127.0.0.1:3001`。需二选一暴露：
   - 方案 A（推荐，走已有 openresty）：在 1Panel 里给域名加一个子站点/反代（如 `aibar.你的域名` → `127.0.0.1:3001`），Let's Encrypt 自动 HTTPS；
   - 方案 B（快但裸）：改 `.env` 的 `HOST=0.0.0.0` 并在阿里云安全组放行 3001，再用 `http://<YOUR_SERVER_IP>:3001` 作回调（HTTP，仅 Phase 0 调试用）。
   改完 `.env` 后 `systemctl restart aibar-cloud`。

## 六、运维命令
```bash
journalctl -u aibar-cloud -f          # 看日志
systemctl restart aibar-cloud         # 重启
cd /opt/aibar-cloud && node src/migrate.js   # 跑新迁移
```

## 七、安全提示
- 本次部署使用你提供的 root SSH 私钥，该密钥目前存放在本机沙箱的 `/root/.ssh/aibar_key`，会话结束即不可见。
- 建议：验证无误后，可在阿里云控制台**将该 SSH 密钥/临时账号失效或轮换**，并考虑给 `aibar_app` 数据库账号收窄来源 IP。
