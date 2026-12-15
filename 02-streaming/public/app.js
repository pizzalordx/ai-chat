import { readReplyStream } from './chat.js';

const form = document.querySelector('#composer');
const prompt = document.querySelector('#prompt');
const send = document.querySelector('#send');
const thread = document.querySelector('#messages');
const status = document.querySelector('#status');
const answer = document.querySelector('#answer');
const timing = document.querySelector('#timing');
const examples = document.querySelectorAll('.examples button');

for (const button of examples) {
  button.addEventListener('click', () => {
    prompt.value = button.textContent;
    prompt.focus();
  });
}

prompt.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat && !send.disabled) form.requestSubmit(send);
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  const message = prompt.value.trim();
  if (!message || send.disabled) return;
  send.disabled = true;
  prompt.value = '';
  document.querySelector('#welcome').hidden = true;
  document.querySelector('#exchange').hidden = false;
  document.querySelector('#question').textContent = message;
  const output = document.createTextNode('');
  answer.replaceChildren(output);
  thread.scrollTop = thread.scrollHeight;
  timing.textContent = '';
  status.className = 'waiting';
  status.textContent = '正在等待第一段…';

  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(2) + ' 秒';
  let count = 0;
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    await readReplyStream(response.body, text => {
      const nearEnd = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 40;
      if (count === 0) {
        timing.textContent = '首段 ' + elapsed();
        status.className = 'streaming';
        answer.classList.add('streaming');
      }
      output.appendData(text);
      count += 1;
      status.textContent = '正在接收 · 已收到 ' + count + ' 段';
      if (nearEnd) thread.scrollTop = thread.scrollHeight;
    });
    timing.textContent += ' · 全程 ' + elapsed();
    status.className = 'complete';
    status.textContent = '回答完成 · 共 ' + count + ' 段';
  } catch (error) {
    status.className = 'error';
    status.textContent = error instanceof TypeError ? '连接失败，请检查本机服务。' : error.message;
    if (!prompt.value) prompt.value = message;
  } finally {
    answer.classList.remove('streaming');
    send.disabled = false;
    prompt.focus({ preventScroll: true });
  }
});

try {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('config');
  const config = await response.json();
  const demo = config.mode === 'demo';
  document.querySelector('#mode').textContent = demo ? '本地规则演示' : config.model;
  document.querySelector('#hint').textContent = demo
    ? '选个问题，按下回车，看看预设回答如何逐段出现。'
    : '选个问题或自己输入，按下回车开始单轮对话。';
  for (const button of examples) button.disabled = false;
  send.disabled = false;
} catch {
  status.className = 'error';
  status.textContent = '无法连接本机服务，请检查终端里的启动地址。';
}
