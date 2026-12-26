# AiBAR 云端底座（Vbeta-2）

AiBAR 桌面端的账号、模型与用量底座。**每个注册用户就是一个独立空间**：自己的账号、自己的 API Key、自己勾选的模型，互不干扰。

---

## 一、三条设计边界（不可动摇）

| 边界 | 含义 |
|---|---|
| **用户只填 API Key** | 网页上唯一的输入框就是各厂商的 Key。`baseUrl`、上游 `model` id、模型清单全部由 `src/services/catalog.js` 预置，用户不可见、不可填、不可改。 |
| **一个账号 = 一套独立配置** | 注册即建独立空间：独立 `user_keys`、独立 `user_models`。A 用户的 Key 与模型选择对 B 用户完全不可见。 |
| **平台不设额度** | 新用户额度为 0 = 不限量。想控就自己设一个每日上限，并自己决定是「只提醒」还是「到顶暂停」。看板只负责把 token 和钱算清楚。 |
| **终端永不接触 Key** | 桌面端拿到的配置里没有 `apiKey`、没有 `base_url`。网关在服务端解密 Key、在服务端发起上游调用，只把结果回传给终端。 |

数据层仍然用 `tenants` 表做隔离（实现细节），但**接口层与界面层不出现「租户」二字**。

---

## 二、目录

```
src/
├── services/
│   ├── catalog.js        ← 预设厂商 + 预设模型的唯一真源（改这里 = 加模型）
│   ├── user-space.js     ← 注册 / 用户 Key / 用户模型 / 用户选路（核心）
│   ├── providers.js      ← 上游调用；Key 解析「用户优先、平台兜底」
│   ├── halo-auth.js      ← 认证：本地密码优先 → Halo
│   ├── accounts.js       ← 账号查询与登录名归一化
│   ├── crypto-aes.js     ← Key 落库加密（AES-256-GCM）
│   ├── crypto-jwt.js     ← 会话令牌
│   └── usage.js          ← 限流 / 用量记账 / 看板聚合 / 自设额度
├── routes/
│   ├── auth.js           ← 登录 / 注册 / 改密 / 登出
│   ├── me.js             ← 「我的空间」全部接口
│   ├── runtime.js        ← 下发给桌面端的配置
│   ├── gateway.js        ← 模型网关（终端唯一出口）
│   ├── admin-console.js  ← 平台管理员概览
│   └── web.js            ← 网页后台静态托管
├── migrations/
│   ├── 0001_init.sql
│   ├── 0002_gateway.sql
│   ├── 0003_accounts.sql
│   └── 0004_user_space.sql   ← 用户 Key / 用户模型 / 偏好
└── server.js
public/console/index.html   ← 单文件后台（零依赖，内联 CSS/JS）
```

---

## 三、注册与登录

### 自助注册（网页 / 桌面端都可以）

```http
POST /api/auth/register
{ "username": "zhang.li", "password": "********", "displayName": "张老师" }
```

一个事务里完成四件事：

1. `tenants` 插一行（`slug = space-<login>`，`plan = personal`）
2. `accounts` 插一行（`role = owner`，`auth_source = local`，密码 bcrypt）
3. `user_prefs` 插一行（`allow_client_pick = 0`）
4. `tenant_quotas` 插一行（`daily_token_quota = 0`，即**不限量**）

返回 JWT + 用户信息，并直接下发 `Set-Cookie`，注册完即为登录态。

### 登录

```http
POST /api/auth/login   { "username": "...", "password": "..." }
```

`verifyCredentials()` 的判定顺序：

1. **本地密码**（`accounts.password_hash`）—— 注册用户走这条，**不依赖 Halo 里有没有这个人**
2. `HALO_AUTH_MODE=halo-basic` → Halo Basic 认证
3. `HALO_AUTH_MODE=halo-console` → Halo 控制台登录接口
4. `HALO_AUTH_MODE=local` → 只认本地密码

> 关键：本地密码放在最前面。否则「在本站注册、但 Halo 里不存在」的账号永远登不进来。

---

