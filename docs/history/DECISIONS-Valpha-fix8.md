# Valpha-fix8 决策记录 —— 图解出图配置同构 / 超时真因 / 点球一次到位 / 实验台改侧边栏

> 2026-11-06。需求原话三条：
> **「它一直提示请求超时……你这个位置有问题，我说过必须每一个都要 API KEY 模型厂模型列表连接测试，请修复」**
> **「修复一下逻辑：在 PP 放映过程中，我点开球就自动让 AI 生成题解了，不要再点第二遍！」**
> **「我想要的效果最好是一个类似于实况窗，边栏，这种就可以了……（只是参考示例！！！！）」**
>
> 本文件随源码包交付；对外报告见 `/workspace/REPORT-Valpha-fix8-EXE.md`。

---

## D1 · 「请求超时」不是老师填错了位置，是代码把出图请求发错了端点

老师第一反应是「我估计是位置有问题」。这个判断是合理的——但真正的根因在代码里，而且是两层：

### ① 出图走了聊天模型的服务商

`generateImage()` 调的是 `configFor('chat', model)`。于是当语言模型是 DeepSeek、图解模型填的是
`Qwen/Qwen-Image-Edit` 时，请求实际变成：

```
POST https://api.deepseek.com/v1/images/generations
     { "model": "Qwen/Qwen-Image-Edit", ... }
```

DeepSeek 没有 `/images/generations` 这个端点。表现不是「404 立刻返回」，而是**连接挂起直到超时**——
用户看到的正是「一直提示请求超时」，而不是「模型不存在」。这一层不看代码绝对猜不到。

修法是给 `imagegen` 一个**独立的模态**，与 `chat / vision / voice` 平级：

```ts
if (modality === 'imagegen') {
  const ig = s.imageGen ?? { enabled: false, model: '', size: '1024x1024' };
  const explicitBase = (ig.baseUrl ?? '').trim();
  const baseUrl = explicitBase || (s.baseUrl ?? '').trim();
  const canShareKey = !explicitBase || sameOrigin(explicitBase, s.baseUrl);
  const apiKey = (ig.apiKey ?? '').trim() || (canShareKey ? (s.apiKey ?? '').trim() : '');
  if (!apiKey) throw new Error(`图解图像模型的 API Key 未配置：…`);
  return { baseUrl, apiKey, model: model || (ig.model ?? '').trim() || (s.model ?? '').trim(), … };
}
```

### ② 跨服务商不许共享 Key —— 但同源时要允许回落

`sameOrigin()` 是这条边界：填了独立地址、且与语言模型不是同一家 → **绝不**回落到语言模型的 Key。
否则老师配了「语言模型 DeepSeek、出图百炼」，程序会拿 DeepSeek 的 Key 去请求百炼，
返回 401，而错误信息里写的是「Key 无效」——又是一个查半天的问题。

反过来，如果没填独立地址（或填的与语言模型同源），允许回落：这是「我只配一份」的合理场景，
不给回落就等于强迫老师重复粘贴两次 Key。

### ③ 超时预算：20 秒对视觉读整屏是必然失败

`LAB_AI_TIMEOUT_MS` 原为 `20_000`。实测视觉模型读一张整屏截图需要 **25–60 秒**（模型侧要
先做 OCR 式的版面理解，再推理）。20 秒的上限意味着**功能在最理想的网络下也有一半概率失败**——

```
LAB_AI_TIMEOUT_MS = 90_000;   // 原 20_000
```

出图更慢（`/images/generations` 常见 30–120 秒），单独给 **180 秒**。

### ④ 截图像素：4K 原图先把超时预算吃掉一半

4K 屏截图存 PNG 是 8–12MB，base64 再涨 33%，约 11–16MB 要上传。小带宽下光传输就 20 秒起。

新增 `visionSizedDataUrl()`：最长边超过 **1600** 就先 `nativeImage.resize()` 再编码；
读不出图（文件损坏 / 编码不支持）时退回原图，并打印一条警告，不静默丢图。

> 为什么是 1600 而不是 1024：1080p 屏幕截图最长边 1920，缩到 1600 只掉 17%，
> 板书小字仍然可辨；缩到 1024 会把「f(x)=x²+2x」这类下标缩糊。这是「模型能不能读对」
> 与「上传要多久」的折中，选在 1600 是因为 1024 在实测里会把 4 号字以下的公式读错。

### ⑤ 错误信息必须说清「哪家的哪个模型」

原来的超时提示只有一句「请求超时」。现在：

```
请求超时：等了 90 秒没有返回（api.deepseek.com / qwen-image-edit）。
请确认该模型支持图像输入，或换更快的模型。
```

非 2xx 同样带 `status + host/model + 响应体片段`。老师拿这句就能判断是 Key 错了、
模型名错了，还是这家根本不支持出图——不需要来问我。

