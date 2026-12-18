import { readSSE } from '../public/sse.js';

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

export async function* readDeltas(body) {
  for await (const { event: name, data } of readSSE(body)) {
    if (name === 'error') throw new Error('provider error');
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
