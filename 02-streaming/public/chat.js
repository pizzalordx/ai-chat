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
