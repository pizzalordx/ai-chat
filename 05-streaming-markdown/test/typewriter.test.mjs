import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { createTypewriter } from '../public/typewriter.js';

test('a burst of one-character events starts immediately but does not finish immediately', async () => {
  const chunks = [];
  const writer = createTypewriter(chunk => chunks.push(chunk));
  for (const char of '我叫任我行') writer.push(char);
  let finished = false;
  const done = writer.finish().then(() => { finished = true; });
  await Promise.resolve();
  assert.equal(finished, false);
  assert.deepEqual(chunks, ['我']);
  await done;
  writer.push('迟到的消息');
  await writer.finish();
  assert.deepEqual(chunks, [...'我叫任我行']);
});

test('a complete grapheme stays together and split UTF-16 pairs join before display', async () => {
  const chunks = [];
  const writer = createTypewriter(chunk => chunks.push(chunk));
  writer.push('\uD83D');
  assert.deepEqual(chunks, []);
  writer.push('\uDE00👩🏽‍💻剑\r\n');
  await writer.finish();
  assert.deepEqual(chunks, ['😀', '👩🏽‍💻', '剑', '\r\n']);
});

test('instant mode flushes pending text, can be disabled, and can finish a draining reply', async () => {
  const chunks = [];
  const writer = createTypewriter(chunk => chunks.push(chunk), { instant: true });
  writer.push('## 剑法\n');
  writer.setInstant(false);
  writer.push('独孤九剑');
  assert.deepEqual(chunks, ['## 剑法\n', '独']);
  writer.setInstant(true);
  assert.equal(chunks.at(-1), '孤九剑');
  writer.push('\n  第一式');
  writer.setInstant(false);
  writer.push('令狐冲');
  assert.equal(chunks.at(-1), '令');
  const finished = writer.finish();
  writer.setInstant(true);
  await finished;
  assert.equal(chunks.join(''), '## 剑法\n独孤九剑\n  第一式令狐冲');
});

test('cancel drops the backlog even if the network already finished', async () => {
  const chunks = [];
  const writer = createTypewriter(chunk => chunks.push(chunk));
  writer.push('任我行');
  const finished = writer.finish();
  writer.cancel();
  await finished;
  writer.push('不再显示');
  writer.setInstant(true);
  await pause(40);
  assert.deepEqual(chunks, ['任']);
});

test('a render error in a timer rejects finish instead of leaving it pending', async () => {
  const writer = createTypewriter(text => {
    if (text === '我') throw new Error('渲染失败');
  });
  writer.push('任我行');
  await assert.rejects(writer.finish(), /渲染失败/);
});

test('empty, fully displayed and cancelled replies do not wait for more events', async () => {
  const chunks = [];
  for (const mode of ['empty', 'empty queue', 'cancel']) {
    const writer = createTypewriter(text => chunks.push(text));
    writer.push('');
    if (mode === 'empty queue') writer.push('剑');
    if (mode === 'cancel') writer.cancel();
    await writer.finish();
    writer.push('忽略');
  }
  assert.deepEqual(chunks, ['剑']);
});

test('large Markdown bursts catch up in bounded batches without changing the source', async () => {
  const source = '  **令狐冲**\n\n```js\n  const s = "🗡️";\n```\n'.repeat(300);
  const chunks = [];
  const writer = createTypewriter(text => chunks.push(text));
  writer.push(source);
  await writer.finish();
  assert.ok(chunks.length > 1 && chunks.length <= 41);
  assert.equal(chunks.join(''), source);
});
