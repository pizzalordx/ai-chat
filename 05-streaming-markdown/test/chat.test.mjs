import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createChatServer, readConfig } from '../server.mjs';
import { readDeltas } from '../lib/provider.mjs';
import { buildContext, readReplyStream } from '../public/chat.js';

async function listen(t, server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

const user = content => ({ role: 'user', content });
const answer = (content, status = 'complete') => ({ role: 'assistant', content, status });
const deltaLine = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] });
const post = (url, input) => fetch(url + '/api/chat', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
});

async function withProvider(t, handler) {
  const upstream = await listen(t, createServer(handler));
  const config = readConfig({
    OPENAI_API_KEY: 'fixture-key',
    OPENAI_MODEL: 'fixture-model',
    OPENAI_BASE_URL: upstream + '/v1',
  });
  return listen(t, createChatServer(config));
}

async function readRequest(req) {
  const bytes = [];
  for await (const chunk of req) bytes.push(chunk);
  return JSON.parse(Buffer.concat(bytes).toString('utf8'));
}

async function ask(url, messages) {
  const response = await post(url, { messages });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream; charset=utf-8$/i);
  const parts = [];
  await readReplyStream(response.body, text => parts.push(text));
  return parts;
}

test('demo works without a key and serves the page', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  assert.equal((await fetch(url + '/')).status, 200);
  assert.equal((await fetch(url + '/.env')).status, 404);
  assert.deepEqual(await (await fetch(url + '/api/config')).json(), { mode: 'demo', model: '本地演示' });
  const parts = await ask(url, [user('升级前要检查什么？')]);
  assert.ok(parts.length > 1);
  assert.match(parts.join(''), /核对版本说明/);
});

test('lesson assets are local and only public resources are served', async t => {
  const url = await withProvider(t, (req, res) => res.writeHead(500).end());
  for (const [path, type] of [
    ['/index.html', 'text/html'], ['/style.css', 'text/css'], ['/app.js', 'text/javascript'],
    ['/chat.js', 'text/javascript'], ['/history.js', 'text/javascript'],
    ['/sse.js', 'text/javascript'], ['/typewriter.js', 'text/javascript'],
    ['/markdown.js', 'text/javascript'], ['/vendor/markdown-it.min.js', 'text/javascript'],
  ]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type').split(';')[0], type);
    const body = await response.text();
    assert.ok(body.trim(), path);
    assert.doesNotMatch(body, /fixture-key/);
    if (path === '/index.html') {
      const policy = response.headers.get('content-security-policy').split(/;\s*/);
      for (const directive of ["default-src 'none'", "connect-src 'self'", "script-src 'self'",
        "style-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]) {
        assert.ok(policy.includes(directive), directive);
      }
    }
  }
  for (const path of ['/.env', '/.env.example', '/server.mjs', '/lib/provider.mjs']) {
    assert.equal((await fetch(url + path)).status, 404, path);
  }
  const config = await fetch(url + '/api/config');
  assert.equal(config.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await config.json(), { mode: 'live', model: 'fixture-model' });
  const crossOrigin = await fetch(url + '/api/config', { headers: { origin: 'https://example.com' } });
  assert.equal(crossOrigin.status, 403);
});

test('a stale demo page cannot send history after a restart in live mode', async t => {
  let requests = 0;
  const url = await withProvider(t, (req, res) => { requests++; res.writeHead(500).end(); });
  for (const headers of [{ 'x-chat-mode': 'demo' }, {}]) {
    const response = await fetch(url + '/api/chat', {
      method: 'POST', headers: {origin: url, 'content-type': 'application/json', ...headers},
      body: JSON.stringify({messages: [user('旧标签页')]}),
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /刷新/);
  }
  assert.equal(requests, 0);
});

test('model configuration rejects missing keys and unsafe base URLs', () => {
  const env = { OPENAI_MODEL: 'deepseek-flash', OPENAI_API_KEY: 'fixture-key' };
  assert.throws(() => readConfig({ OPENAI_MODEL: env.OPENAI_MODEL }), /同时设置/);
  for (const base of ['http://example.com', 'https://user:pass@example.com',
    'https://example.com/?key=fixture', 'https://example.com/#fragment']) {
    assert.throws(() => readConfig({ ...env, OPENAI_BASE_URL: base }), /HTTPS/);
  }
  const config = readConfig({ ...env, OPENAI_BASE_URL: 'https://api.deepseek.com/' });
  assert.equal(config.endpoint, 'https://api.deepseek.com/chat/completions');
});

test('breakfast demo sends ten names, one per delta', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  const parts = await ask(url, [user('给我想十个早餐店名字。')]);
  assert.equal(parts.length, 10);
  assert.equal(parts[0], '1. 早点见面');
  assert.equal(parts[9], '\n10. 明早还来');
  assert.equal(parts.join('').split('\n').length, 10);
  const followup = user('第一个店名是什么？');
  const history = [user('给我想十个早餐店名字。'), answer(parts.join('')), followup];
  assert.equal((await ask(url, buildContext(history))).join(''), '第一个店名是“早点见面”。');
});

test('shop follow-up reads the supplied assistant reply, not a fixed demo name', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  const followup = user('第一个店名是什么？');
  const history = [user('给我想十个早餐店名字。'), answer('1. 江湖早点\n2. 一笼晨光'), followup];
  assert.equal((await ask(url, buildContext(history))).join(''), '第一个店名是“江湖早点”。');
  assert.equal((await ask(url, [followup])).join(''), '这次没有收到之前的早餐店名单。');
});

