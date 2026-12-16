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
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let tail = '';
  let hasText = false;

  function handle(line) {
    if (!line.trim()) return false;
    let event;
    try { event = JSON.parse(line); } catch { throw new Error('回复数据格式有误。'); }
    if (event?.type === 'done') {
      if (!hasText) throw new Error('没有收到回答，请重试。');
      return true;
    }
    if (event?.type === 'error') throw new Error(event.message || '模型回复失败。');
    if (event?.type !== 'delta' || typeof event.text !== 'string') throw new Error('回复数据格式有误。');
    if (!event.text) return false;
    hasText = true;
    onDelta(event.text);
    return false;
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      // 解码器保留未凑齐的字节，tail 保留还没读完的那一行。
      tail += decoder.decode(
        value, { stream: true }
      );
      const rows = tail.split('\n');
      tail = rows.pop();
      for (const line of rows) {
        if (handle(line)) return;
      }
    }
    if (!handle(tail + decoder.decode())) throw new Error('回复中断了，可以重试。');
  } catch (error) {
    if (error instanceof TypeError) throw new Error('回复数据不完整，请重试。');
    throw error;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
