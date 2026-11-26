'use strict';
/** 开发自检：通过 CDP 截图（默认整页，1:1 CSS 像素）。 */
const fs = require('fs');
const path = require('path');
const port = process.env.CDP_PORT || 9333;
const outPath = path.resolve(process.argv[2] || '.shots/shot.png');
const fullPage = process.argv.includes('--full');

(async () => {
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('找不到页面目标');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('WebSocket 连接失败')); });
  let seq = 0;
  const call = (method, params) => new Promise((resolve) => {
    const id = ++seq;
    const onMsg = (ev) => { const msg = JSON.parse(ev.data); if (msg.id === id) { ws.removeEventListener('message', onMsg); resolve(msg); } };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });

  const opts = { format: 'png', fromSurface: true, captureBeyondViewport: fullPage };
  if (fullPage) {
    const m = await call('Page.getLayoutMetrics', {});
    const c = m.result.cssContentSize;
    opts.clip = { x: 0, y: 0, width: c.width, height: c.height, scale: 1 };
  }
  // --tall: 临时把视口拉高到整页高度，截出完整仪表盘（.layout 内部滚动时 --full 无效）。
  // 高度按「标题栏 + 内容 + 页脚」自动测量，内容变多时不必再手改 1280。
  if (process.argv.includes('--tall')) {
    const info = await call('Runtime.evaluate', { expression: `(() => {
      const l = document.querySelector('.layout');
      const head = document.querySelector('.titlebar');
      const foot = document.querySelector('.app-foot');
      const h = Math.ceil((head ? head.offsetHeight : 0) + (l ? l.scrollHeight : 0) + (foot ? foot.offsetHeight : 0) + 6);
      return JSON.stringify({ w: innerWidth, dpr: devicePixelRatio, h: Math.max(720, h) });
    })()`, returnByValue: true });
    const { w, dpr, h } = JSON.parse(info.result.result.value);
    await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
    await new Promise((r) => setTimeout(r, 700));
    // 视口变高后网格可能重新排版，若有溢出再补一次高度，避免底部被裁掉。
    const again = await call('Runtime.evaluate', { expression: '(() => { const l = document.querySelector(".layout"); return String(l.scrollHeight - l.clientHeight); })()', returnByValue: true });
    const overflow = Math.ceil(Number(again.result.result.value) || 0);
    if (overflow > 2) {
      await call('Emulation.setDeviceMetricsOverride', { width: w, height: h + overflow + 8, deviceScaleFactor: dpr, mobile: false });
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const res = await call('Page.captureScreenshot', opts);
  if (process.argv.includes('--tall')) {
    await call('Emulation.clearDeviceMetricsOverride', {});
  }
  if (!res.result || !res.result.data) throw new Error('截图失败: ' + JSON.stringify(res.error));
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(res.result.data, 'base64'));
  console.log(outPath);
  ws.close();
})().catch((err) => { console.error(err.message); process.exit(1); });