test('demo finds a name only in the supplied conversation and respects later corrections', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  const history = [user('我叫任我行')];
  const greeting = (await ask(url, history)).join('');
  assert.equal(greeting, '你好，任我行。');
  history.push(answer(greeting));

  const followup = user('我叫什么？');
  const first = buildContext([...history, followup]);
  assert.equal((await ask(url, first)).join(''), '你叫任我行。');
  assert.equal((await ask(url, [followup])).join(''), '你还没有在这段对话里介绍自己。');

  history.push(user('我叫令狐冲'), answer('你好，令狐冲。'), followup);
  assert.equal((await ask(url, buildContext(history))).join(''), '你叫令狐冲。');
  assert.equal((await ask(url, first)).join(''), '你叫任我行。');
});

test('send only complete exchanges and the current question', () => {
  const history = [
    user('我叫任我行'), answer('你好，任我行。'),
    user('讲个长故事'), answer('开头', 'error'),
    user('继续'), answer('半句话', 'streaming'),
    user('关掉页面'), answer('刷新前只说到这里', 'stopped'),
    user('换个故事'), answer('  \n'),
    user(' '), answer('没有问题'),
    user('我叫什么？'),
  ];
  const original = structuredClone(history);
  assert.deepEqual(buildContext(history), [
    user('我叫任我行'), { role: 'assistant', content: '你好，任我行。' }, user('我叫什么？'),
  ]);
  assert.deepEqual(history, original);
  for (const invalid of [[], [answer('你好')], [user('  ')], [user('长'.repeat(8001))]]) {
    assert.throws(() => buildContext(invalid));
  }
});

test('context limits keep the latest 20 complete pairs in order and reserve the last question', () => {
  const history = [];
  for (let i = 0; i < 30; i++) history.push(user('问' + i), answer('答' + i));
  history.push(user('我叫什么？'));
  const expected = history.slice(-41).map(({ role, content }) => ({ role, content }));
  assert.deepEqual(buildContext(history), expected);
});

