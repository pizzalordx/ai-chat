// Node 和浏览器共用。只拆 SSE 事件，具体的 JSON 格式由各自的调用方决定。
function parseFrame(frame) {
  let event = '';
  const data = [];
  for (const line of frame.split('\n')) {
    // 忽略冒号开头的注释以及本课不用的 id、retry 等字段。
    if (line.startsWith('event:')) event = line.slice(6).replace(/^ /, '');
    if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    if (line === 'data') data.push('');
  }
  if (event || data.length) return { event, data: data.join('\n') };
}

export async function* readSSE(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const maxLength = 1024 * 1024;
  let buffer = '';
  let endedOnCR = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        decoder.decode(); // 检查最后一个字符是否完整
        return;           // 没有空行收尾的事件不能当作完整消息
      }
      let chunk = decoder.decode(value, { stream: true });
      if (!chunk) continue;
      // LF、CR、CRLF 都表示换行。跨次读取的 CRLF 只计一次。
      if (endedOnCR && chunk.startsWith('\n')) chunk = chunk.slice(1);
      endedOnCR = chunk.endsWith('\r');
      buffer += chunk.replace(/\r\n?/g, '\n');

      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        if (end > maxLength) throw new Error('单个事件过长。');
        const frame = parseFrame(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
        if (frame) yield frame;
      }
      if (buffer.length > maxLength + 1) throw new Error('单个事件过长。');
    }
  } finally {
    // 收到结束标记就释放连接，不等对方关掉它。
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
