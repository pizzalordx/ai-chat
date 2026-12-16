export function requestCompletion(config, messages, signal) {
  return fetch(config.endpoint, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + config.key,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({
      model: config.model,
      messages,
      stream: true,
    }),
    redirect: 'error',
    signal,
  });
}

// SSE 的空行分隔事件。换行符可能是 LF、CR 或跨两次读取的 CRLF。
async function* readFrames(body) {
  const decoder = new TextDecoderStream('utf-8', { fatal: true });
  const maxLength = 1024 * 1024;
  let buffered = '';
  let endedOnCR = false;
  for await (const chunk of body.pipeThrough(decoder)) {
    const next = endedOnCR && chunk.startsWith('\n') ? chunk.slice(1) : chunk;
    endedOnCR = chunk.endsWith('\r');
    buffered += next.replace(/\r\n?/g, '\n');
    let boundary;
    while ((boundary = buffered.indexOf('\n\n')) !== -1) {
      if (boundary > maxLength) throw new Error('oversized stream event');
      yield buffered.slice(0, boundary);
      buffered = buffered.slice(boundary + 2);
    }
    if (buffered.length > maxLength) throw new Error('oversized stream event');
  }
}

export async function* readDeltas(body) {
  for await (const frame of readFrames(body)) {
    const lines = frame.split('\n');
    if (lines.some(line => /^event:\s*error\s*$/.test(line))) throw new Error('provider error');
    const data = lines.filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart())
      .join('\n');
    if (!data) continue; // 心跳或注释
    if (data.trim() === '[DONE]') return;
    const event = JSON.parse(data);
    if (event.error || !Array.isArray(event.choices)) throw new Error('invalid provider event');
    const choice = event.choices[0];
    if (!choice) continue; // 用量统计可能单独发来
    const text = choice.delta?.content ?? choice.delta?.refusal;
    if (text != null && typeof text !== 'string') throw new Error('invalid delta');
    if (text) yield text;
    if (choice.finish_reason && choice.finish_reason !== 'stop') {
      throw new Error('incomplete answer');
    }
  }
  throw new Error('missing end of stream');
}
