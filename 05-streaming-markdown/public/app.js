import { buildContext, readReplyStream } from './chat.js';
import { restoreWorkspace, currentChat, createChat, selectChat, deleteChat } from './history.js';
import { createTypewriter } from './typewriter.js';
import { renderMarkdown, previewText, copyCode } from './markdown.js';

const $ = id => document.getElementById(id);
const input = $('prompt');
const messages = $('messages');
const drafts = new Map(); // 草稿只在本页内切换，刷新后不保留。
// 分开保存演示和真实模型的对话，切换模式后不把演示记录带进真实请求。
let storageKey;
let mode;
let saved = null;
let saveTimer;
let ready = false;
let sending = false;
let outdated = false;
let activeWriter;
let instant;

function setPace(immediate) {
  instant = immediate;
  $('typing').setAttribute('aria-pressed', String(!instant));
  $('instant').setAttribute('aria-pressed', String(instant));
  activeWriter?.setInstant(instant || document.hidden);
}
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
setPace(reducedMotion.matches);
reducedMotion.onchange = event => setPace(event.matches);
$('typing').onclick = () => setPace(false);
$('instant').onclick = () => setPace(true);
messages.addEventListener('click', event => {
  const button = event.target.closest('.copy-code');
  if (button) void copyCode(button);
});

function storageWarning(text) {
  $('warning').textContent = text;
  $('warning').hidden = !text;
  $('notice').textContent = text ? '本页未同步到本地记录' : '记录保存在当前浏览器';
}

async function loadWorkspace() {
  const response = await fetch('/api/config');
  if (!response.ok) throw new Error('无法连接本机服务。');
  const config = await response.json();
  mode = config.mode;
  $('mode').textContent = config.mode === 'demo' ? '本地规则演示' : config.model;
  storageKey = 'ai-chat:05:' + config.mode + ':v1';
  try {
    saved = localStorage.getItem(storageKey);
  } catch {
    storageWarning('浏览器未开放本地存储，对话仅在此页保留。');
  }
  return restoreWorkspace(saved);
}
let state;

function save() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  try {
    // 旧标签页不能把其他标签页已删除的对话重新写回来。
    if (outdated || localStorage.getItem(storageKey) !== saved) {
      outdated = true;
      storageWarning('其他标签页已修改对话。请复制未保存的文字，再刷新此页。');
      updateControls();
      return;
    }
    const snapshot = JSON.stringify(state);
    localStorage.setItem(storageKey, snapshot);
    saved = snapshot;
    storageWarning('');
  } catch {
    storageWarning('当前浏览器无法保存更改，刷新后可能丢失。请先复制需要保留的文字。');
  }
}

window.addEventListener('storage', event => {
  if (event.key === storageKey || event.key === null) {
    outdated = true;
    save();
  }
});
window.addEventListener('pagehide', () => { if (sending) save(); });
document.addEventListener('visibilitychange', () => {
  activeWriter?.setInstant(instant || document.hidden);
  if (document.hidden && sending) save();
});

function setStatus(text, type = '') {
  $('status').textContent = text;
  $('status').className = type;
}

function updateControls() {
  const locked = !ready || sending || outdated;
  $('send').disabled = locked;
  for (const button of document.querySelectorAll('#threads button, #new-chat, #new-mobile')) {
    button.disabled = locked;
  }
  for (const button of document.querySelectorAll('.examples button')) {
    button.disabled = locked;
  }
}

// 手机用模态抽屉，桌面复用同一份会话列表。
const drawer = $('drawer');
$('open-list').onclick = () => {
  drawer.append($('sidebar'));
  drawer.showModal();
};
drawer.onclose = () => $('workspace').prepend($('sidebar'));
$('close-list').onclick = () => drawer.close();
drawer.onclick = event => { if (event.target === drawer) drawer.close(); };
matchMedia('(max-width: 720px)').onchange = () => drawer.close();

function titleOf(chat) {
  return Array.from(chat.messages[0]?.content || '新对话').slice(0, 32).join('');
}

function switchTo(change) {
  if (!ready || sending || outdated) return;
  drafts.set(state.current, input.value);
  change();
  input.value = drafts.get(state.current) || '';
  drawer.close();
  save();
  renderChat();
  input.focus({preventScroll: true});
}
$('new-chat').onclick = $('new-mobile').onclick = () => switchTo(() => createChat(state));

