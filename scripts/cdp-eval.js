'use strict';
/** 开发自检：通过 CDP 在渲染进程里执行表达式并打印结果（需 --remote-debugging-port）。 */
const port = process.env.CDP_PORT || 9333;

(async () => {
  const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('找不到页面目标');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (e) => reject(new Error('WebSocket 连接失败'));
  });
  let seq = 0;
  const call = (method, params) => new Promise((resolve) => {
    const id = ++seq;
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) { ws.removeEventListener('message', onMsg); resolve(msg); }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });

  let expression = process.argv.slice(2).join(' ');
  const fs = require('fs');
  if (expression && fs.existsSync(expression)) expression = fs.readFileSync(expression, 'utf8');
  const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.result && res.result.exceptionDetails) {
    console.log('EXCEPTION ' + JSON.stringify(res.result.exceptionDetails.text));
  } else {
    console.log(JSON.stringify(res.result.result.value));
  }
  ws.close();
})().catch((err) => { console.error(err.message); process.exit(1); });
