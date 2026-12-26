/**
 * 用 Electron 自己解码视频并抽帧（本机没有 ffmpeg，这是零依赖方案）。
 *
 * 用法：electron extract-frames.cjs <videoPath> <outDir> [帧数]
 *
 * 原理：Chromium 自带 H.264 解码器。开一个隐藏窗口加载 <video>，
 * 逐个 seek 到目标时间点，drawImage 到 canvas，toDataURL 取回 base64。
 * 这样不需要任何外部依赖，也不需要联网。
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const videoPath = process.argv[2];
const outDir = process.argv[3];
const wantFrames = Number(process.argv[4] || 12);

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 640,
    height: 480,
    webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false },
  });

  // 本地 html 承载 video（data: URL 加载 file:// 视频会被拦）
  const pagePath = path.join(outDir, '_player.html');
  fs.writeFileSync(
    pagePath,
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#111">' +
      '<video id="v" style="max-width:100%"></video>' +
      '<canvas id="c"></canvas></body>',
    'utf-8',
  );
  await win.loadFile(pagePath);

  const videoUrl = 'file:///' + videoPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const meta = await win.webContents.executeJavaScript(`
    new Promise((resolve) => {
      const v = document.getElementById('v');
      v.src = ${JSON.stringify(videoUrl)};
      v.muted = true;
      v.onloadedmetadata = () => resolve({ duration: v.duration, w: v.videoWidth, h: v.videoHeight });
      v.onerror = () => resolve({ error: 'video load failed', code: v.error && v.error.code });
      setTimeout(() => resolve({ error: 'metadata timeout' }), 15000);
    })
  `);

  if (meta.error) {
    console.log('读视频失败：', JSON.stringify(meta));
    app.quit();
    return;
  }
  console.log(`视频：${meta.w}x${meta.h}，${meta.duration.toFixed(1)} 秒`);

  const n = Math.max(1, Math.min(wantFrames, 30));
  const times = [];
  for (let i = 0; i < n; i += 1) {
    // 跳过开头 0.3s（常常是黑屏），末帧留 0.2s 余量
    times.push(Math.max(0.3, (meta.duration - 0.2) * (i / (n - 1 || 1))));
  }

  for (let i = 0; i < times.length; i += 1) {
    const t = times[i];
    const dataUrl = await win.webContents.executeJavaScript(`
      new Promise((resolve) => {
        const v = document.getElementById('v');
        const c = document.getElementById('c');
        const done = () => {
          // 原尺寸太大，缩到宽 960 便于看
          const scale = Math.min(1, 960 / v.videoWidth);
          c.width = Math.round(v.videoWidth * scale);
          c.height = Math.round(v.videoHeight * scale);
          const ctx = c.getContext('2d');
          ctx.drawImage(v, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/png'));
        };
        v.onseeked = done;
        v.currentTime = ${t};
        setTimeout(() => { try { done(); } catch { resolve(''); } }, 4000);
      })
    `);
    if (!dataUrl || !dataUrl.startsWith('data:image')) {
      console.log(`  第 ${i + 1} 帧（${t.toFixed(1)}s）抽帧失败`);
      continue;
    }
    const b64 = dataUrl.split(',')[1];
    const name = `frame-${String(i + 1).padStart(2, '0')}-${t.toFixed(1)}s.png`;
    fs.writeFileSync(path.join(outDir, name), Buffer.from(b64, 'base64'));
    console.log(`  ✓ ${name}`);
  }

  app.quit();
}).catch((e) => {
  console.log('失败：', e.message);
  app.quit();
});
