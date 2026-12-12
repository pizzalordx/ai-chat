# 01 · 接通第一条聊天消息

在聊天框问“升级前要检查什么？”，页面会等到整段回答到齐再显示。这一课做单轮问答：每次发送都只带当前问题。这个目录可以单独下载运行，页面、服务端和测试都在里面。

## 先跑一次

使用 Node.js 20.19 或更新版本。在本目录打开终端，运行：

```sh
npm start
```

打开 [本机聊天页](http://127.0.0.1:3100)，看到“本地规则演示”后试试开头的问题。再输入“今天修好了三个按钮”，看看服务端怎样回显一条没预设过的话。在开发者工具的 Network 里点开 `POST /api/chat`，Payload 里只有 `message`，Response 里是一个完整的 `reply`。

## 写下发给模型的请求

浏览器把问题交给 Node 后，Node 会将其整理为一条 `user` 消息。打开 `lib/provider.mjs`，这里是连接供应商的完整函数：

```js
export function requestCompletion(config, messages, signal) {
  return fetch(config.endpoint, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + config.key,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ model: config.model, messages }),
    redirect: 'error',
    signal,
  });
}
```

请求头里的密钥来自本机环境。供应商会收到问题，返回一个 JSON 回答，服务端取出 `choices[0].message.content`，再交给页面。[模型请求](lib/provider.mjs) · [服务端入口](server.mjs)

## 验收

在本目录的另一个终端运行 `npm test`。想单独验证上面的函数，就运行 `node --test --test-name-pattern="model request" test/chat.test.mjs`。测试会启动一个本机模拟服务，核对 HTTP 方法、地址、认证头、模型 ID 和提问正文，再返回“已核对发布说明。”。聊天接口必须将这句话原样返回。[测试代码](test/chat.test.mjs)

有自己的兼容模型账户时，复制 `.env.example` 为 `.env`，填入 `OPENAI_API_KEY`、`OPENAI_MODEL` 和服务商的 `OPENAI_BASE_URL`，例如 `https://api.openai.com/v1`。按 Ctrl+C 结束旧服务，重新运行 `npm start`。页面右上角会显示模型 ID，可以问一个之前没有试过的问题。真实请求使用该账户的额度。

下一课保留这个聊天框和请求入口，把回答改成边生成边显示。
