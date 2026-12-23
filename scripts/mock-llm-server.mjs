// Local mock OpenAI-compatible chat server for offline demos and UI smoke tests.
// Usage:
//   node scripts/mock-llm-server.mjs [port]
// Then in MiniKeil: AI 助手 ⚙ → 预设「自定义」→ API 地址 http://127.0.0.1:18080/v1 → 模型 mock-coder → 保存。
// No API Key is required because the address is localhost.
import http from 'node:http';

const port = Number(process.argv[2] || process.env.MOCK_LLM_PORT || 18080);
let lastRequest = null;
let requestCount = 0;

function buildReply(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const lastUser = [...messages].reverse().find((m) => m && m.role === 'user' && typeof m.content === 'string');
  const text = (lastUser?.content ?? '').trim();
  if (/^请只回复两个字母/.test(text)) return 'ok';
  if (/代码|蜂鸣器|示例/.test(text)) {
    return [
      `好的，下面给出一个示例（模型：${body.model}）：`,
      '',
      '```c',
      '#include "stm32f1xx.h"',
      '',
      'void mock_led_toggle(void)',
      '{',
      '    GPIOB->ODR ^= (1u << 12);',
      '}',
      '```',
      '',
      '可以把这段代码插入到当前文件里测试。'
    ].join('\n');
  }
  return `（模拟回复）已收到你的问题：「${text.slice(0, 60)}」。\n\n本次请求共包含 ${messages.length} 条消息，模型 ${body.model}。`;
}

function sendJson(res, status, obj) {
  const text = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);

  if (req.method === 'GET' && url.pathname === '/mock/last') {
    sendJson(res, 200, { requestCount, lastRequest });
    return;
  }

  if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(url.pathname)) {
    sendJson(res, 404, { error: { message: `mock server: no route ${req.method} ${url.pathname}` } });
    return;
  }

  let raw = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => {
    raw += chunk;
  });
  req.on('end', () => {
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { error: { message: 'mock server: invalid JSON body' } });
      return;
    }
    requestCount += 1;
    lastRequest = { path: url.pathname, authorization: req.headers.authorization ?? '', body };

    const model = String(body.model ?? '');
    if (model === 'error-auth') {
      sendJson(res, 401, { error: { message: 'Mock: invalid API key' } });
      return;
    }
    if (model === 'http-error') {
      sendJson(res, 500, { error: { message: 'Mock: upstream model failure' } });
      return;
    }

    const reply = buildReply(body);
    const delayMs = model === 'slow' ? 1500 : 25;

    if (body.stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      const pieces = reply.match(/[\s\S]{1,12}/g) ?? [reply];
      let i = 0;
      const timer = setInterval(() => {
        if (i >= pieces.length) {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const payload = JSON.stringify({
          id: `mock-${Date.now()}`,
          object: 'chat.completion.chunk',
          model,
          choices: [{ index: 0, delta: { content: pieces[i] }, finish_reason: null }]
        });
        res.write(`data: ${payload}\n\n`);
        i += 1;
      }, delayMs);
      res.on('close', () => clearInterval(timer));
      return;
    }

    sendJson(res, 200, {
      id: `mock-${Date.now()}`,
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: reply }, finish_reason: 'stop' }]
    });
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-llm] listening on http://127.0.0.1:${port}/v1 (model: mock-coder / slow / error-auth / http-error)`);
});
