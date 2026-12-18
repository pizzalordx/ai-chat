import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { requestCompletion, readDeltas } from './lib/provider.mjs';

const assets = new Map([
  ['/', ['index.html','text/html']], ['/index.html', ['index.html','text/html']],
  ['/app.js', ['app.js','text/javascript']], ['/style.css', ['style.css','text/css']],
  ['/chat.js', ['chat.js','text/javascript']], ['/history.js', ['history.js','text/javascript']],
  ['/sse.js', ['sse.js','text/javascript']], ['/typewriter.js', ['typewriter.js','text/javascript']],
  ['/markdown.js', ['markdown.js','text/javascript']],
  ['/vendor/markdown-it.min.js', ['vendor/markdown-it.min.js','text/javascript']],
]);

const policy = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "connect-src 'self'",
  "img-src data:", "frame-src 'none'", "frame-ancestors 'none'", "object-src 'none'",
  "base-uri 'none'", "form-action 'self'",
].join('; ');

export function readConfig(env) {
  const key = env.OPENAI_API_KEY?.trim();
  const model = env.OPENAI_MODEL?.trim();
  if (!key && !model) return {mode:'demo', model:'本地演示'};
  if (!key || !model) throw new Error('请同时设置 OPENAI_API_KEY 和 OPENAI_MODEL。');
  const base = new URL(env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1');
  const local = ['localhost','127.0.0.1','[::1]'].includes(base.hostname);
  if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
      base.username || base.password || base.search || base.hash) {
    throw new Error('请填写 HTTPS 模型基础地址，本机模拟服务也可用 HTTP。');
  }
  return {mode:'live', key, model, endpoint:base.href.replace(/\/+$/, '') + '/chat/completions'};
}

class InputError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(res, status, data) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}

async function readMessages(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new InputError(415, '消息需要使用 JSON 格式。');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw new InputError(413, '消息太长，请缩短后重试。');
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new InputError(400, '消息 JSON 无效。'); }
  const messages = input?.messages;
  // 至多 20 轮完整问答，加上这次的用户问题。
  if (!Array.isArray(messages) || messages.length % 2 !== 1 || messages.length > 41) {
    throw new InputError(400, '需要以当前问题结尾的对话。');
  }
  let size = 0;
  return messages.map((entry, index) => {
    const role = index % 2 === 0 ? 'user' : 'assistant';
    if (entry?.role !== role) {
      throw new InputError(400, '第 ' + (index + 1) + ' 条消息应来自' + (role === 'user' ? '用户' : '助手') + '。');
    }
    if (typeof entry.content !== 'string' || !entry.content.trim() || entry.content.length > 8000) {
      throw new InputError(400, '每条消息需要 1 至 8000 个字符。');
    }
    size += entry.content.length;
    if (size > 32000) throw new InputError(400, '对话太长，请缩短后再试。');
    return { role, content: entry.content };
  });
}

function introducedName(text) {
  return text.trim().match(/^(?:我叫|我的名字是)(?!什么)([\p{L}\p{N}·_-]{1,20})/u)?.[1];
}

function wantsShopNames(question) {
  return question.includes('早餐店') && /十个|10个/.test(question) && question.includes('名');
}

function wantsJavaScript(question) {
  return /\b(?:JavaScript|JS)\b(?!:)/i.test(question);
}

function demoReply(messages) {
  const question = messages.at(-1).content;
  if (wantsJavaScript(question)) {
    return [
      '把名字传给 `greet`，就能换一句问候。', '',
      '```js',
      'function greet(name) {',
      '  return `幸会，${name}！`;',
      '}',
      '',
      "console.log(greet('令狐冲'));",
      '```', '',
      '运行后会输出 **幸会，令狐冲！**',
    ].join('\n');
  }
  if (/第一个店名(是什么|叫什么)/.test(question)) {
    // 直接读这次收到的助手回答，即便演示名单换了，追问也能对上。
    const list = messages.findLast((message, i) =>
      message.role === 'assistant' && wantsShopNames(messages[i - 1].content)
    );
    const first = list?.content.match(/^1\. ([^\r\n]+)/m)?.[1];
    return first ? '第一个店名是“' + first + '”。' : '这次没有收到之前的早餐店名单。';
  }
  if (/我叫什么|我的名字是什么/.test(question)) {
    // 只在这次请求携带的历史中查找，优先使用最近一次自我介绍。
    for (let i = messages.length - 3; i >= 0; i -= 2) {
      const name = introducedName(messages[i].content);
      if (name) return '你叫' + name + '。';
    }
    return '你还没有在这段对话里介绍自己。';
  }
  const name = introducedName(question);
  if (name) return '你好，' + name + '。';
  if (question.includes('升级')) return '升级前先看两项。\n1. 核对版本说明里的不兼容改动。\n2. 用当前版本跑一遍关键测试，留下升级前可比较的结果。';
  if (question.includes('缓存')) return '缓存会暂存一份常用数据，下次读取时可以少做一次计算。比如聊天页可以缓存头像，切换对话时无需重新下载。';
  return '本地回声：' + question;
}

