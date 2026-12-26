# AiBAR Vbeta-2 · 部署与验收手册

> 适用版本：`aibar-cloud` **Vbeta-3**（账号即空间 / 用户自带 Key / 预设目录 / **不设额度 + 用量看板**）· 桌面端 **`Valpha-fix18`**
> 更新日期：2026-11-08
> 交付物：
> - `aibar-cloud-vbeta.tar.gz` —— 云端代码（含 `src/ public/ .env.example`）
> - `AiBAR-Setup-Valpha-fix18.zip` —— 桌面端四件套（安装包 + 证书 + 信任脚本 + 说明）

---

## 0. 本版改了什么（对照用户六条要求）

| # | 要求原话 | 本版实现 |
|---|---|---|
| ① | 「用户唯一需要用到模型厂商的地方在 API KEY，剩下的模型内容回调地址，模型列表必须预设好」 | 网页上唯一输入框就是 Key；`baseUrl` / 上游 model id / 模型清单全部由 `catalog.js` 预置，前端拿不到 `baseUrl` |
| ② | 「AIBAR 改用账号密码登录的方式完成」 | 桌面端设置页「登录 / 注册新账号」双页签，账号 + 密码 + 确认密码；`IPC.CLOUD_REGISTER` 打通 |
| ③ | 「每一个用户注册都是独立的 API，选独立的模型」 | 注册即建独立空间（`tenants` + `accounts` + `user_prefs` + 配额），`user_keys` / `user_models` 按 `account_id` 隔离 |
| ④ | 「配色也有问题」 | 网页后台整体重做：浅色（`--bg:#f6f7f9` / `--brand:#2563eb`），去掉深色大色块与高饱和渐变 |
| ⑤ | 「全国推广三条硬规则，你就这样放在网页上？租户列表认证方式你就显示在网页上？」 | 全部下架。界面与接口层不出现「租户 / 认证模式 / 认证方式 / 全国推广 / 三条硬约束」，测试里有禁词断言守着 |
| ⑥ | 「无论如何点球出的都是图解，没有弹出实况窗，并且要加上去注册，输账密然后登录的」 | 点球触发收紧：`ppt` 要求 `slideshow === true`（真放映），`inClass` 只认 `am.phase === 'on-class'`；注册登录见 ② |

---

## 1. 部署实况（2026-11-08 已由 WorkBuddy 远程完成）

> 连接方式：`ssh -i ~/.ssh/aibar_key -p <SSH_PORT> root@<YOUR_SERVER_IP>`。
> `aibar.ty2c.com` 解析到 CDN/WAF（只通 80/443），**SSH 必须走 ECS 真实 IP + 端口 <PORT>**。

| 项 | 状态 |
|---|---|
| 部署路径 | `/opt/aibar-cloud` |
| 服务 | `systemctl status aibar-cloud` → `active (running)` |
| 数据库 | `0001` → `0005` 全部已跑；新增 `user_keys` / `user_models` / `user_prefs` / `user_prefs.daily_token_limit` / `limit_action` |
| 网页后台 | `http://<YOUR_SERVER_IP>:<PORT>/console/` → 200 |
| 认证模式 | 默认本地密码优先（`HALO_AUTH_MODE=local`），Halo 仍可切回 |

---

## 2. 升级步骤（幂等，可重复执行）

```bash
# 1. 备份
cd /opt && tar czf /root/aibar-cloud-backup-$(date +%m%d%H%M).tar.gz aibar-cloud

# 2. 传包（本机执行）
scp -i ~/.ssh/aibar_key -P <SSH_PORT> aibar-cloud-vbeta.tar.gz root@<YOUR_SERVER_IP>:/tmp/

# 3. 解包（服务器执行）
cd /opt && rm -rf aibar-cloud-new && mkdir aibar-cloud-new
tar xzf /tmp/aibar-cloud-vbeta.tar.gz -C aibar-cloud-new
# 保留原 .env 与 node_modules
cp /opt/aibar-cloud/.env /opt/aibar-cloud-new/.env
cp -r /opt/aibar-cloud/node_modules /opt/aibar-cloud-new/
mv aibar-cloud aibar-cloud-old-$(date +%m%d) && mv aibar-cloud-new aibar-cloud
cd aibar-cloud && npm ci --omit=dev

# 4. 迁移（0004 只建表；0005 只加列 + 清零旧额度，均幂等）
npm run migrate

# 5. 重启
systemctl restart aibar-cloud
sleep 2 && systemctl is-active aibar-cloud
curl -s http://127.0.0.1:<PORT>/health
```

