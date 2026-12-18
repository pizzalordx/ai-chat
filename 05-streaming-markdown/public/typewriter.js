const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter('zh', { granularity: 'grapheme' })
  : null;

// 取到一个完整字符的末尾，避免把队列里的 emoji 切成两半。
function nextBoundary(text, size) {
  if (size >= text.length) return text.length;
  const part = graphemes?.segment(text).containing(size - 1);
  if (part) return part.index + part.segment.length;
  return /[\uD800-\uDBFF]/.test(text[size - 1]) ? size + 1 : size;
}

export function createTypewriter(onText, { instant = false } = {}) {
  let pending = '';
  let timer;
  let closed = false;
  let minBatch = 1;
  let renderError;
  let resolve;
  const drained = new Promise(done => { resolve = done; });

  function cancel() {
    closed = true;
    clearTimeout(timer);
    pending = '';
    resolve();
  }

  function tick() {
    timer = undefined;
    if (!pending) return;
    // 通常一次显示一个字。整段突然到达时，按积压量加速。
    const size = Math.max(minBatch, Math.ceil(pending.length / 60));
    let end = instant ? pending.length : nextBoundary(pending, size);
    // 两个 SSE 事件也可能分别给出同一字符的高、低代理项。
    if (!closed && end === pending.length && /[\uD800-\uDBFF]$/.test(pending)) end--;
    if (!end) return;
    const chunk = pending.slice(0, end);
    pending = pending.slice(end);
    // 哪怕刚好用尽队列，也给紧跟着到达的单字保留一次间隔。
    if (!instant && (!closed || pending)) timer = setTimeout(tick, 25);
    try {
      onText(chunk);
    } catch (error) {
      // 定时器里的异常不会自动传给等待 finish() 的调用方。
      renderError = error;
      cancel();
      return;
    }
    if (closed && !pending) resolve();
  }

  function push(text) {
    if (closed || !text) return;
    pending += text;
    if (timer === undefined) tick();
  }

  function setInstant(value) {
    instant = value;
    if (instant) {
      clearTimeout(timer);
      tick();
    }
  }

  async function finish() {
    if (!closed) {
      closed = true;
      // 收到结束事件后，剩余文字最多再分 40 批显示。
      minBatch = Math.max(1, Math.ceil(pending.length / 40));
      if (!pending) cancel();
      else if (timer === undefined) tick();
    }
    await drained;
    if (renderError) throw renderError;
  }

  return { push, finish, cancel, setInstant };
}