function confirmDeletion(chat) {
  const dialog = $('confirm');
  $('delete-name').textContent = titleOf(chat);
  dialog.returnValue = '';
  dialog.onclose = () => {
    if (dialog.returnValue !== 'delete') return;
    switchTo(() => {
      deleteChat(state, chat.id);
      drafts.delete(chat.id);
    });
  };
  dialog.showModal();
}

function renderList() {
  const threads = $('threads');
  const chats = state.chats.filter(chat => chat.messages.length);
  $('total').textContent = chats.length || '';
  threads.replaceChildren();
  if (!chats.length) {
    const empty = document.createElement('p');
    empty.textContent = '发出第一条消息后，可以在这里找回对话。';
    threads.append(empty);
  }
  for (const chat of chats) {
    const item = $('thread').content.firstElementChild.cloneNode(true);
    const button = item.querySelector('.select-chat');
    const remove = item.querySelector('.remove');
    const title = titleOf(chat);
    item.querySelector('strong').textContent = title;
    const last = chat.messages.at(-1);
    item.querySelector('small').textContent = last.status === 'streaming' ? '正在生成…' :
      previewText(last.content) || (last.status === 'stopped' ? '已停止' : '未完成');
    if (chat.id === state.current) {
      item.classList.add('current');
      button.setAttribute('aria-current', 'true');
    }
    button.setAttribute('aria-label', title);
    button.onclick = () => switchTo(() => selectChat(state, chat.id));
    remove.setAttribute('aria-label', '删除对话「' + title + '」');
    remove.onclick = () => confirmDeletion(chat);
    threads.append(item);
  }
  $('chat-title').textContent = titleOf(currentChat(state));
  updateControls();
}

// 只保存一份消息记录。点开旧请求时，用当时的问题和它之前的记录重新组装。
function showRequest(details, history, index, size) {
  details.querySelector('.count').textContent = size ? size + ' 条消息' : '';
  const list = details.querySelector('ol');
  details.ontoggle = () => {
    if (!details.open || list.childElementCount) return;
    const context = buildContext(history.slice(0, index + 1));
    for (const {role, content} of context) {
      const row = document.createElement('li');
      const label = document.createElement('code');
      const text = document.createElement('span');
      label.textContent = role;
      text.textContent = content;
      row.append(label, text);
      list.append(row);
    }
    details.scrollIntoView({block: 'nearest'});
  };
}

function displayReply(turn, reply) {
  turn.querySelector('.timing').textContent = reply.timing || '';
  turn.querySelector('.toggle-source').hidden = !reply.content;
  const notice = turn.querySelector('.error');
  notice.hidden = !['stopped', 'error'].includes(reply.status);
  if (!notice.hidden) {
    notice.textContent = reply.status === 'stopped' ? '已停止 · 下次提问会跳过这一轮' :
      (reply.detail || '回复中断，请重试。');
  }
}

function appendTurn(history, index) {
  const reply = history[index + 1];
  const turn = $('turn').content.firstElementChild.cloneNode(true);
  turn.querySelector('.question').textContent = history[index].content;
  const answer = turn.querySelector('.answer');
  const raw = turn.querySelector('.source');
  const toggle = turn.querySelector('.toggle-source');
  renderMarkdown(answer, reply.content);
  toggle.onclick = () => {
    answer.hidden = !answer.hidden;
    raw.hidden = !answer.hidden;
    raw.textContent = raw.hidden ? '' : reply.content;
    toggle.setAttribute('aria-pressed', String(answer.hidden));
    toggle.textContent = raw.hidden ? '查看原文' : '查看排版';
  };
  showRequest(turn.querySelector('.context'), history, index, reply.contextSize);
  displayReply(turn, reply);
  $('turns').append(turn);
  return turn;
}

function renderChat() {
  renderList();
  const history = currentChat(state).messages;
  $('welcome').hidden = history.length > 0;
  $('turns').replaceChildren();
  for (let i = 0; i < history.length; i += 2) appendTurn(history, i);
  messages.scrollTop = messages.scrollHeight;
  const latest = history.at(-1);
  if (latest?.status === 'complete' && latest.parts) {
    setStatus('已完成 · ' + latest.parts + ' 个片段', 'complete');
  } else {
    setStatus('');
  }
}