## 四、「我的空间」接口

全部要求 `Authorization: Bearer <token>`（或 cookie）。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/catalog` | 预设厂商 + 预设模型（**不含 baseUrl**） |
| GET | `/api/me/space` | 我的 Key 状态、我的模型、今日用量、是否平台管理员 |
| GET | `/api/me/usage?days=14` | 用量看板：今日 / 本月 / 累计、按天、按模型、自设额度 |
| GET | `/api/me/limit` | 读自设额度 |
| PUT | `/api/me/limit` | `{ tokens, action }` 写自设额度，`tokens: null` = 取消 |
| GET | `/api/me/keys` | 我填了哪些厂商的 Key（脱敏） |
| POST | `/api/me/keys` | `{ provider, apiKey, label? }` 保存 Key |
| DELETE | `/api/me/keys/:provider` | 删除某厂商 Key（该厂商模型自动停用） |
| GET | `/api/me/models` | 预设模型清单 + 我的启用状态 |
| POST | `/api/me/models/:key` | `{ enabled: true/false }` 启用/停用 |
| PUT | `/api/me/profile` | 改显示名 |
| PUT | `/api/me/prefs` | `{ defaultModelKey, allowClientPick }` |
| POST | `/api/auth/password` | 改密码（需旧密码） |

### Key 的存储与回显

- 落库前用 `AES-256-GCM` 加密（`enc_api_key`），密钥来自 `APP_SECRET`
- 接口**只回脱敏串**：`sk-abcd...wxyz → sk-a****wxyz`
- 同一账号同一厂商只有一把有效 Key（`UNIQUE (account_id, provider)`）

### 启用模型的校验

```js
// user-space.js::setUserModel
const [keys, shared] = await Promise.all([keyProvidersOf(accountId), platformProviders()]);
if (!keys.includes(m.provider) && !shared.includes(m.provider)) {
  throw new Error(`请先填写「${p.name}」的 API Key，再启用该厂商的模型`);
}
```

`base_url` 与 `upstream_model` 一律从 `catalog.js` 取，**请求体里给什么都不看**。

---

## 五、调用链路：Key 怎么选、模型怎么选

```
桌面端 POST /api/v1/generate
   └─ gateway.js
        ├─ 1. resolveUserSceneRoute(uid, { subject, requestedKey })
        │      只用该用户「已启用 + 有 Key 可解」的模型
        │      source: user-pick / user-default / user-first
        ├─ 2. 没有 → resolveSceneRoute() 平台公共路由
        │      source: subject-policy / tenant-default / fallback
        └─ 3. callModel({ route, accountId: uid })
               └─ activeKeyForProvider(provider, accountId)
                    ├─ 先查 user_keys（用户自己的）
                    └─ 再查 provider_keys（平台托管兜底）
```

- 用户自己的模型**优先**，平台路由只在用户没有可用模型时接手。
- 平台托管 Key 是兜底，保证新注册、还没填 Key 的人也能把流程跑通（走平台额度）。
- 终端传上来的 `model` 字段只作为「建议」，最终用哪个由服务端解析结果决定。

### 可用模型的双重判定

```sql
SELECT m.* FROM user_models m
WHERE m.account_id = ? AND m.is_enabled = 1
  AND ( EXISTS (SELECT 1 FROM user_keys k
                WHERE k.account_id = m.account_id AND k.provider = m.provider AND k.is_active = 1)
     OR EXISTS (SELECT 1 FROM provider_keys pk
                WHERE pk.provider = m.provider AND pk.is_active = 1) )
