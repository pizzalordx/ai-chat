export function newChat() {
  return { id: crypto.randomUUID(), messages: [] };
}

export function currentChat(state) {
  return state.chats.find(chat => chat.id === state.current);
}

export function createChat(state) {
  // 连点“新对话”时复用空会话，避免列表里多出一串空白项。
  let chat = state.chats.find(item => item.messages.length === 0);
  if (!chat) {
    chat = newChat();
    state.chats.unshift(chat);
  }
  state.current = chat.id;
  return chat;
}

export function selectChat(state, id) {
  if (!state.chats.some(chat => chat.id === id)) return false;
  state.current = id;
  return true;
}

export function deleteChat(state, id) {
  const index = state.chats.findIndex(chat => chat.id === id);
  if (index < 0) return false;
  state.chats.splice(index, 1);
  if (!state.chats.length) state.chats.push(newChat());
  if (state.current === id) {
    // 优先选中原位置的下一项，删除末项时退到上一项。
    state.current = (state.chats[index] ?? state.chats[index - 1]).id;
  }
  return true;
}

function restoredMessage(message) {
  const { role, content, status = 'complete', timing, parts, detail, contextSize } = message;
  if (role === 'user') return { role, content, status: 'complete' };

  // 刷新后只剩已保存的文字，原来的流式连接已经结束。
  const reply = {
    role, content,
    status: status === 'streaming' ? 'stopped' : status,
  };
  if (typeof timing === 'string') reply.timing = timing;
  if (Number.isSafeInteger(parts) && parts > 0) reply.parts = parts;
  if (typeof detail === 'string') reply.detail = detail;
  // 每次请求包含若干轮问答和最后一个问题，条数一定为奇数。
  if (Number.isSafeInteger(contextSize) && contextSize > 0 && contextSize % 2 === 1) {
    reply.contextSize = contextSize;
  }
  return reply;
}

function restoreMessages(saved) {
  const messages = [];
  // 只接受原来就相邻的一问一答。逐条过滤可能把两轮残缺记录拼成一轮。
  for (let i = 0; i + 1 < saved.length; i++) {
    const question = saved[i];
    const reply = saved[i + 1];
    if (question?.role !== 'user' || typeof question.content !== 'string' ||
        !question.content.trim() || question.content.length > 8000) continue;
    if (question.status !== undefined && question.status !== 'complete') continue;
    if (reply?.role !== 'assistant' || typeof reply.content !== 'string') continue;
    const {status = 'complete'} = reply;
    if (!['complete', 'streaming', 'stopped', 'error'].includes(status)) continue;
    if (status === 'complete' && !reply.content.trim()) continue;
    messages.push(restoredMessage(question), restoredMessage(reply));
    i++;
  }
  return messages;
}

export function restoreWorkspace(raw) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    // 存档损坏时，按首次打开页面处理。
    data = null;
  }
  const seen = new Set();
  const chats = [];
  const saved = Array.isArray(data?.chats) ? data.chats : [];
  for (const chat of saved) {
    if (typeof chat?.id !== 'string' || !chat.id.trim() || seen.has(chat.id)) continue;
    if (!Array.isArray(chat.messages)) continue;
    seen.add(chat.id);
    chats.push({ id: chat.id, messages: restoreMessages(chat.messages) });
  }
  if (!chats.length) chats.push(newChat());
  return { chats, current: seen.has(data?.current) ? data.current : chats[0].id };
}
