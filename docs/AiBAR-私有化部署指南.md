# AiBAR Cloud · 私有化部署指南（内网 / 校本 / 区教育局）

> 适用对象：学校信息中心、区教育局技术团队
> 目标：**数据不出校**。账号、场景库、校本资料、用量记录全部留在校内服务器。
> 前提：一台能跑 Docker 的 Linux 服务器（或 Windows + Docker Desktop）

---

## 一、为什么需要私有化

AiBAR 是给中小学老师用的课堂助手。K12 场景下有两条硬红线：

1. **数据红线**：老师上传的校本讲义、命题说明、学生相关记录，**不能出校**。
2. **网络红线**：很多学校的机房**没有外网**，或者出口防火墙只放行少数域名。

公网部署解决不了这两条。所以提供私有化选项：**同一套代码，装在校内服务器上**。

---

## 二、最快的方式（三条命令）

```bash
git clone <本仓库> aibar-cloud && cd aibar-cloud
bash scripts/private-deploy.sh
docker compose up -d
```

脚本会：
- 生成 `.env`，四个密钥（数据库密码 / root 密码 / JWT / 网关主密钥）**自动随机填好**
- 建容器、跑迁移、起服务
- 打印访问地址与首个管理员账号密码

> 首次要拉 MySQL 镜像，约几分钟。之后重启只要 `docker compose restart app`。

---

## 三、手动部署（想自己控制每一步）

### 1. 准备环境变量

```bash
cp .env.example .env
chmod 600 .env
```

至少要填这几项（都可以用 `openssl rand -hex 32` 生成）：

| 变量 | 说明 |
|---|---|
| `DB_PASSWORD` | 应用连库用的密码 |
| `DB_ROOT_PASSWORD` | MySQL root 密码（compose 起库时用） |
| `JWT_SECRET` | 会话签名密钥，**至少 32 字节** |
| `GATEWAY_MASTER_KEY` | 用户 API Key 的加密主密钥，**改了会导致已存的 Key 无法解密** |
| `AIBAR_BOOTSTRAP_PASSWORD` | 首个管理员账号密码 |

其余保持默认即可。

### 2. 起服务

```bash
docker compose up -d --build
docker compose logs -f app     # 看启动日志
```

容器入口会自动先跑迁移（`node src/migrate.js`）再起服务，迁移是幂等的。

### 3. 自检

```bash
curl http://127.0.0.1:3001/health
# {"ok":true,"service":"aibar-cloud",...}
```

---

## 四、反向代理（校内域名）

Nginx 示例：

```nginx
server {
    listen 80;
    server_name aibar.校内域名.edu.cn;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 20m;   # 校本资料上传
    }
}
```

有 HTTPS 就配上证书（内网可用学校自签 CA）。桌面端「网关地址」填 `https://aibar.校内域名.edu.cn`。

---

## 五、数据与备份

| 内容 | 位置 |
|---|---|
| MySQL 数据 | docker volume `aibar-cloud_aibar-db-data` |
| 更新安装包 | 仓库的 `public/` 目录（compose 以只读挂载进容器） |
| 配置文件 | 仓库的 `.env`（**不要提交到 git**） |

**备份数据库**：

```bash
docker compose exec -T db mysqldump -u root -p"$DB_ROOT_PASSWORD" \
  --single-transaction aibar_cloud > aibar-backup-$(date +%F).sql
```

**恢复**：

```bash
docker compose exec -T db mysql -u root -p"$DB_ROOT_PASSWORD" aibar_cloud < aibar-backup-2026-11-09.sql
```

**整机迁移**：拷 `.env` + `public/` + 上面那个 dump，在新机器 `docker compose up -d` 后导入 dump 即可。

---

## 六、升级

```bash
git pull
docker compose up -d --build     # 迁移幂等，重复跑安全
```

数据库迁移在 `src/migrations/`，全部幂等，可重复执行。

---

## 七、与公网部署的差别

| | 私有化 | 公网 |
|---|---|---|
| 认证方式 | `HALO_AUTH_MODE=local`（默认，不依赖 Halo） | 可选 local / halo-basic / halo-console |
| 诊断上报 | 默认**关闭** | 逐台开关，默认关 |
| 数据库 | compose 内的 MySQL 容器 | 服务器现有 MySQL 8.4 的独立 schema |
| 平台托管密钥 | **无**（任何部署形态都不托管） | 无 |
| 计费 | **无**。本项目是公益非盈利，不设额度、不卖 token | 无 |

> **关于商业化**：AiBAR 是公益非盈利项目。平台不替用户付费、不设额度、不做授权收费。
> 老师自己填厂商 API Key 即可；不会配置 API Key 的老师，平台后续会提供「购买 token 后直接用」的
> 公益通道，但**当前版本尚未上线**，且上线后也不会以盈利为目的。

---

## 八、常见问题

**Q：起不来，日志报数据库连不上？**
A：MySQL 容器要等 healthy 才起应用（compose 已配 `depends_on: service_healthy`）。
若本机 3306 已被占用，改 compose 里 `db` 的 `expose` 不影响，改应用侧 `DB_PORT` 即可。

**Q：老师看不到「下载更新」按钮？**
A：更新清单在 `public/update/latest.json`，需要带 `downloadUrl` 与 `sha256`。
私有化环境下把安装包放到 `public/releases/` 并在清单里写相对路径即可。

**Q：能接学校的 SSO / 统一身份认证吗？**
A：可以。认证层是独立模块（`src/services/halo-auth.js`），已支持 Halo Basic Auth 与
Halo Console 表单两种对接方式；接学校自己的 SSO 需要在该模块里加一个策略分支。

**Q：内存占用大概多少？**
A：Node 服务约 150–300 MB，MySQL 约 300–500 MB。4C8G 的机器足够支撑一个年级使用。

---

## 九、需要我们协助

私有化部署属于**按需适配**的范围，不是开箱即用的万能包：
如果贵校有特殊要求（SSO 对接、数据库类型、日志接入、离线更新分发），
请把需求发给我们，会按公益项目的方式免费或低优先协助处理。