### 0004 迁移做了什么

```sql
CREATE TABLE IF NOT EXISTS user_keys (
  id, account_id, provider, label, enc_api_key, is_active, created_at, updated_at,
  UNIQUE KEY uk_account_provider (account_id, provider)
);
CREATE TABLE IF NOT EXISTS user_models (
  id, account_id, model_key, route_name, provider,
  base_url, upstream_model, display_name, modality, is_enabled,
  UNIQUE KEY uk_account_model (account_id, model_key),
  UNIQUE KEY uk_account_route (account_id, route_name)
);
CREATE TABLE IF NOT EXISTS user_prefs (
  account_id, default_model_key, allow_client_pick, updated_at,
  PRIMARY KEY (account_id)
);
```

**纯增表，不 `ALTER`、不 `DROP`**，老数据零风险，测试里有断言守着。

### 0005 迁移做了什么

```sql
-- 1) 用户自设额度（NULL / 0 = 不限）
ALTER TABLE user_prefs ADD COLUMN daily_token_limit INT UNSIGNED NULL DEFAULT NULL;
-- 2) 超限行为：warn = 只提醒（默认），block = 到顶暂停
ALTER TABLE user_prefs ADD COLUMN limit_action VARCHAR(8) NOT NULL DEFAULT 'warn';
-- 3) 把历史遗留的硬额度全部清零 = 放开
UPDATE tenant_quotas SET daily_token_quota = 0 WHERE daily_token_quota > 0;
-- 4) 看板查询索引
ALTER TABLE usage_logs ADD KEY idx_user_time (user_id, created_at);
```

每条 `ALTER` 前都用 `information_schema` 判断列/索引是否存在，**可反复执行**。
不删表、不改列类型、不动 `usage_logs` 已有字段。

> 这一步的语义变化：`tenant_quotas.daily_token_quota` 从「强制上限」变成「0 = 不限量」。
> 平台不再限制任何人，额度完全由用户自己在网页上设。

---

## 3. 验收清单（逐条命令，逐条对结果）

### 3.1 服务与静态资源

```bash
systemctl is-active aibar-cloud                       # active
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:<PORT>/console/   # 200
```

### 3.2 自助注册（这是本版核心）

```bash
curl -s -X POST http://127.0.0.1:<PORT>/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"demo0921","password":"<DEMO_PASSWORD>","displayName":"演示账号"}'
```

> 字段名是 `username`（与登录接口一致）。`loginName` 只用于管理员建号 `/api/auth/admin-create`。

**期望**：`ok:true` + `token`（约 170 字符）+ `user.role = "owner"`。
重复注册同名 → **400**「账号「demo0921」已被注册」。

### 3.3 空间初始化

```bash
TOKEN=<上一步的 token>
curl -s http://127.0.0.1:<PORT>/api/me/space -H "Authorization: Bearer $TOKEN"
```

**期望**：
- `models` 里有 17 个预设模型、6 家厂商
- 所有 `ready:false`（还没填 Key）
- `isPlatformAdmin:false`

### 3.4 只填 Key、不填地址

```bash
curl -s -X POST http://127.0.0.1:<PORT>/api/me/keys \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"provider":"siliconflow","apiKey":"sk-abcdefghijklmnop0000"}'
```

**期望**：返回 `sk-a****0000`（**脱敏，明文绝不回显**）。
传未知厂商（如 `provider:"foo"`）→ **400**「未知的模型厂商」。

### 3.5 启用模型 / 跨厂商拦截