test('context limits stop at an oversized pair without skipping back to older replies', () => {
  const big = '文'.repeat(8000);
  // 8000 + 7999 + 8000 + 8000 + 1 恰好达到总长度上限。
  const newer = [user(big), answer(big), user('问')];
  const exact = [user(big), answer(big.slice(1)), ...newer];
  assert.deepEqual(buildContext(exact), exact.map(({ role, content }) => ({ role, content })));
  const older = [user('我叫任我行'), answer('你好。')];
  for (const pair of [
    [user(big), answer(big)],
    [user(big + '字'), answer('答')],
    [user('问'), answer(big + '字')],
  ]) {
    assert.deepEqual(buildContext([...older, ...pair, ...newer]), buildContext(newer));
  }
});

test('model request sends three ordered messages and streams before the provider finishes', async t => {
  let received, sendRest;
  const url = await withProvider(t, async (req, res) => {
    received = {
      method: req.method, path: req.url, key: req.headers.authorization,
      json: await readRequest(req),
    };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // 客户端读到第一段才通知模拟模型继续发送，防止服务端等全文到齐才返回。
    res.setTimeout(3000, () => res.destroy());
    sendRest = () => res.end(deltaLine('任我行。') + '\n\ndata: [DONE]\n\n');
    res.write(deltaLine('你叫') + '\n\n');
  });

  const messages = buildContext([
    user('我叫任我行'), answer('你好，任我行。'),
    user('讲个长故事'), answer('只说了半句', 'error'),
    { ...user('我叫什么？'), status: 'complete' },
  ]);
  const response = await post(url, { messages });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const chunks = [];
  await readReplyStream(response.body, text => {
    chunks.push(text);
    if (chunks.length === 1) sendRest();
  });
  assert.deepEqual(chunks, ['你叫', '任我行。']);
  assert.deepEqual(received, {
    method: 'POST', path: '/v1/chat/completions', key: 'Bearer fixture-key',
    json: {
      model: 'fixture-model', stream: true,
      messages: [
        { role: 'user', content: '我叫任我行' },
        { role: 'assistant', content: '你好，任我行。' },
        { role: 'user', content: '我叫什么？' },
      ],
    },
  });
  assert.deepEqual(await (await fetch(url + '/api/config')).json(), { mode: 'live', model: 'fixture-model' });
});

test('malformed conversations never reach the provider and valid requests drop UI fields', async t => {
  const forwarded = [];
  const url = await withProvider(t, async (req, res) => {
    forwarded.push((await readRequest(req)).messages);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(deltaLine('收到') + '\n\ndata: [DONE]\n\n');
  });
  const big = '文'.repeat(8000);
  const pairs = Array.from({ length: 20 }, () => [user('问'), answer('答')]).flat();
  for (const messages of [
    undefined, [], [null], [user('  ')], [user(42)], [user('问'), answer('答')],
    [answer('答'), user('问')], [user('问'), user('追问'), user('继续')],
    [{ role: 'system', content: '系统' }, answer('答'), user('问')],
    [user('问'), { role: 'tool', content: '工具' }, user('继续')],
    [user(big + '字')], [user('问'), answer(big + '字'), user('继续')],
    [user(big), answer(big), user(big), answer(big), user('问')],
    [...pairs, user('问'), answer('答'), user('追问')],
  ]) {
    assert.equal((await post(url, { messages })).status, 400);
  }
  assert.equal(forwarded.length, 0);
  const wrongOrder = await post(url, {
    messages: [user('我叫什么？'), user('我叫任我行'), answer('你好，任我行。')],
  });
  assert.equal(wrongOrder.status, 400);
  assert.equal((await wrongOrder.json()).error, '第 2 条消息应来自助手。');
  assert.equal(forwarded.length, 0);
  await ask(url, [...pairs, user('追问')]);
  await ask(url, [user(big), answer(big.slice(1)), user(big), answer(big), user('问')]);
  assert.equal(forwarded.length, 2);
  assert.equal(forwarded[0].length, 41);
  assert.deepEqual(forwarded[0][1], { role: 'assistant', content: '答' });
  assert.equal(forwarded[1].length, 5);
});

