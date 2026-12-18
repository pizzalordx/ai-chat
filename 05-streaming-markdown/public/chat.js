import { readSSE } from './sse.js';

// 这些是本课的请求上限，按 JS 字符串长度计算。
const maxMessageLength = 8000;
const maxTotalLength = 32000;
const maxMessages = 41;

function asMessage({ role, content }) {
  return { role, content };
}

function hasContent(message) {
  return typeof message?.content === 'string' && message.content.trim().length > 0;
}

export function buildContext(messages) {
  const current = messages.at(-1);
  if (current?.role !== 'user' || !hasContent(current)) {
    throw new Error('最后一条需要是用户问题。');
  }
  if (current.content.length > maxMessageLength) throw new Error('问题最多 8000 个字符。');

  // 给当前问题留好位置，再从最近的一轮开始，成对加入问答。
  const context = [asMessage(current)];
  let size = current.content.length;
  for (let i = messages.length - 2; i > 0; i -= 2) {
    const question = messages[i - 1];
    const reply = messages[i];
    if (question?.role !== 'user' || reply?.role !== 'assistant') continue;
    if (reply.status !== 'complete' || !hasContent(question) || !hasContent(reply)) continue;

    const pairSize = question.content.length + reply.content.length;
    if (question.content.length > maxMessageLength || reply.content.length > maxMessageLength ||
        size + pairSize > maxTotalLength || context.length + 2 > maxMessages) break;

    context.unshift(
      asMessage(question),
      asMessage(reply),
    );
    size += pairSize;
  }
  return context;
}

export async function readReplyStream(body, onDelta) {
  if (!body) throw new Error('服务没有返回数据流。');
  let hasText = false;
  try {
    for await (const { event, data } of readSSE(body)) {
      const payload = JSON.parse(data);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('回复数据格式有误。');
      }
      if (event === 'error') throw new Error(payload.message || '模型回复失败。');
      if (event === 'done') {
        if (!hasText) throw new Error('没有收到回答，请重试。');
        return;
      }
      if (event !== 'delta' || typeof payload.text !== 'string') {
        throw new Error('回复数据格式有误。');
      }
      if (!payload.text) continue;
      if (payload.text.trim()) hasText = true;
      onDelta(payload.text); // 单独传来的空格和换行也可能是代码的一部分。
    }
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('回复数据格式有误。');
    if (error instanceof TypeError) throw new Error('回复数据不完整，请重试。');
    throw error;
  }
  throw new Error('回复中断了，可以重试。');
}