```bash
# 已配 Key 的厂商 → 成功
curl -s -X POST http://127.0.0.1:<PORT>/api/me/models/sf-qwen3-vl-32b \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"enabled":true}'

# 没配 Key 的厂商 → 400
curl -s -X POST http://127.0.0.1:<PORT>/api/me/models/oa-gpt-4o-mini \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"enabled":true}'
```

**期望**：第一条 200；第二条 **400**「请先填写「OpenAI」的 API Key，再启用该厂商的模型」。

### 3.6 终端配置不含任何密钥与地址

```bash
curl -s "http://127.0.0.1:<PORT>/api/v1/config" -H "Authorization: Bearer $TOKEN"
```

**期望**：`ok` / `version` / `user` / `models` / `defaultSceneModel` / `subjects` / `features` / `quota` / `pendingProviders`。

`models` 是**扁平数组**（只含该用户自己启用且有 Key 可解的模型），不是对象：

```json
{
  "ok": true,
  "version": 1762500000000,
  "user": { "id": 12, "loginName": "zhang.li", "displayName": "张老师" },
  "models": [ { "key": "sf-qwen3-vl-32b", "name": "Qwen3-VL 32B", "modality": "scene", "ready": true } ],
  "defaultSceneModel": "sf-qwen3-vl-32b",
  "subjects": ["physics", "chemistry", "..."],
  "features": { "allowTeacherModelPick": false, "consoleUrl": "https://.../console/" },
  "quota": { "quota": 200000, "used": 0, "remaining": 200000, "date": "2026-11-08" },
  "pendingProviders": ["OpenAI", "智谱 GLM"]
}
```

**必须没有**：`tenant`、`authMode`、`subjectPolicies`、`apiKey`、`base_url`、`upstream_model`。

### 3.7 删 Key → 该厂商模型自动停用

```bash
curl -s -X DELETE http://127.0.0.1:<PORT>/api/me/keys/siliconflow \
  -H "Authorization: Bearer $TOKEN"
curl -s http://127.0.0.1:<PORT>/api/me/models -H "Authorization: Bearer $TOKEN"
```

**期望**：硅基流动那组模型全部回到 `enabled:false`。

### 3.8 网页禁词

```bash
curl -s http://127.0.0.1:<PORT>/console/ \
  | grep -E '租户|认证模式|认证方式|全国推广|三条硬约束' && echo '失败：有禁词' || echo '通过：无禁词'
```

### 3.9 平台管理员

用 `BOOTSTRAP_USERNAME` 对应的账号登录 → `/api/me/space` 返回 `isPlatformAdmin:true`。
`/api/admin/overview` 返回 `accounts` / `usersWithKey` / `userModels` / `platformRoutes` / `platformKeys`，**不含** `tenants` / `authMode` / `haloBaseUrl`。

### 3.10 真实调通（平台额度兜底）

```bash
curl -s -X POST http://127.0.0.1:<PORT>/api/v1/generate \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"messages":[{"role":"user","content":"讲一下牛顿第二定律"}],"subject":"physics"}'
```

**期望**：真实模型回复（不是 mock），响应里 `routeSource` 为 `user-first` / `user-pick` / `platform-fallback` 之一。

### 3.11 额度：平台不设限，用户可自设提醒

```bash
# 新注册账号默认不限量
curl -s "http://127.0.0.1:<PORT>/api/me/limit" -H "Authorization: Bearer $TOKEN"
# 期望：{"limit":{"tokens":null,"action":"warn"}, ...}

# 设一个每日 5 万的上限，且只提醒
curl -s -X PUT "http://127.0.0.1:<PORT>/api/me/limit" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"tokens":50000,"action":"warn"}'
# 期望：{"ok":true,"limit":{"tokens":50000,"action":"warn"}}

# 太小会被拒绝
curl -s -X PUT "http://127.0.0.1:<PORT>/api/me/limit" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"tokens":5000}'
# 期望：400「每日上限至少 10,000 tokens；想完全不限就留空」

# 取消上限
curl -s -X PUT "http://127.0.0.1:<PORT>/api/me/limit" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"tokens":null}'
```