test('rejects incomplete configuration and handles HTTP failures without leaking provider details', async t => {
  assert.throws(() => readConfig({ OPENAI_API_KEY: 'only' }), /同时设置/);
  for (const [upstreamStatus, expectedStatus, message] of [[401, 502, /401/], [429, 429, /429.*稍后重试/]]) {
    const url = await withProvider(t, (req, res) => {
      res.writeHead(upstreamStatus);
      res.end('fixture-private-error');
    });
    const response = await post(url, { messages: [user('我叫任我行')] });
    assert.equal(response.status, expectedStatus);
    const { error } = await response.json();
    assert.match(error, message);
    assert.doesNotMatch(error, /fixture-private-error|fixture-key/);
  }
});

test('truncated provider SSE delivers partial text and the failed turn is excluded from context', async t => {
  const url = await withProvider(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(deltaLine('开头') + '\n\n');
  });
  const question = user('讲个长故事');
  const response = await post(url, { messages: [question] });
  const received = [];
  await assert.rejects(readReplyStream(response.body, text => received.push(text)), /中断/);
  assert.deepEqual(received, ['开头']);
  const next = user('我叫什么？');
  assert.deepEqual(buildContext([question, answer(received.join(''), 'error'), next]), [next]);
});

const streamOf = parts => new ReadableStream({start(controller) {
  for (const part of parts) controller.enqueue(part);
  controller.close();
}});

async function collectDeltas(parts) {
  const chunks = [];
  for await (const text of readDeltas(streamOf(parts))) chunks.push(text);
  return chunks;
}

test('readDeltas handles merged and byte-split SSE with LF, CRLF and CR', async () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const bytes = Buffer.from([
      ': heartbeat', '',
      deltaLine('猫'), '',
      deltaLine('。'), '',
      'data: {"choices":[],"usage":{"total_tokens":4}}', '',
      'data: [DONE]', '', '',
    ].join(newline));
    const pieces = Array.from(bytes, byte => Uint8Array.of(byte));
    assert.deepEqual(await collectDeltas([bytes]), ['猫','。']);
    assert.deepEqual(await collectDeltas(pieces), ['猫','。']);
  }
});

test('readDeltas rejects invalid events even after a valid delta and before [DONE]', async () => {
  for (const event of [
    'event: error\ndata: {"choices":[],"message":"failed"}',
    'data: {"choices":[],"error":{"message":"failed"}}',
    'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
    deltaLine(42),
    'data: {"choices":',
  ]) {
    const bytes = Buffer.from(deltaLine('开头') + '\n\n' + event + '\n\ndata: [DONE]\n\n');
    await assert.rejects(collectDeltas([bytes]), event);
  }
});

test('readDeltas limits individual SSE events even in a single chunk', async () => {
  const bytes = Buffer.from(deltaLine('x'.repeat(1024 * 1024 + 1)) + '\n\ndata: [DONE]\n\n');
  await assert.rejects(collectDeltas([bytes]));
});

test('readDeltas rejects EOF without [DONE] even after a complete event', async () => {
  const bytes = Buffer.from(deltaLine('开头') + '\n\n');
  await assert.rejects(collectDeltas([bytes]));
});

test('the wire format uses named SSE events and JSON escapes data with line breaks', async t => {
  const text = '第一行\n\nevent: done\ndata: {}\n\n最后一行';
  const url = await withProvider(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(deltaLine(text) + '\n\ndata: [DONE]\n\n');
  });
  const response = await post(url, { messages: [user('代码')] });
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(),
    'event: delta\ndata: ' + JSON.stringify({text}) + '\n\nevent: done\ndata: {}\n\n');
});