```

> 这里必须是两个 `EXISTS`，不能写成 `JOIN user_keys`。否则「平台有额度、用户没配 Key」的人即使勾了模型也调不通。

---

## 六、额度与账单（平台不设限）

### 原则

平台**不给任何人设额度**。新注册账号 `daily_token_quota = 0`，含义是「不限量」。
想控制花销，由用户自己在网页上设，并且自己选强度：

| `limit_action` | 行为 |
|---|---|
| `warn`（默认） | 到上限只提示，**照常放行** |
| `block` | 到上限拒绝新请求，第二天 0 点自动恢复 |

`user_prefs.daily_token_limit` 为 `NULL` / `0` 时表示不设上限。
设了值就必须 ≥ 10,000，≤ 50,000,000（防手滑）。

### 判定顺序（`checkQuota`）

```
没有自设上限            → { limited: false }            放行
有上限、未超            → { limited: true, over: false } 放行
有上限、超了、warn      → { limited: true, over: true }  放行 + limitNotice 提示
有上限、超了、block     → 抛 UsageError                  429（这是用户自己选的）
```

> 唯一的硬限制是**每分钟请求数**（默认 120），那是防脚本刷的保护，与额度无关。

### 账单怎么算

单价写在 `catalog.js` 每个模型的 `price: { in, out }`，单位是**元 / 百万 token**（人民币）。
`providers.js::estimateCost()` 从 catalog 读单价，网关每次调用后把金额写进 `usage_logs.cost_usd`
（列名沿用旧字段，语义已是人民币元，避免动老表）。

一次点球的量级：约 3k 输入 + 1.5k 输出 ≈ **0.011 元**。

### 看板数据

`GET /api/me/usage?days=14` 返回：

| 字段 | 内容 |
|---|---|
| `today` | 今日 tokens / 金额 / 次数 + 当日额度快照 |
| `month` | 本月累计 |
| `total` | 开号以来累计（带 `since`） |
| `days[]` | 最近 N 天，**缺失日期补 0**，用于画柱状图 |
| `models[]` | 近 30 天按模型聚合，回答「钱花在哪儿」 |
| `tasks[]` | 近 30 天按用途（scene / chat）聚合 |
| `limit` | `{ tokens, action }`，`tokens: null` 即不限量 |

看板是**只读**的，不写任何表。

### 缓存

个人数据不能被缓存。三道措施：

1. 服务端 `onSend` 统一下发 `Cache-Control: no-store, private, no-transform`
2. 同时下发 `Vary: Authorization`，防止前置 CDN 忽略 `no-store` 时把 A 的看板给 B
3. 前端所有 GET 自动带 `_t=<时间戳>`，绕开 CDN 上的历史缓存条目

> 第三条是必须的。实测线上 CDN 会忽略 `no-store` 缓存 `/api/me/usage?days=7`，
> 不绕的话刚花的钱要等缓存过期才看得到。

---

## 七、加厂商 / 加模型（唯一入口）

只改 `src/services/catalog.js`，不要动别的地方。

```js
// 1. 加厂商
export const PROVIDERS = [
  { id: 'siliconflow', name: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    keyHint: 'sk-...', consoleUrl: 'https://cloud.siliconflow.cn/account/ak' },
  // ← 新厂商加在这
];

// 2. 加模型
export const MODELS = [
  { key: 'sf-qwen3-vl-32b', provider: 'siliconflow',
    model: 'Qwen/Qwen3-VL-32B-Instruct', name: 'Qwen3-VL 32B',
    modality: 'scene', note: '识图 + 实验场景，性价比高' },
  // ← 新模型加在这，key 全局唯一
];
```

改完重启服务即可，网页与桌面端同时生效（`/api/catalog` 与 `/api/v1/config` 都从这里读）。

`modality` 取值：`scene`（识图 + 场景理解）/ `text`（纯文本）。

当前预设：**6 家厂商 / 17 个模型**（硅基流动、阿里百炼、DeepSeek、Moonshot、智谱、OpenAI）。

---

## 八、下发给桌面端的配置

`GET /api/v1/config`：

```json
{
  "ok": true,
  "version": 1730999999999,
  "user":  { "id": 12, "loginName": "zhang.li", "displayName": "张老师" },
  "models": [ { "key": "sf-qwen3-vl-32b", "name": "Qwen3-VL 32B",
                "modality": "scene", "ready": true } ],
  "defaultSceneModel": "sf-qwen3-vl-32b",
  "subjects": ["physics", "chemistry", "..."],
  "features": { "allowTeacherModelPick": false, "consoleUrl": "http://..." },
  "quota": { "used": 1234, "limit": 0, "unlimited": true, "percent": null },
  "pendingProviders": ["OpenAI"]
}
```

**刻意不包含**：`tenant`、`authMode`、`subjectPolicies`、`apiKey`、`base_url`、`upstream_model`。

---

## 九、部署

```bash
# 1. 依赖
npm ci --omit=dev