---

## D2 · 每个模态都必须四件套齐全：提供商 / 地址 / Key / 模型 + 测试连接 + 获取列表

老师原话「**每一个都要 API KEY 模型厂模型列表连接测试**」。检查发现「图解（图像生成）」
当时只有一个模型下拉（`CapabilityModelSelect`），没有提供商、没有地址、没有 Key、
没有「测试连接」、没有「获取模型列表」。

这不是「少几个输入框」，而是**老师没法自己验证配置对不对**——那正是「超时」问题查不下去的原因。

改法：整块换成 `ModalityModel modality="imagegen"`，与 `chat / vision / voice` 三块**完全同构**：

| 能力 | chat | vision | voice | diagram | imagegen |
| --- | --- | --- | --- | --- | --- |
| 提供商预设 | ✅ | ✅ | ✅ | ✅ | ✅（本轮新增） |
| 接口地址 | ✅ | ✅ | ✅ | ✅ | ✅ |
| API Key | ✅ | ✅ | ✅ | ✅ | ✅ |
| 模型下拉 | ✅ | ✅ | ✅ | ✅ | ✅ |
| 测试连接 | ✅ | ✅ | ✅ | ✅ | ✅ |
| 获取模型列表 | ✅ | ✅ | ✅ | ✅ | ✅ |
| 回落到主语言模型 | ✅ | ✅ | ✅ | ✅ | ✅ |

`IMAGEGEN_PROVIDER_PRESETS` 收录四家实测可用的出图服务：

| 预设 | 接口地址 | 模型 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | `gpt-image-1` / `dall-e-3` / `dall-e-2` |
| 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-image` / `qwen-image-edit` / `wanx2.1-t2i-turbo` / `wanx2.1-t2i-plus` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen-Image` / `Qwen/Qwen-Image-Edit` / `Kwai-Kolors/Kolors` / `FLUX.1-schnell` / `Tongyi-MAI/Z-Image-Turbo` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | `cogview-4` / `cogview-3-flash` |
| 自定义 | — | — |

### 「获取模型列表」要按能力过滤

图像生成端点返回的清单里混着向量模型、重排模型。若不过滤，老师从列表里挑一个
`bge-m3` 去出图，又是一个 400。所以 `fetchModels` 里按能力标签过滤：

```ts
const capability: ModelCapability | null =
  modality === 'vision' || modality === 'diagram' ? 'vision'
    : modality === 'imagegen' ? 'imagegen' : null;
```

同时三种能力标签（图像输入 / 出图 / 语音转写）的提示文案要分别写清楚，
不能统一写「该模型不支持图像」。

### 「图解」这一块为什么不能只写「跟随语言模型」

其他三块都可以一句「跟随语言模型」带过，出图不行——**聊天模型几乎都不出图**。
所以这一块的说明文字改成显式警告：

> 出图是独立端点（`/images/generations`），与聊天模型不是同一家、Key 也不通用：
> 想用百炼出图就选「阿里云百炼」并填百炼的 Key，不要拿 DeepSeek 的 Key 去顶。

---

## D3 · 点球一次就出题解：把「第二步」删掉，不是把它变快

老师原话：「我点开球就自动让 AI 生成题解了，不要再点第二遍！」

fix7 里，点球只是**打开实验台**，题解要再点一次「让 AI 读题生成实验」。这里有一个设计上的
犹豫被记下来，因为下一轮很容易又走回去：

**为什么不保留按钮、只是自动触发一次？**

因为如果自动触发的同时按钮还写着「让 AI 读题生成实验」，会出现两种坏状态：
① 老师没看清，以为没触发，又点一次 → 两个并发请求，出两套实验；
② 自动触发失败后按钮文字不变，老师分不清「没点」和「点了但失败」。

所以：
- 自动触发由 `showLab()` 之后的下一次 `useEffect` 发起，`aiBusy` 期间按钮 `disabled`；
- 按钮文案改为 **「重新读题」**，仅在失败或已有结果时才有意义；
- 失败时保留上一次可玩的实验，并显示失败原因（不允许白屏）。

`autoBusy` 与 `aiBusy` 合并成单一的 `busy`：`/正在读|正在生成/.test(note)` 或 `aiBusy`。
两处独立判定曾经导致「AI 已经失败、按钮还转圈」——合并后只有一个真相源。

---

## D4 · 实验台：从「多一个弹窗」改成右侧贴边浮层

老师给的参考图是实况窗/侧边栏，并且特意加了「只是参考示例！！！！」。所以取的是**形态语义**
（贴边、窄、圆角、可收起、不挡主内容），不是照抄视觉。

### 尺寸与位置

```ts
const LAB_W = 448;
const LAB_H = 900;
const LAB_DOCK_GAP = 12;
```

