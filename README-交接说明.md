# AiBAR 交接包 · Valpha-fix2

生成时间：2026-11-04 23:45　源码对应 commit：见 `git-log.txt` 末行（`58a0763`）

---

## ⚠️ 先说三件**不在包里**的东西（P0 有缺口）

| 你要的 | 状态 | 说明 |
|---|---|---|
| **签名私钥 `.pfx/.p12` + 密码** | **没有** | 仓库里只有 `aibar-cert.cer`（**公钥**，用于让老师信任签名）。私钥从未进过仓库，也不在本机这个项目目录里。**结论：签名仍须由我这边执行**。你重打包后如果自己签，老师端会看到"未知发布者"；不签则安装时 SmartScreen 拦截更重。 |
| **真机实测三条** | **未做** | 本机没有触摸屏、没有 ClassIsland 真实课表时序、没有安装 PowerPoint。这三条只能由你在真机跑，见下方「需要你回填」。 |
| `artifacts/Valpha-fix2/` 证据目录 | **不存在** | 本轮证据以**测试文件 + 探针脚本 + 报告数字**的形式存在（`tests/`、`scripts/probe-touch-v2.cjs`、`scripts/audit-visibility.cjs`），没有单独收集成 artifacts 目录。这是我本轮的一处欠账，报告 §7 已注明"截图未产出"。 |

---

## 包里有什么

```
src/                     全部主进程/渲染层/共享层源码（2.5 MB）
scripts/                 构建与探针脚本（含 trim-electron-dist、probe-touch-v2、audit-visibility）
tests/                   1042 项测试 + fixtures（含 mini.pptx / table.pptx）
docs/                    含 ui-inventory.json、DECISIONS-Valpha-fix2.md、架构与设计文档
package.json             版本 1.0.0-alpha，displayVersion = Valpha-fix2
package-lock.json        锁定的依赖树
electron-builder.yml     打包配置（output=release-Valpha-fix2，artifact=AiBAR-Setup-Valpha-fix2.exe）
vite.config.mts / tailwind.config.ts / postcss.config.js / index.html / tsconfig*.json
release-reports/
  REPORT-Valpha-fix2.md  本轮报告（20 条矩阵、体积账、已知不可靠点）
  REPORT-Valpha-fix.md   上一轮报告（基线）
安装说明.txt / 安装前先运行.cmd / aibar-cert.cer   给老师的安装三件套（公钥证书）
git-log.txt              最近 40 次提交 + HEAD + 工作区状态
```

## 怎么从零重建

```bash
npm ci                    # 用锁文件安装（不要 npm install）
unset ELECTRON_RUN_AS_NODE   # 本机必做，否则 electron 退化成 Node
npm run typecheck         # 应为零错误
npm test                  # 应为 1042 / 1042
npm run dist              # 产物在 release-Valpha-fix2/
```

打包需要 `build/electron-dist-min/`（精简 Electron 分发，295 MB，**未进包**）——由 `npm run dist` 里的 `trim-electron-dist.mjs` 从 `node_modules/electron/dist` 现场生成，所以要先 `npm ci`。

---

## 需要你回填的三条真机实测（报告 §6 自己列的最大不确定性）

按 `编号 + 第几步 + 现象 + 是否必现` 一行回我就行：

1. **N01**：手指拖球 → 甩两次 → 拖到左右边缘吸住 → 再按住往回拖。
   预期：全程跟手、松手不动、吸边后第一下就能拖回。
2. **N09**：下一节课前 2 分钟留意是否弹预授权窗（**与有没有开 PPT 无关**）。
3. **N12**：用 PowerPoint 打开改写过的 pptx，看有没有"内容有问题，需要修复"的提示。
   预期：正常打开、改动句有深橙色底、题干版式不变。

三条里任何一条不符，把现象发我，我按现象定位——尤其第 3 条，XML 层面我是对的，但 PowerPoint 的修复行为只有真打开才知道。
