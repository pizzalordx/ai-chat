import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createChatServer, readConfig } from '../server.mjs';
import { readDeltas } from '../lib/provider.mjs';
import { readReplyStream } from '../public/chat.js';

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

const question = '升级前要检查什么？';
const messages = [{role:'user', content:question}];
const deltaLine = content => 'data: ' + JSON.stringify({choices:[{delta:{content}}]});
const post = (url, input) => fetch(url + '/api/chat', {
  method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(input),
});

test('demo works without a key and serves the page', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  assert.equal((await fetch(url + '/')).status, 200);
  assert.equal((await fetch(url + '/.env')).status, 404);
  assert.deepEqual(await (await fetch(url + '/api/config')).json(), {mode:'demo',model:'本地演示'});
  const result = await post(url, {message:question});
  assert.equal(result.status, 200);
  const chunks = [];
  await readReplyStream(result.body, text => chunks.push(text));
  assert.ok(chunks.length > 1);
  assert.match(chunks.join(''), /核对版本说明/);
});

test('breakfast demo sends ten names, one per delta', async t => {
  const url = await listen(t, createChatServer(readConfig({})));
  const response = await post(url, {message:'给我想十个早餐店名字。'});
  const parts = [];
  await readReplyStream(response.body, text => parts.push(text));
  assert.equal(parts.length, 10);
  assert.equal(parts[0], '1. 早点见面');
  assert.equal(parts[9], '\n10. 明早还来');
  assert.equal(parts.join('').split('\n').length, 10);
});

test('model request uses the server key and streams before the provider finishes', async t => {
  let received, sendRest;
  const upstream = await listen(t, createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received = {method:req.method,path:req.url,key:req.headers.authorization,json:JSON.parse(body)};
    res.writeHead(200, {'content-type':'text/event-stream'});
    // 只有浏览器读到第一段，上游才会接着发。超时仅用于防止回归时死等。
    res.setTimeout(3000, () => res.destroy());
    sendRest = () => res.end(deltaLine('。') + '\n\ndata: [DONE]\n\n');
    res.write(deltaLine('猫') + '\n\n');
  }));
  const config = readConfig({OPENAI_API_KEY:'fixture-key',OPENAI_MODEL:'fixture-model',OPENAI_BASE_URL:upstream + '/v1'});
  const url = await listen(t, createChatServer(config));
  const result = await post(url, {message:question});
  assert.equal(result.status, 200);
  assert.match(result.headers.get('content-type'), /ndjson/);
  const chunks = [];
  await readReplyStream(result.body, text => {
    chunks.push(text);
    if (chunks.length === 1) sendRest();
  });
  assert.deepEqual(chunks, ['猫','。']);
  assert.deepEqual(received, {method:'POST',path:'/v1/chat/completions',key:'Bearer fixture-key',
    json:{model:'fixture-model',messages,stream:true}});
  assert.deepEqual(await (await fetch(url + '/api/config')).json(), {mode:'live',model:'fixture-model'});
});

test('rejects incomplete configuration, malformed chat input, and upstream HTTP failures', async t => {
  assert.throws(() => readConfig({OPENAI_API_KEY:'only'}), /同时设置/);
  const upstream = await listen(t, createServer((req,res) => { res.writeHead(401); res.end('fixture-private-error'); }));
  const config = readConfig({OPENAI_API_KEY:'fixture-key',OPENAI_MODEL:'demo-model',OPENAI_BASE_URL:upstream});
  const url = await listen(t, createChatServer(config));
  assert.equal((await post(url, {})).status, 400);
  const response = await post(url, {message:question});
  assert.equal(response.status, 502);
  const data = await response.json();
  assert.match(data.error, /401/);
  assert.doesNotMatch(data.error, /fixture-private-error|fixture-key/);
});

test('provider rate limit gives a retry hint without exposing the provider response', async t => {
  const upstream = await listen(t, createServer((req, res) => {
    res.writeHead(429);
    res.end('fixture-private-error');
  }));
  const config = readConfig({OPENAI_API_KEY:'fixture-key', OPENAI_MODEL:'fixture-model', OPENAI_BASE_URL:upstream});
  const url = await listen(t, createChatServer(config));
  const response = await post(url, {message:'我叫任我行。'});
  assert.equal(response.status, 429);
  const {error} = await response.json();
  assert.match(error, /429.*稍后重试/);
  assert.doesNotMatch(error, /fixture-private-error|fixture-key/);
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

test('decode deltas across UTF-8 and JSON boundaries; detect a missing done', async () => {
  const text = '{"type":"delta","text":"猫"}\n{"type":"delta","text":"。"}\n{"type":"done"}\n';
  const pieces = Array.from(new TextEncoder().encode(text), byte => Uint8Array.of(byte));
  const received = [];
  await readReplyStream(streamOf(pieces), text => received.push(text));
  assert.deepEqual(received, ['猫','。']);
  const partial = new TextEncoder().encode('{"type":"delta","text":"半句"}\n');
  await assert.rejects(readReplyStream(streamOf([partial]), () => {}), /中断/);
});

test('client handles merged lines and rejects empty, malformed or damaged streams', async () => {
  const done = '{"type":"done"}\n';
  const data = '{"type":"delta","text":"一\\n二"}\n';
  const received = [];
  await readReplyStream(streamOf([Buffer.from(data + done)]), text => received.push(text));
  assert.deepEqual(received, ['一\n二']);
  for (const invalid of [Buffer.from(done), Buffer.from('broken\n'), Uint8Array.of(0xff)]) {
    await assert.rejects(readReplyStream(streamOf([invalid]), () => {}));
  }
});

test('truncated provider SSE emits an error after the partial reply', async t => {
  const upstream = await listen(t, createServer((req,res) => {
    res.writeHead(200, {'content-type':'text/event-stream'});
    res.end('data: {"choices":[{"delta":{"content":"开头"}}]}\n\n');
  }));
  const config = readConfig({OPENAI_API_KEY:'fixture',OPENAI_MODEL:'fixture',OPENAI_BASE_URL:upstream});
  const url = await listen(t, createChatServer(config));
  const response = await post(url, {message:question});
  const received = [];
  await assert.rejects(readReplyStream(response.body, text => received.push(text)), /中断/);
  assert.deepEqual(received, ['开头']);
});