```ts
const w = Math.min(LAB_W, Math.max(380, Math.round(wa.width * 0.42)));
const h = Math.max(480, wa.height - LAB_DOCK_GAP * 2);
const x = wa.x + wa.width - w - LAB_DOCK_GAP;
const y = wa.y + LAB_DOCK_GAP;
```

三处都是有意为之：

- **宽度上限 448 / 下限 380**：低于 380 时 3D 画布与参数滑块会挤成一列，低于 340 就连读数 HUD 都放不下；
  高于 448 就开始压到 PPT 的板书区。
- **上下各留 12px**：贴满屏高会让圆角上半截看不见，看起来像「把屏幕切了一块」。
- **不用 `workArea` 的 `wa.x` 减**：靠右而不是居中，因为老师上课时视线在屏幕中左（PPT 内容区）。

### 不抢焦点：`showInactive()` 而不是 `show() + focus()`

PowerPoint 全屏放映**一旦失焦就退回编辑视图**。点一次球抢一次焦点，等于每点一次球就断一次课。

```ts
win.showInactive();
```

这是本轮最容易被忽略、后果最严重的一行。

### 压得住 PPT 全屏放映：`setAlwaysOnTop(true, 'screen-saver')`

`alwaysOnTop: true` 只是 `floating` 层，压不住 PowerPoint 的全屏放映窗口。球窗早就这么做了，
实验台同理：

```ts
if (role === 'lab') { win.setAlwaysOnTop(true, 'screen-saver'); }
```

### `resizable: false` —— 不是偷懒，是 Windows 的硬限制

Electron 官方文档明示：Windows 上 `transparent: true` 的窗口**不能由用户拖边缩放**。
写 `resizable: true` 不报错、也不生效，只是拖不动；连 `setMinimumSize()` 也跟着失效。

所以：`resizable: isLab ? false : (opts.resizable ?? true)`，删掉 `setMinimumSize`，
改成**内部响应式适配**（`@media` 三档），并把这个理由写进代码注释——
否则下一个接手的人一定会「顺手把 resizable 改回 true」。

### 无边框窗口的三件必需品

透明无边框之后，系统不再提供任何东西，三件都要自己补：

| 缺什么 | 后果 | 补法 |
| --- | --- | --- |
| `-webkit-app-region: drag` | 窗口拖不动 | `.lab-dragbar` 整条可拖；**所有按钮/滑块必须 `no-drag`**，否则点不动 |
| CSS 圆角 + 阴影 | 变成一个直角方块 | `.lab-root { border-radius: 18px; box-shadow: 0 18px 48px rgba(0,0,0,.34), 0 2px 8px rgba(0,0,0,.18); }` |
| 自绘 × 按钮 | 关不掉（没有系统标题栏） | `.lab-close` → `{ cmd: 'close-lab' }` → `closeLab()` |

`closeLab()` 走的是 `win.hide()` 而不是 `win.close()`：close 会销毁窗口，
下次点球要重建 WebGL 上下文（实测首帧要 300–600ms，看着像卡住）。hide 保留上下文，再开即用。

### 窄窗布局：单列 + 顺序重排

448 宽放不下「实验列表 | 画布 | 参数」三栏。`@media (max-width: 899px)` 下：

```
画布(1) → 工具条(2) → 参数(3, max-height 38%) → 实验列表(4, max-height 84px 横向 chips)
```

- **画布排第一**：老师上课最需要的是看现象，参数永远在它下面。
- **参数限高 38% + 内部滚动**：否则三个滑块会把画布挤到 200px 以下。
- **实验列表沉底并转横向 chips**：它是最低频的操作（一节课通常选一次）；
  竖排列表在 448 宽下会占掉 30% 高度，换成一行横向滚动后只占 84px。
- `@media (max-width: 430px)` 再隐藏 `.lab-tool-label`、进一步缩 HUD——这一档是给
  1024×768 老投影仪准备的。
- `@media (min-width: 900px)` 恢复三栏：老师把窗口拖到副屏或外接大屏时，不该被锁死在窄布局。

### 测试覆盖

新增 `scripts/lab-sidebar-check.mjs`，**14/14 通过**，验的是「形态」而不是「有没有这个文件」：

```
OK  单列布局（display=flex, flex-direction=column）
OK  无横向溢出（scrollWidth=448 ≤ clientWidth=448）
OK  圆角 + 半透明（border-radius:18px, backdrop-filter:blur(22px)）
OK  dragbar 是 drag，按钮是 no-drag
OK  点 × 真的下发 close-lab 命令 — [{"cmd":"close-lab"}]
OK  画布 ≥200 且参数在其下
OK  实验列表沉底
OK  HUD 在画布内
OK  按钮文案「重新读题」
OK  拖宽到 1000 后自动回到三栏 — display=grid list.left=1 stage.left=187 params.left=747
OK  无 console error
```

