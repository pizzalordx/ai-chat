import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createChatServer, readConfig } from '../server.mjs';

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
  assert.match((await result.json()).reply, /核对版本说明/);
});

test('model request uses the server key and returns the provider answer', async t => {
  let received;
  const upstream = await listen(t, createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    received = {method:req.method,path:req.url,key:req.headers.authorization,json:JSON.parse(body)};
    res.writeHead(200, {'content-type':'application/json'});
    res.end(JSON.stringify({choices:[{message:{content:'已核对发布说明。'}}]}));
  }));
  const config = readConfig({OPENAI_API_KEY:'fixture-key',OPENAI_MODEL:'fixture-model',OPENAI_BASE_URL:upstream + '/v1'});
  const url = await listen(t, createChatServer(config));
  const result = await post(url, {message:question});
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {reply:'已核对发布说明。'});
  assert.deepEqual(received, {method:'POST',path:'/v1/chat/completions',key:'Bearer fixture-key',
    json:{model:'fixture-model',messages}});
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