async function* demoDeltas(messages, signal) {
  const question = messages.at(-1).content;
  if (wantsShopNames(question)) {
    const names = [
      '早点见面', '一笼晨光', '早安豆花', '天亮开饭', '巷口有粥',
      '麦香七点半', '热乎小铺', '太阳刚出锅', '小城第一口', '明早还来',
    ];
    for (const [index, name] of names.entries()) {
      await pause(index === 0 ? 150 : 320, undefined, {signal});
      yield (index ? '\n' : '') + (index + 1) + '. ' + name;
    }
    return;
  }

  if (/剑法|师承|关系图/.test(question) && !wantsJavaScript(question)) {
    // 故意拆开粗体和代码围栏，展示单个事件中的内容未必是完整的 Markdown。
    const parts = [
      '### 令狐冲的两门剑法\n\n- *',
      '*华山剑法**，由师父岳不群传授。\n- *',
      '*独孤九剑**，由风清扬在思过崖传授。\n\n`',
      '``text\n令狐冲\n',
      '  ├─ 华山剑法 ← 岳不群\n',
      '  └─ 独孤九剑 ← 风清扬\n``',
      '`\n\n试着复制这段 `text`，看看两行缩进还在不在。',
    ];
    for (const part of parts) {
      await pause(140, undefined, {signal});
      yield part;
    }
    return;
  }

  // 长问题也在约 60 段内回显，避免演示耗尽请求时限。
  const chars = Array.from(demoReply(messages));
  const size = Math.max(4, Math.ceil(chars.length / 60));
  for (let i = 0; i < chars.length; i += size) {
    await pause(65, undefined, {signal});
    yield chars.slice(i, i + size).join('');
  }
}

function encodeEvent(event, data) {
  // 文本里的换行由 JSON 转义，只有事件末尾有真正的空行。
  return 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
}

async function sendReply(res, config, messages, signal) {
  let deltas;
  if (config.mode === 'demo') {
    deltas = demoDeltas(messages, signal);
  } else {
    const upstream = await requestCompletion(config, messages, signal);
    const mime = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!upstream.ok || !upstream.body || mime !== 'text/event-stream') {
      await upstream.body?.cancel().catch(() => {});
      if (upstream.status === 429) {
        throw new InputError(429, '模型服务暂时限制了请求（HTTP 429），请稍后重试。');
      }
      if (!upstream.ok) throw new InputError(502, '模型服务返回 HTTP ' + upstream.status + '，请检查模型和额度。');
      throw new InputError(502, '模型未返回事件流，请检查接口地址和模型是否支持流式输出。');
    }
    deltas = readDeltas(upstream.body);
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  let hasText = false;
  for await (const text of deltas) {
    if (text.trim()) hasText = true;
    if (!res.write(encodeEvent('delta', {text}))) await once(res, 'drain', {signal});
  }
  if (!hasText) throw new Error('empty response');
  res.end(encodeEvent('done', {}));
}

export function createChatServer(config) {
  return createServer(async (req, res) => {
    res.setHeader('cache-control','no-store');
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('content-security-policy', policy);
    const host = req.headers.host || '';
    if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host) ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      return json(res, 403, {error:'请从本机聊天页访问。'});
    }
    const path = req.url.split('?')[0];
    try {
      if (req.method === 'GET' && path === '/api/config') {
        return json(res, 200, {mode:config.mode, model:config.model});
      }
      if (req.method === 'POST' && path === '/api/chat') {
        // 旧的演示标签页不能在服务切换后把历史发给真实模型。
        const pageMode = req.headers['x-chat-mode'];
        if ((req.headers.origin || pageMode !== undefined) && pageMode !== config.mode) {
          return json(res, 409, {error:'服务模式已切换，请刷新页面后再提问。'});
        }
        const messages = await readMessages(req);
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
        if (!res.destroyed) await sendReply(res, config, messages, signal);
        return;
      }
      if (['GET','HEAD'].includes(req.method) && assets.has(path)) {
        const [name, type] = assets.get(path);
        const body = await readFile(new URL('./public/' + name, import.meta.url));
        res.writeHead(200, {'content-type':type + '; charset=utf-8'});
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      json(res, 404, {error:'没有这个接口。'});
    } catch (error) {
      if (!res.destroyed && !res.writableEnded) {
        if (res.headersSent) res.end(encodeEvent('error', {message:'回复已中断，请重试。'}));
        else json(res, error.status || 502, {error:error instanceof InputError ? error.message : '模型服务未能返回有效回答，请检查配置或稍后重试。'});
      }
    }
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const config = readConfig(process.argv.includes('--demo') ? {} : process.env);
    const port = Number(process.env.PORT || 3100);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需为 1–65535 的整数。');
    const server = createChatServer(config);
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? '端口已占用，请先停止前一课或修改 PORT。' : '本机服务启动失败。');
      process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => console.log(config.model + ' · http://127.0.0.1:' + port));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