---

## D5 · 顺手修掉的四个真缺陷（都会让验收「假绿」）

### ① `s≈½at²` 连续三次 FAIL，前两次都是量具错

第一次：`t=1.583 s=4.01 解析解≈4.013`（差 0.07%）居然判 FAIL。原因——按钮文案早已改成
`⏸ 暂停`，而脚本用 `startsWith('暂停')` 匹配，**永远点不中**，所以物理其实还在播放。
加 `LAB_DEBUG` 连续采样才坐实：`t=1.534 s=3.77 playing=true | t=1.617 s=4.19 playing=true`（t 与 s 一起涨 = 没暂停）。

第二次：改 `includes` 后仍 FAIL（`t=1.217 s=2.37 解析≈2.306`，差 2.8%）。真因是读数面板
**110ms 才刷一次**，而 `t` 每帧更新——读到的是「新的 t + 旧的 s」。

终局修法在 `LabWindow` 里：暂停瞬间重算一次读数，让 `t` 与 `s` 落在同一时刻：

```ts
useEffect(() => {
  if (playing) return;
  const r = sceneSpec ? sceneReadouts(sceneSpec, p, stateRef.current, tRef.current)
                      : labReadouts(experimentId, p, stateRef.current, tRef.current);
  readoutsRef.current = r; setReadouts(r); setT(tRef.current);
}, [playing, experimentId, sceneSpec]);
```

结果：`t=1.250s s=2.5 解析解≈2.503`，容差收到 2%，34/34 全绿。

> 教训是通用的：**判决必须在「暂停且读数已对齐」的时刻做**。边跑边读永远在比两个不同时刻的量。

### ② `mergeSettings` 会在脏数据上抛 TypeError → 点球白屏

`imageGen.baseUrl` 是可选字段，老配置里没有。`(s.imageGen.baseUrl ?? '').trim()` 本身没问题，
但当盘上是 `null` 之外的意外类型（例如早期手改的 `"baseUrl": 123`）时，`.trim` 直接抛。
而这个异常发生在 IPC 主进程里，渲染层只看到「球点了没反应」。

修法：`mergeSettings` 对 `imageGen` 新增**逐字段字符串收敛**，非字符串一律回落空串。

### ③ 三处窗口语义测试在改代码后「静默失效」

`windows-taskbar.test.mjs`、`fix4-classroom-state.test.mjs`、`lab-3d.test.mjs` 里断言的是
旧口径（有边框 / 可缩放 / 恒进任务栏 / 不置顶）。代码改了、测试没改 → 三处红。

按 fix8 新口径重写断言，并把**「为什么改」写进测试注释**：

```js
// fix4：live 不占任务栏 → fix5：球窗也不占 → fix8：实验台改为边栏，同样不进任务栏。
// 若有人想把 lab 改回 skipTaskbar:false，请先读 docs/DECISIONS-Valpha-fix8.md D4。
```

### ④ `lab-sidebar-check.mjs` 首跑 `TimeoutError` + `BindToCurrentSequence failed`

两个独立问题，都出在脚本自己身上：

- 等 `__aibarLabProbe().frame > 8` 时 WebGL 起不来 → 改成 `.catch(() => undefined)`，
  把「GPU 环境」降级为一条独立检查项，不让布局验收被它卡死；
- 启动参数漏了 `--ignore-gpu-blocklist --enable-webgl`、环境变量漏了
  `LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe` → 与 `lab-webgl-check.mjs` 完全对齐。

复跑 **14/14**。

---

## D6 · 本轮验收数据

| 项目 | 结果 |
| --- | --- |
| `tsc -p tsconfig.json` | 0 错误 |
| `tsc -p tsconfig.electron.json` | 0 错误 |
| `npm run build` | 成功（bundle 1,010.85 kB） |
| `npm test`（全量单测） | **1205 / 1205 通过，0 失败** |
| `scripts/lab-webgl-check.mjs` | **34 / 34** |
| `scripts/lab-sidebar-check.mjs` | **14 / 14** |
| `scripts/audit-visibility.cjs` | **99 项，三段差集全空** |

---

## D7 · 本轮没有做的事（明确边界）

- **没有**把图解默认切到「跟随语言模型」。出图与聊天是两件事，跟随等于默认配错。
- **没有**给实验台加「折叠成球」的中间态。老师要的是「别多一个弹窗」，× 直接收起即可；
  加折叠态会多一层状态机，收益不抵风险。
- **没有**让实验台支持拖边缩放（见 D4 的 Windows 透明窗限制）。改的是内部响应式。
- **没有**改 `chat / vision / voice / diagram` 四块的判定逻辑，只让 `imagegen` 与它们对齐。
- **没有**动 fix7 的调试模式、弹窗记忆、1–5 档滑块。
