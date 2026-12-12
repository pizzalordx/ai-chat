const form = document.querySelector('#composer');
const prompt = document.querySelector('#prompt');
const send = document.querySelector('#send');
const thread = document.querySelector('#messages');
const status = document.querySelector('#status');

function bubble(role, text) {
  const row = document.createElement('article');
  row.className = 'message ' + role;
  const label = document.createElement('strong');
  label.textContent = role === 'user' ? '你' : '回声';
  const body = document.createElement('p');
  body.textContent = text;
  row.append(label, body);
  thread.append(row);
  return body;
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
  thread.replaceChildren();
  bubble('user', message);
  const body = bubble('assistant', '');
  status.textContent = '正在等待回答…';
  try {
    const response = await fetch('/api/chat', {
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({message}),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    body.textContent = (await response.json()).reply;
    status.textContent = '回答完成。';
  } catch (error) {
    status.textContent = error.message || '发送失败，请重试。';
  } finally {
    send.disabled = false;
    prompt.focus();
  }
});

try {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('config');
  const config = await response.json();
  document.querySelector('#mode').textContent = config.mode === 'demo' ? '本地规则演示' : config.model;
  send.disabled = false;
} catch {
  status.textContent = '无法连接本机服务，请检查终端里的启动地址。';
}
