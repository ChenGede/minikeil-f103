// Tiny Chrome DevTools Protocol helper for smoke-testing the running app.
// Usage:
//   node scripts/cdp.mjs eval "1+1"
//   node scripts/cdp.mjs shot shot.png
//   node scripts/cdp.mjs eval "await window.minikeil.project.openDemo()"
const endpoint = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222';

async function getTarget() {
  const res = await fetch(`${endpoint}/json/list`);
  const list = await res.json();
  const page = list.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target');
  return page.webSocketDebuggerUrl;
}

async function connect() {
  const ws = new WebSocket(await getTarget());
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ws, send };
}

const [cmd, arg] = process.argv.slice(2);
const { ws, send } = await connect();
try {
  if (cmd === 'eval') {
    const res = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      console.error('EXCEPTION:', JSON.stringify(res.exceptionDetails.exception?.description || res.exceptionDetails));
      process.exitCode = 1;
    } else {
      console.log(typeof res.result.value === 'string' ? res.result.value : JSON.stringify(res.result.value, null, 2));
    }
  } else if (cmd === 'shot') {
    const res = await send('Page.captureScreenshot', { format: 'png' });
    const fs = await import('node:fs');
    fs.writeFileSync(arg, Buffer.from(res.data, 'base64'));
    console.log('saved', arg);
  } else {
    console.error('usage: cdp.mjs eval <expr> | shot <file>');
    process.exitCode = 2;
  }
} finally {
  ws.close();
}
