/**
 * Vbeta-fix14：探测脚本生命周期回归。
 *
 * 背景（诊断报告铁证）：教学一体机上 AiBAR 拉起的 aibar-window-probe.ps1
 * 「杀1补2、杀2补3、每个各吃约1.3核」，从开机常驻 11.5h 累计吃 26373 秒 CPU。
 * 根因是重启竞态：child 崩溃后 child 被清空、restartTimer 已排队，
 * DetectorService.tick() 每 3s 调 start() 看到 isRunning()==false 又 spawn 一个，
 * 两条重启路径同时活着 → 孤儿进程指数堆积。
 *
 * 本组测试 mock child_process.spawn，用真实编译产物验证：
 *  - 崩溃空窗期重复 start() 不再拉起第二个进程；
 *  - restartTimer 到期也只有 1 个存活；
 *  - stop() 后彻底停止（含取消排队中的重启）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Module, { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROBE = path.join(here, '..', 'dist-electron', 'main', 'window-probe.js');
const nodeRequire = createRequire(import.meta.url);

// 整个文件都在模拟 Windows 现场：顶层伪装 platform，测试结束统一恢复。
// 探测服务的 start() 会检查 process.platform，必须在整个测试执行期保持 win32。
const REAL_PLATFORM = process.platform;
Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
process.on('beforeExit', () => {
  Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true });
});

/**
 * 在 mock 的 child_process 下加载一份全新的 window-probe 模块。
 * 返回 { Service, children }，children 记录每个 spawn 出来的假进程。
 */
function loadServiceWithMock() {
  const children = [];
  class FakeChild {
    constructor() {
      this.handlers = new Map();
      this.stdout = { setEncoding() {}, on() {} };
      this.stderr = { setEncoding() {}, on() {} };
      this.killed = false;
      children.push(this);
    }
    on(ev, cb) {
      if (!this.handlers.has(ev)) this.handlers.set(ev, []);
      this.handlers.get(ev).push(cb);
      return this;
    }
    kill() {
      this.killed = true;
      return true;
    }
    emit(ev, ...args) {
      for (const cb of this.handlers.get(ev) ?? []) cb(...args);
    }
  }
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'node:child_process') {
      const real = origLoad.call(this, request, parent, isMain);
      return { ...real, spawn: () => new FakeChild() };
    }
    return origLoad.call(this, request, parent, isMain);
  };
  let mod;
  try {
    // 删掉 require 缓存确保拿到被 mock 依赖的新加载类
    delete nodeRequire.cache[PROBE];
    mod = nodeRequire(PROBE);
  } finally {
    Module._load = origLoad;
  }
  return { Service: mod.WindowProbeService, children };
}

/** 快捷：跑一个短延时让 restartTimer(3000ms) 到期 */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('fix14：崩溃后在重启等待期重复 start() 只保留一个存活进程（杜绝孤儿堆积）', async () => {
  const { Service, children } = loadServiceWithMock();
  const svc = new Service();
  svc.start();
  assert.equal(children.length, 1);
  assert.equal(svc.isRunning(), true);

  // 第一个进程崩溃：exit 回调清空 child 并排队 restartTimer
  children[0].killed = true;
  children[0].emit('exit', 1);
  // 崩溃后 isRunning() 应仍为 true（重启等待期也算运行态）
  assert.equal(svc.isRunning(), true, '重启等待期应算运行态，否则 tick 会重复拉起');

  // 模拟 DetectorService.tick() 在这 3s 空窗里反复调 start()
  for (let i = 0; i < 5; i += 1) svc.start();
  const spawnedBeforeTimer = children.length;
  assert.equal(spawnedBeforeTimer, 1, '空窗期重复 start 不应 spawn 新进程');

  // 等 restartTimer 到期，有序补一个
  await wait(3200);
  assert.equal(children.length, 2, 'restartTimer 到期只补一个');
  const alive = children.filter((c) => !c.killed);
  assert.equal(alive.length, 1, '任意时刻只应有 1 个存活的 PowerShell');

  svc.stop();
  assert.equal(svc.isRunning(), false);
});

test('fix14：stop() 取消排队中的重启，停止后不再复活', async () => {
  const { Service, children } = loadServiceWithMock();
  const svc = new Service();
  svc.start();
  children[0].killed = true;
  children[0].emit('exit', 1); // 排队 restartTimer
  assert.equal(svc.isRunning(), true);

  svc.stop(); // 应 clearTimeout(restartTimer)
  assert.equal(svc.isRunning(), false);
  await wait(3200);
  assert.equal(children.length, 1, 'stop 后 restartTimer 不应再触发 spawn');
  assert.equal(svc.isRunning(), false);
});

test('fix14：探测帧间隔由 1.5s 放宽到 2s（单进程 CPU 降约 25%）', () => {
  const src = fs.readFileSync(path.join(here, '..', 'src', 'main', 'window-probe.ts'), 'utf8');
  // PowerShell 脚本主体的 sleep 毫秒数
  assert.match(src, /Start-Sleep -Milliseconds 2000/, '帧间隔应为 2000ms');
  assert.doesNotMatch(src, /Start-Sleep -Milliseconds 1500/, '不应残留 1500ms 旧值');
  // 帧过期阈值仍远大于帧间隔（12s = 6 帧余量），识别时效无损
  assert.match(src, /SNAPSHOT_STALE_MS = 12_000/);
});

test('fix14：源码级护栏——isRunning 覆盖重启等待期 + start 幂等 + restartTimer 互斥', () => {
  const src = fs.readFileSync(path.join(here, '..', 'src', 'main', 'window-probe.ts'), 'utf8');
  assert.match(src, /this\.child !== null \|\| this\.restartTimer !== null/,
    'isRunning 必须把 restartTimer 等待期算进运行态');
  assert.match(src, /if \(this\.child \|\| this\.restartTimer\) return;/,
    'start 必须在有 child 或有 restartTimer 时直接返回（幂等）');
  assert.match(src, /if \(this\.stopped \|\| this\.child\) return;/,
    'restartTimer 到期回调必须再次确认没有存活 child 才 spawn');
});
