import { buildContext, readReplyStream } from './chat.js';

const form = document.querySelector('#composer');
const prompt = document.querySelector('#prompt');
const send = document.querySelector('#send');
const thread = document.querySelector('#messages');
const status = document.querySelector('#status');
const template = document.querySelector('#turn');
const examples = document.querySelectorAll('.examples button');

// 只属于当前页面。失败的回答也能在页面上看到，发送时由 buildContext 筛选。
const messages = [];

function showRequest(details, context) {
  details.querySelector('.count').textContent = context.length + ' 条消息';
  const list = details.querySelector('ol');
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    if (!list.childElementCount) {
      for (const { role, content } of context) {
        const row = document.createElement('li');
        const label = document.createElement('code');
        label.textContent = role;
        const text = document.createElement('span');
        text.textContent = content;
        row.append(label, text);
        list.append(row);
      }
    }
    details.scrollIntoView({ block: 'nearest' });
  });
}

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
  const question = prompt.value.trim();
  if (!question || send.disabled) return;

  const user = { role: 'user', content: question };
  let context;
  try {
    context = buildContext([...messages, user]);
  } catch (error) {
    status.className = 'error';
    status.textContent = error.message;
    return;
  }

  const reply = { role: 'assistant', content: '', status: 'streaming' };
  messages.push(user, reply);
  send.disabled = true;
  prompt.value = '';
  document.querySelector('#welcome').hidden = true;
  const turn = template.content.firstElementChild.cloneNode(true);
  turn.querySelector('.question').textContent = question;
  const answer = turn.querySelector('.answer');
  const timing = turn.querySelector('.timing');
  const output = document.createTextNode('');
  answer.append(output);
  showRequest(turn.querySelector('.context'), context);
  thread.append(turn);
  thread.scrollTop = thread.scrollHeight;
  status.className = 'waiting';
  status.textContent = '正在等待第一段…';

  const started = performance.now();
  const elapsed = () => ((performance.now() - started) / 1000).toFixed(2) + ' 秒';
  let count = 0;
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: context }),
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
    if (!output.data.trim()) throw new Error('没有收到有效文字，请重试。');
    reply.content = output.data;
    reply.status = 'complete';
    timing.textContent += ' · 全程 ' + elapsed();
    status.className = 'complete';
    status.textContent = '回答完成 · 共 ' + count + ' 段';
  } catch (error) {
    reply.status = 'error';
    const notice = turn.querySelector('.error');
    notice.textContent = error instanceof TypeError ? '连接失败，请检查本机服务。' : error.message;
    notice.hidden = false;
    status.className = 'error';
    status.textContent = '本轮未完成，后续不会带上这轮问答';
    if (!prompt.value) prompt.value = question;
    notice.scrollIntoView({ block: 'nearest' });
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
  document.querySelector('#hint').textContent = '先说“我叫任我行”，再问“我叫什么？”';
  for (const button of examples) button.disabled = false;
  send.disabled = false;
} catch {
  status.className = 'error';
  status.textContent = '无法连接本机服务，请检查终端里的启动地址。';
}