# 2. 环境变量（/opt/aibar-cloud/.env）
APP_SECRET=<32+ 字节随机串>
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=aibar
DB_PASSWORD=****
DB_NAME=aibar_cloud
HALO_AUTH_MODE=local          # local | halo-basic | halo-console
HALO_BASE_URL=http://127.0.0.1:8090
PORT=<PORT>
BOOTSTRAP_USERNAME=<平台管理员登录名>

# 3. 迁移（幂等，可反复跑）
npm run migrate

# 4. 启动
systemctl restart aibar-cloud
curl -s http://127.0.0.1:<PORT>/health
```

`BOOTSTRAP_USERNAME` 决定谁是**平台管理员**（网页多一个「用户管理」页签，能看全局用量与平台托管 Key 状态）。普通注册用户看不到这个页签。

> 平台管理员 ≠ 特殊账号体系。管理员也是从 `/api/auth/register` 注册出来的普通账号，只是登录名恰好等于 `BOOTSTRAP_USERNAME`。

---

## 十、网页后台

`public/console/index.html`，单文件，零构建，零外部依赖。

页签（普通用户 5 个）：

| 页签 | 内容 |
|---|---|
| 我的模型 | 按厂商分组，开关启用；未配 Key 且平台无额度的置灰 |
| API 密钥 | 一厂商一卡片，只有 Key 一个输入框 + 「在 XX 控制台获取」外链 |
| 使用情况 | 看板：今日 / 本月 / 累计的 token 与金额，近 14 天柱状图，按模型明细，额度提醒设置 |
| 桌面端 | 登录状态、重新同步配置 |
| 账号 | 改显示名、改密码 |

平台管理员多一个「用户管理」页签（总账号数、已配 Key 人数、模型启用数、平台 Key 状态）。

界面里**不出现**：租户、认证模式、认证方式、内部推广规则。

---

## 十一、测试

```bash
node --test tests/*.test.mjs
# vbeta.local.test.mjs  22 项  账号即空间 / 预设目录 / 禁词 / Key 脱敏
# vbeta.usage.test.mjs  14 项  单价 / 不设额度 / 自设上限 / 看板 / 缓存
# gateway.local.test.mjs 1 套  场景 prompt / 计费 / 科目映射
```

覆盖面：

**账号与空间**
- `catalog.js` 预设完整性（6 厂商 / 17 模型，每个模型都能归属到厂商）
- 迁移 `0004` 只 `CREATE TABLE`；`0005` 只加列 + 清零旧额度 + 建索引，均幂等
- Key 不落明文、只回脱敏串、厂商必须在预设清单内
- 注册即建独立空间，两个账号互不可见
- 网页 HTML 不出现「租户 / 认证模式 / 认证方式 / 全国推广 / 三条硬约束」
- 终端配置不含 `apiKey` / `base_url`

**额度与账单**
- 17 个模型全部带单价，量级合理（0–200 / 0–300 元每百万）
- `priceOf` 三种入参都能命中；`estimateCost` 按「元 / 百万 token」算，1M 输入 = ¥1.5
- 注册写 `daily_token_quota = 0`，代码里不再出现写死的 200000
- `checkQuota` 无上限直接放行；只有 `action === 'block'` 才抛错
- 自设上限有 10,000 / 50,000,000 上下限；`action` 白名单；0/空落 NULL
- 看板只读、补齐缺失日期、按天 / 按模型 / 按用途都给全
- 网关响应带 `limitNotice` 与 `currency: 'CNY'`
- 网页有「不限量 / 设上限」「只提醒 / 到顶暂停」，且明说平台不限制
- 暗色变量完整、跟随系统、记忆选择
