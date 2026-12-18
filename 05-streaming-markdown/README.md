# 第 5 课 · 让回答边打字，边排版

这版「回声」保留了多轮对话、会话切换、本地历史和「本轮请求」。新增两种显示节奏，以及 Markdown 排版、原文对照和代码复制。整课可以单独拷走，用 Node.js 20.19 或更高版本运行，无需安装依赖或连接 CDN。

## 先跑一个不用密钥的实验

在本课目录打开终端。如果上一课还占用 3100 端口，先按 Ctrl+C 停止它，或者改用 `PORT=3110 npm run demo`。演示模式会忽略模型配置。

```sh
npm run demo
```

打开 [本机聊天页](http://127.0.0.1:3100/)，确认右上角显示「本地规则演示」。回车发送，Shift + 回车换行。发送下面这句。

```text
请列出令狐冲学过的两门剑法，再用文本代码块画出师承关系。
```

1. 选「即时」发一次，再新建对话选「打字机」发一次。两次都应收到 7 个文字片段。观察「首段」「收完」「显示完」三个时间，它们都从本次发送开始计算。打字机模式下，接收结束时屏幕可能还在出字。
2. 点「查看原文」，能看到星号和反引号。切回「查看排版」，两门剑法有加粗，师承图独立成块。点「复制代码」，粘贴进纯文本编辑器，核对缩进。长代码在块内横向滚动。
3. 刷新后继续问“谁教的？”，展开第二条回答的「本轮请求」。上一轮助手消息应保留 Markdown 原文。演示按关键词返回固定内容，这一步只看请求。
4. 试试“用 JavaScript 写一个问候函数。” 生成中切到「即时」，已排队的字会一次显示出来。浏览器启用减少动态效果时默认使用即时模式。

## 从网络读到屏幕

- [server.mjs](server.mjs) 的 `sendReply()` 发出具名 SSE 事件。浏览器仍用 `fetch` 提交 `POST /api/chat`，请求体包含 `messages`，响应类型为 `text/event-stream`。上游和下游共用 [sse.js](public/sse.js) 处理 UTF-8 字节、跨包换行和事件边界。模型凭据与上游报错详情留在服务端。
- [chat.js](public/chat.js) 的 `readReplyStream()` 逐个读取事件。每个 `delta` 携带一段文字，`done` 标记正常收完。缺少结束事件、格式错误或收到 `error` 时保留已收到的文字，整轮跳过后续上下文。
- [typewriter.js](public/typewriter.js) 的 `push()` 接收片段，通常每 25 毫秒显示一小批，积压时加速。第一个字尽快显示，`finish()` 等队列清空。页面转到后台会直接消化积压，避免计时器被限速。
- [app.js](public/app.js) 的 `showText()` 累积已经轮到显示的原文，`draw()` 合并同一帧内的排版。完成时再按完整原文排一次。切换会话和刷新后仍调用 [markdown.js](public/markdown.js) 的 `renderMarkdown()`。
- [本地 Markdown 解析器](public/vendor/markdown-it.min.js) 使用 markdown-it 14.3.0 的浏览器构建，附[许可说明](public/vendor/LICENSES.txt)。只对助手回答排版。原始 HTML 不执行，图片不会自动加载，只接受 HTTP 和 HTTPS 链接。代码复制取自代码块的纯文本。

可以用浏览器开发者工具查看响应，也可以在另一个终端运行以下命令，观察空行如何隔开事件。请先确认运行的是本地演示。

```sh
curl -N http://127.0.0.1:3100/api/chat \
  -H 'Content-Type: application/json' \
  -H 'X-Chat-Mode: demo' \
  -d '{"messages":[{"role":"user","content":"令狐冲的剑法"}]}'
```

**练习**　找到 `send()` 里的 `await writer.finish()`。在自己的副本里临时去掉 `await`，选择「打字机」重新提问。清理逻辑会提早取消积压，回答后半截可能丢失。改回来，再比较两种模式的原文。

## 连接自己的模型

复制 [.env.example](.env.example) 为同目录的 `.env`。已有配置时直接编辑。使用 DeepSeek Flash 时，设置 `OPENAI_BASE_URL=https://api.deepseek.com`、`OPENAI_MODEL=deepseek-flash`，在本机填写 `OPENAI_API_KEY`。服务兼容支持流式 Chat Completions 的接口。按 Ctrl+C 停掉演示，运行以下命令，再刷新页面。

```sh
npm start
```

聊天记录以明文保存在当前浏览器的站点数据中。第五课的演示和真实模型分别使用 `ai-chat:05:demo:v1`、`ai-chat:05:live:v1`，不会读写第四课的历史。切换服务模式后旧页面会提示刷新。使用真实模型会发送本次问题和选中的上下文，并可能消耗额度。请勿提交密钥或粘贴私人资料。

## 验证

```sh
npm test
```

测试使用本机模拟服务，覆盖 SSE 分片和断流、打字机队列、Markdown 安全边界、会话恢复与上下文。第 6 课再加停止和重新生成。

延伸阅读可查看 [MDN 的 SSE 事件流格式](https://developer.mozilla.org/zh-CN/docs/Web/API/Server-sent_events/Using_server-sent_events) 和 [CommonMark 对围栏代码块的定义](https://spec.commonmark.org/0.31.2/#fenced-code-blocks)。