**关键语义**：`tokens: null` = 不限量。设了上限但 `action: "warn"` 时，**照样放行**，只在看板和响应里提示。
只有用户自己选了 `action: "block"`，超限才会 429。

### 3.12 用量看板

```bash
curl -s "http://127.0.0.1:<PORT>/api/me/usage?days=14" -H "Authorization: Bearer $TOKEN"
```

**期望**：`today` / `month` / `total` / `days`（14 条，缺失日期补 0）/ `models` / `tasks` / `limit` / `currency: "CNY"`。

真实调用一次再查：

```bash
curl -s -X POST "http://127.0.0.1:<PORT>/api/v1/generate" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"一句话说清牛顿第二定律","subject":"physics","task":"chat"}'
# 记下返回的 cost（元）

curl -s "http://127.0.0.1:<PORT>/api/me/usage?days=7" -H "Authorization: Bearer $TOKEN"
# 期望：today.tokens / today.cost 与上一步吻合，models 里出现该模型的中文名
```

> 注意：线上走 CDN 时**必须带 `_t=<时间戳>`**，否则会命中 CDN 上同 URL 的旧缓存。
> 网页前端已自动加，手测时要自己加。

### 3.13 清理测试账号

```bash
mysql -u aibar -p aibar_cloud -e "
  SET @aid := (SELECT id FROM accounts WHERE login_name='demo0921');
  DELETE FROM usage_logs  WHERE user_id = @aid;
  DELETE FROM user_keys   WHERE account_id = @aid;
  DELETE FROM user_models WHERE account_id = @aid;
  DELETE FROM user_prefs  WHERE account_id = @aid;
  DELETE FROM accounts    WHERE id = @aid;"
```

> `usage_logs` 也要一起删，否则看板的「累计」会留着这个测试账号的痕迹。

---

## 4. 自动化测试

### 云端

```bash
cd /workspace/aibar-cloud && node --test tests/*.test.mjs
```
**结果**：`37 pass / 0 fail`（`vbeta.local` 22 + `vbeta.usage` 14 + `gateway.local` 1 套）

**账号与空间**
- 预设目录 6 厂商 / 17 模型，每个模型都能找到对应厂商
- `publicCatalog()` 不含 `baseUrl`
- 0004 只有 `CREATE TABLE`；0005 只加列 + 清额度 + 建索引
- Key 脱敏、厂商白名单
- 注册建独立空间，接口层无「租户」
- 网页无禁词

**额度与账单**
- 17 个模型全带单价；`estimateCost` 按元 / 百万 token 折算
- 注册写 0（不限），代码里不再有写死的 200000
- `checkQuota` 无上限直接放行，只有 `block` 才抛错
- 自设上限 10,000 / 50,000,000 边界校验，`action` 白名单
- 看板只读、补齐日期、按天 / 按模型 / 按用途
- 网关带 `limitNotice` 与 `currency: CNY`
- 网页有「不限量 / 设上限」「只提醒 / 到顶暂停」，明说平台不限制
- 暗色变量完整、跟随系统、记忆选择

### 桌面端

```bash
cd /workspace/AiBAR-Valpha-fix15/source
npm run typecheck                    # 通过
npm test                             # 1326 tests / 45 suites / 0 fail
node --test tests/ball-tap-gate.test.mjs   # 13 / 13 pass
node --test tests/vbeta-cloud.test.mjs     # 11 / 11 pass
npm run build                        # 通过
```

---

## 5. 认证模式怎么切

`/opt/aibar-cloud/.env`：

```
HALO_AUTH_MODE=local        # 只认本地密码（默认，推荐）
HALO_AUTH_MODE=halo-basic   # 本地密码 → Halo Basic
HALO_AUTH_MODE=halo-console # 本地密码 → Halo 控制台登录
```

改完 `systemctl restart aibar-cloud`。

> **无论哪一档，本地密码都排在最前面。**
> 原因：本站注册的用户在 Halo 里不存在，如果先问 Halo，这批人永远登不进来。
> Halo 现在只做「身份源」，可以做配置库——这句话的意思是账号体系不绑死在 Halo 上，不是反过来。

---

## 6. 加厂商 / 加模型