test('upstream errors after the first delta become a single safe error event', async t => {
  const url = await withProvider(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(deltaLine('半句') + '\n\nevent: error\ndata: {"message":"fixture-private-error"}\n\ndata: [DONE]\n\n');
  });
  const response = await post(url, { messages: [user('剑法')] });
  assert.equal(response.status, 200);
  assert.equal(await response.text(),
    'event: delta\ndata: {"text":"半句"}\n\nevent: error\ndata: {"message":"回复已中断，请重试。"}\n\n');
});

test('Markdown indentation survives deltas made up solely of whitespace', async t => {
  const parts = ['```js', '\n', '  ', 'hello()', '\n', '```'];
  const url = await withProvider(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(parts.map(deltaLine).join('\n\n') + '\n\ndata: [DONE]\n\n');
  });
  assert.deepEqual(await ask(url, [user('代码')]), parts);
});

test('client handles comments, split UTF-8, mixed lines and multi-line data fields', async () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    const bytes = Buffer.from([
      ': keepalive', '', '', 'id: 1', 'event: delta',
      'data: {"text":', 'data: "猫🐈"}', '',
      'event:delta', ': comment', 'data:{"text":"一\\n二"}', '',
      'event: done', 'data: {}', '', '',
    ].join(newline));
    for (const parts of [[bytes], Array.from(bytes, byte => Uint8Array.of(byte))]) {
      const received = [];
      await readReplyStream(streamOf(parts), text => received.push(text));
      assert.deepEqual(received, ['猫🐈', '一\n二']);
    }
  }
});

test('client rejects empty, malformed, oversized, failed and truncated SSE replies', async () => {
  const delta = 'event: delta\ndata: {"text":"半句"}\n\n';
  const done = 'event: done\ndata: {}\n\n';
  const noop = () => {};
  const read = frame => readReplyStream(streamOf([Buffer.from(frame)]), noop);
  for (const frame of [
    done, delta, delta + done.slice(0, -1), delta + 'event: done\n\n',
    delta + 'event: done\ndata: null\n\n',
    'event: delta\ndata: {"text":1}\n\n' + done,
    'event: delta\ndata: {"text":"   "}\n\n' + done,
    delta + 'event: unknown\ndata: {}\n\n' + done,
    delta + 'event: delta\ndata: {\n\n' + done,
    delta + 'event: delta\ndata: {"text":"' + 'a'.repeat(1024 * 1024) + '"}\n\n' + done,
  ]) await assert.rejects(read(frame));
  await assert.rejects(read(delta + 'event: error\ndata: {"message":"本次失败"}\n\n' + done), /本次失败/);
  await assert.rejects(readReplyStream(streamOf([Uint8Array.of(0xff)]), noop));
  await assert.rejects(readReplyStream(null, noop));
});

test('client finishes on done without waiting for the socket to close', async () => {
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from('event: delta\ndata: {"text":"猫"}\n\nevent: done\ndata: {}\n\n'));
    },
    cancel() { cancelled = true; },
  });
  await readReplyStream(body, () => {});
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});

test('sword demo splits bold and code markers across events, preserving raw Markdown', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  const prompt = user('请列出令狐冲学过的两门剑法，再用文本代码块画出师承关系。');
  const parts = await ask(url, [prompt]);
  const text = parts.join('');
  assert.match(text, /^### 令狐冲/m);
  assert.match(text, /\*\*独孤九剑\*\*/);
  assert.match(text, /```text\n令狐冲\n  .*岳不群\n  .*风清扬\n```\n\n\S/);
  assert.match(parts.join('|'), /\*\|\*/);
  assert.match(parts.join('|'), /`\|``text/);
  assert.match(parts.join('|'), /``\|`\n\n/);
  assert.equal(buildContext([prompt, answer(text), user('再说一次')])[1].content, text);
});

test('JavaScript demo includes an indented code block', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  const text = (await ask(url, [user('用 JavaScript 写一个问候函数。')])).join('');
  assert.match(text, /```js\nfunction greet\(name\) \{\n  return [^\n]+\n\}/);
});
