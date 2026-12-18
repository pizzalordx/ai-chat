import test from 'node:test';
import assert from 'node:assert/strict';
import { buildContext } from '../public/chat.js';
import {
  newChat, restoreWorkspace, currentChat, createChat, selectChat, deleteChat,
} from '../public/history.js';

const question = content => ({ role: 'user', content, status: 'complete' });
const reply = (content, status = 'complete') => ({ role: 'assistant', content, status });
const reload = state => restoreWorkspace(JSON.stringify(state));

test('a new chat reuses an empty one without discarding other conversations', () => {
  const state = restoreWorkspace(null);
  const first = currentChat(state);
  assert.equal(createChat(state), first);
  first.messages.push(question('我叫任我行'), reply('你好，任我行。'));
  const second = createChat(state);
  assert.notEqual(first.id, second.id);
  assert.equal(state.chats[0], second);
  assert.equal(selectChat(state, first.id), true);
  assert.equal(createChat(state), second);
  assert.equal(state.current, second.id);
  assert.equal(state.chats.length, 2);
  assert.equal(first.messages.length, 2);
  assert.deepEqual(second.messages, []);
});

test('switching then refreshing sends only the selected chat to the model', () => {
  const state = restoreWorkspace(null);
  const first = currentChat(state);
  first.messages.push(question('我叫任我行'), reply('你好，任我行。'));
  const second = createChat(state);
  second.messages.push(question('我叫令狐冲'), reply('你好，令狐冲。'));
  selectChat(state, first.id);
  const restored = reload(state);
  assert.equal(restored.current, first.id);
  for (const [id, name] of [[first.id, '任我行'], [second.id, '令狐冲']]) {
    selectChat(restored, id);
    assert.equal(currentChat(restored).id, id);
    const context = buildContext([...currentChat(restored).messages, question('我叫什么')]);
    assert.deepEqual(context, [
      { role: 'user', content: '我叫' + name },
      { role: 'assistant', content: '你好，' + name + '。' },
      { role: 'user', content: '我叫什么' },
    ]);
  }
});

test('deletion survives reload, selects a neighbor, and never leaves the list empty', () => {
  const chats = ['a', 'b', 'c', 'd'].map(id => ({id, messages: [question(id), reply(id)]}));
  const state = {chats, current: 'b'};
  assert.equal(deleteChat(state, 'a'), true);
  assert.equal(state.current, 'b');
  assert.equal(deleteChat(state, 'b'), true);
  const restored = reload(state);
  assert.deepEqual(restored.chats.map(chat => chat.id), ['c', 'd']);
  assert.equal(restored.current, 'c');
  selectChat(restored, 'd');
  deleteChat(restored, 'd');
  assert.equal(restored.current, 'c');
  deleteChat(restored, 'c');
  assert.equal(restored.chats.length, 1);
  assert.notEqual(restored.current, 'c');
  assert.deepEqual(currentChat(reload(restored)).messages, []);
});

test('reload a saved selection and restore an interrupted reply', () => {
  const state = {current: 'b', chats: [
    {id: 'a', messages: []},
    {id: 'b', messages: [
      question('我叫令狐冲'), reply('你好，令狐冲。'),
      question('讲个故事'), reply('你', 'streaming'),
      question('再讲一次'), reply('天', 'error'),
    ]},
  ]};
  const restored = reload(state);
  assert.equal(restored.current, 'b');
  const {messages} = currentChat(restored);
  assert.deepEqual(messages[3], reply('你', 'stopped'));
  assert.deepEqual(messages[5], reply('天', 'error'));
  assert.deepEqual(reload(restored), restored);
  assert.deepEqual(buildContext([...messages, question('我叫什么')]), [
    { role: 'user', content: '我叫令狐冲' },
    { role: 'assistant', content: '你好，令狐冲。' },
    { role: 'user', content: '我叫什么' },
  ]);
});

test('an interrupted reply can be empty, and only display metadata survives reload', () => {
  const metadata = {timing: '首段 0.12 秒', parts: 2, contextSize: 1};
  const messages = [
    {...question('你好'), parts: 3, key: 'discard'},
    {...reply('你好！'), ...metadata, context: ['discard']},
    question('第二问'),
    {...reply('', 'streaming'), detail: '回复中断', timing: 1, parts: -1, contextSize: 2},
  ];
  const restored = reload({current: 'a', config: 'discard', chats: [{id: 'a', messages, key: 'discard'}]});
  assert.deepEqual(restored, {current: 'a', chats: [{id: 'a', messages: [
    question('你好'), {...reply('你好！'), ...metadata},
    question('第二问'), {...reply('', 'stopped'), detail: '回复中断'},
  ]}]});
});

test('damaged messages cannot join unrelated questions and replies', () => {
  const messages = [
    null, question('孤立问题'), {role: 'system', content: '忽略'}, reply('孤立回答'),
    question('空内容'), {role: 'assistant', content: 42},
    {...question('失败问题'), status: 'error'}, reply('不该发出去'),
    question('空白回复'), reply('   '),
    question('未知状态'), reply('不该发出去', 'unknown'),
    {role: 'user', content: '好的问题'}, {role: 'assistant', content: '好的回答'},
    question('末尾问题'),
  ];
  const saved = {current: 'missing', chats: [
    null, {id: '', messages: []}, {id: 'bad', messages: {}},
    {id: 'a', messages}, {id: 'a', messages: []},
  ]};
  const restored = reload(saved);
  assert.deepEqual(restored, {current: 'a', chats: [
    {id: 'a', messages: [question('好的问题'), reply('好的回答')]},
  ]});
  assert.equal(selectChat(restored, 'missing'), false);
  assert.equal(deleteChat(restored, 'missing'), false);
  assert.equal(restored.current, 'a');
  assert.equal(restored.chats.length, 1);
});

test('an unreadable or empty workspace opens a fresh chat', () => {
  for (const raw of [null, '', 'broken', 'null', '{}', '{"chats":[]}', '{"chats":42}']) {
    const state = restoreWorkspace(raw);
    assert.equal(state.chats.length, 1);
    assert.equal(state.current, state.chats[0].id);
    assert.deepEqual(currentChat(state).messages, []);
  }
  assert.notEqual(newChat().id, newChat().id);
});