只改 `src/services/catalog.js`，一个文件两处：

```js
// 一处：厂商
{ id: 'newprov', name: '新厂商',
  baseUrl: 'https://api.newprov.com/v1',
  keyHint: 'sk-...', consoleUrl: 'https://newprov.com/keys' },

// 另一处：模型
{ key: 'np-model-a', provider: 'newprov',
  model: 'vendor/model-a', name: 'Model A',
  modality: 'scene', note: '用途说明' },
```

重启服务。网页「API 密钥」页自动出现该厂商卡片，「我的模型」页自动出现该模型开关，桌面端 `/api/v1/config` 同步。

**不需要改数据库，不需要改前端，不需要重新打包桌面端。**

---

## 7. 桌面端 fix18 安装

1. 先双击 **`安装前先运行.cmd`**（导入自签代码签名证书，需管理员权限，会弹一次确认）
2. 再双击 **`AiBAR-Setup-Valpha-fix18.exe`**
3. 打开 AiBAR → 设置 → 模型 → 「云端」卡片 → **注册新账号** 或 **登录**
4. 登录后到网页后台（`http://<YOUR_SERVER_IP>:<PORT>/console/`）填自己的 Key、勾自己的模型

签名校验：

```bash
osslsigncode verify -in AiBAR-Setup-Valpha-fix18.exe \
  -CAfile aibar-fix18-cert.cer
# Signature verification: ok / Succeeded
```

证书指纹 `SHA256 = 8fee0b69273d9591391bafb19613ce8a815b672c83a6d728ea227ecdaaeaf1b5`（与 `cert-fix3/aibar-sign.crt` 逐字节一致）。

---

## 8. 故障排查

| 现象 | 原因 | 处理 |
|---|---|---|
| 注册后登录提示密码错 | 老部署的 `verifyCredentials` 先问 Halo | 确认 `halo-auth.js` 里本地密码判断在 Halo 分支之前 |
| 勾了模型但调不通 | `usableModelsOf` 写成了 `JOIN user_keys` | 必须是两个 `EXISTS`（用户 Key 或平台 Key） |
| `pendingProviders` 列了全部厂商 | 没过滤 `shared` | 加 `!m.shared` |
| 网页看板显示 0，但确实调用过 | CDN 缓存了同 URL 的旧响应（`no-store` 被忽略） | 前端 GET 已自动带 `_t=<时间戳>`；手测时自己加 `?_t=$(date +%s)` |
| 看板上「今日消耗」和「钱」对不上 | 单价表在 `catalog.js`，改价后老记录不会重算 | 历史 `cost_usd` 是写入时的价格，属预期 |
| 设了上限还是能一直用 | `limit_action` 是 `warn`（只提醒） | 这是默认且推荐行为；要真拦就选「到顶暂停」 |
| 到上限被拒 429 | 用户自己选了 `block` | 让他在网页「使用情况 → 额度提醒」改回「只提醒」 |
| 看板里模型名是一长串英文 | 老记录写的是上游 id | 新记录已存中文显示名；老数据不回溯 |
| 桌面端拿不到模型 | `/api/v1/config` 报错 | 看 `journalctl -u aibar-cloud -n 50` |
| 点球还是出图解不弹实况窗 | PPT 没真全屏放映 | 本版要求 `slideshow === true`；若窗口枚举失败（`probeOk === false`）才退回进程信号 |

---

## 9. 边界声明（不要越过）

1. **Key 只在服务端**。终端配置里没有 `apiKey`，也没有 `base_url`。改这一点等于推翻整个安全模型。
2. **用户不能填地址**。只能从 `catalog.js` 勾模型。想加模型 → 改 `catalog.js`。
3. **界面不出现内部信息**。租户、认证模式、推广规则一律不上网页。
4. **`tenants` 表继续存在**，只作数据隔离实现，不改名、不暴露。
5. **平台不给任何人设额度**。`daily_token_quota = 0` 就是「不限量」。想控只能用户自己设，且默认「只提醒」。
6. **看板只读**。它不写任何表，也不能反过来影响计费；记账在网关里完成。