async function send() {
  const question = input.value.trim();
  if (!ready || sending || outdated || !question) return;
  const history = currentChat(state).messages;
  const user = {role: 'user', content: question, status: 'complete'};
  let context;
  try {
    context = buildContext([...history, user]);
  } catch (error) {
    setStatus(error.message, 'error');
    return;
  }
  const reply = {role: 'assistant', content: '', status: 'streaming', parts: 0, contextSize: context.length};
  history.push(user, reply);
  sending = true;
  input.value = '';
  drafts.delete(state.current);
  save();
  renderList();
  $('welcome').hidden = true;
  const turn = appendTurn(history, history.length - 2);
  const answer = turn.querySelector('.answer');
  const raw = turn.querySelector('.source');
  const timing = turn.querySelector('.timing');
  messages.scrollTop = messages.scrollHeight;
  setStatus('正在等待第一段…');
  const start = performance.now();
  const elapsed = () => ((performance.now() - start) / 1000).toFixed(2) + ' 秒';
  // 即时模式可能在同一帧收到很多事件，合并为一次排版。
  let frame;
  function draw() {
    frame = undefined;
    const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 50;
    renderMarkdown(answer, reply.content, reply.status === 'streaming');
    if (!raw.hidden) raw.textContent = reply.content;
    if (atBottom) messages.scrollTop = messages.scrollHeight;
  }
  function showText(chunk) {
    const first = !reply.content;
    reply.content += chunk;
    frame ??= requestAnimationFrame(draw);
    if (first) {
      displayReply(turn, reply);
      save();
    } else if (saveTimer === undefined) saveTimer = setTimeout(save, 350);
  }
  const writer = createTypewriter(showText, {instant: instant || document.hidden});
  activeWriter = writer;
  // 刷新可能先中断 fetch，再触发 pagehide。别把主动离开写成网络故障。
  let leaving = false;
  function beforeLeave() {
    leaving = true;
    writer.cancel();
    save();
  }
  window.addEventListener('beforeunload', beforeLeave);
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'content-type': 'application/json', accept: 'text/event-stream',
        'x-chat-mode': mode,
      },
      body: JSON.stringify({messages: context}),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || '请求失败，请稍后再试。');
    }
    if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
      await response.body?.cancel();
      throw new Error('预期收到 SSE，请确认启动的是第五课服务。');
    }
    await readReplyStream(response.body, text => {
      if (!reply.parts) {
        reply.timing = '首段 ' + elapsed();
        answer.classList.add('streaming');
      }
      reply.parts++;
      writer.push(text);
      setStatus('已收到 ' + reply.parts + ' 个片段', 'streaming');
    });
    reply.timing += ' · 收完 ' + elapsed();
    timing.textContent = reply.timing;
    setStatus('已收完 · 正在显示', 'streaming');
    await writer.finish();
    if (leaving) return;
    if (!reply.content.trim()) throw new Error('没有收到有效文字，请重试。');
    reply.status = 'complete';
  } catch (error) {
    if (leaving) {
      reply.status = 'stopped';
      setStatus('已停止');
      return;
    }
    // 断流时把已收到的文字留给读者，但这一轮不会进入下一次请求。
    writer.setInstant(true);
    reply.status = 'error';
    reply.detail = error instanceof TypeError ? '连接失败，请检查本机服务。' : error.message;
    setStatus('本轮未完成，后续不会带上这轮问答', 'error');
    if (!input.value) input.value = question;
  } finally {
    writer.cancel();
    activeWriter = undefined;
    cancelAnimationFrame(frame);
    window.removeEventListener('beforeunload', beforeLeave);
    sending = false;
    answer.classList.remove('streaming');
    draw();
    if (reply.status === 'complete') {
      reply.timing += ' · 显示完 ' + elapsed();
      setStatus('已完成 · ' + reply.parts + ' 个片段', 'complete');
    }
    displayReply(turn, reply);
    if (!leaving) save();
    renderList();
    if (reply.status === 'error') turn.scrollIntoView({block: 'end'});
  }
}

$('composer').onsubmit = event => {
  event.preventDefault();
  void send();
  input.focus({preventScroll: true});
};
input.onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat && !$('send').disabled) $('composer').requestSubmit($('send'));
};
for (const button of document.querySelectorAll('.examples button')) {
  button.onclick = () => {
    input.value = button.textContent;
    input.focus();
  };
}

updateControls();
try {
  state = await loadWorkspace();
  ready = true;
  renderChat();
} catch {
  $('mode').textContent = '未连接';
  setStatus('请检查本机服务后刷新页面', 'error');
}
