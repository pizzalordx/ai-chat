import test from 'node:test';
import assert from 'node:assert/strict';
import { markdownToHtml } from '../public/markdown.js';
import { buildContext } from '../public/chat.js';
import { restoreWorkspace, currentChat } from '../public/history.js';

test('headings, emphasis, lists and inline code can share an answer', () => {
  const html = markdownToHtml('## 剑法\n\n- **独孤九剑**\n- *华山派*\n\n1. `x < y`');
  for (const part of ['<h2>剑法</h2>', '<ul>', '<strong>独孤九剑</strong>', '<em>华山派</em>', '<ol>', '<code>x &lt; y</code>']) {
    assert.ok(html.includes(part), part);
  }
});

test('split markers render from the visible prefix, even before the fence closes', () => {
  let source = '';
  for (const text of ['*', '*独孤', '九剑*', '*\n\n`', '`', '`js\n', '  if (a < b) {']) source += text;
  const partial = markdownToHtml(source, true);
  assert.match(partial, /<strong>独孤九剑<\/strong>/);
  assert.match(partial, /<pre><code>  if \(a &lt; b\) \{/);
  const html = markdownToHtml(source + '\n    run();\n  }\n```\n\n继续练剑。');
  assert.ok(html.includes('    run();\n  }\n</code></pre>'));
  assert.ok(html.includes('<p>继续练剑。</p>'));
  assert.equal((html.match(/复制代码/g) || []).length, 1);
});

test('HTML, remote images and unsafe links stay inert, including in code and info strings', () => {
  const sample = [
    '<img src=x onerror=alert(1)> <script>bad()</script>',
    '[脚本](javascript:alert(1)) [数据](data:text/html,a) [本机](file:///abc)',
    '![追踪](https://example.com/pixel) [网站](https://example.com/)',
    '```"><img/src=x>',
    '</code></pre><svg onload=alert(2)>',
    '```',
  ].join('\n\n');
  const html = markdownToHtml(sample);
  assert.doesNotMatch(html, /<(img|script|svg|iframe)\b/i);
  assert.doesNotMatch(html, /href="(javascript|data|file):/i);
  assert.match(html, /href="https:\/\/example.com\//);
  assert.match(html, /&lt;svg/);
  assert.equal(markdownToHtml('单独的 `').includes('`'), true);
});

test('a partial marker does not create a second empty list or alter literal code', () => {
  assert.equal(markdownToHtml('### 剑法\n\n- *', true), '<h3>剑法</h3>\n');
  assert.match(markdownToHtml('```text\n- *', true), /<code>- \*<\/code>/);
  assert.equal(markdownToHtml('剑法\n``', true), '<p>剑法</p>\n');
  assert.match(markdownToHtml('剑法\n``'), /``/);
});

test('reloading and sending the next turn preserves raw Markdown', () => {
  const source = '**令狐冲**\n\n```text\n  独孤九剑\n```';
  const messages = [{role:'user',content:'剑法'}, {role:'assistant',content:source}];
  const state = restoreWorkspace(JSON.stringify({current:'a',chats:[{id:'a',messages}]}));
  const restored = currentChat(state).messages;
  assert.equal(markdownToHtml(restored[1].content), markdownToHtml(source));
  const context = buildContext([...restored, {role:'user',content:'谁教的？'}]);
  assert.deepEqual(context[1], messages[1]);
});
