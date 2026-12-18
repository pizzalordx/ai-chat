import './vendor/markdown-it.min.js';

// 只解析助手的 Markdown。页面不执行原始 HTML，也不加载回复里的远程图片。
const md = globalThis.markdownit({ html: false, breaks: true, linkify: false });
md.disable('table');
md.validateLink = href => /^https?:\/\//i.test(href);
md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content);
md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  tokens[i].attrSet('target', '_blank');
  tokens[i].attrSet('rel', 'noopener noreferrer');
  return renderer.renderToken(tokens, i, options);
};

function codeBlock(tokens, i) {
  const token = tokens[i];
  const name = token.info.trim().split(/\s+/)[0];
  const language = /^[\w.+#-]{1,30}$/.test(name) ? name : 'text';
  return '<figure class="snippet"><figcaption><span>' + language + '</span>' +
    '<button type="button" class="copy-code">复制代码</button></figcaption>' +
    '<pre><code>' + md.utils.escapeHtml(token.content) + '</code></pre></figure>\n';
}
md.renderer.rules.fence = md.renderer.rules.code_block = codeBlock;

export function markdownToHtml(source, streaming = false) {
  if (streaming) {
    // 不把 "- *" 误画成两层空列表。围栏也可能只到了前两个反引号。
    const start = source.lastIndexOf('\n') + 1;
    const line = source.slice(start);
    if (/^ {0,3}`{1,2}$/.test(line) ||
        (/^ {0,3}[-+*](?: \*{0,2})?$/.test(line) && md.parse(source, {}).at(-1)?.type === 'bullet_list_close')) {
      return md.render(source.slice(0, start));
    }
  }
  return md.render(source);
}

export function previewText(source) {
  const tokens = md.parse(source.slice(0, 256), {});
  return tokens.flatMap(token => token.children ?? [token])
    .map(token => token.content).join(' ').replace(/\s+/g, ' ').trim().slice(0, 72);
}

export function renderMarkdown(target, source, streaming = false) {
  const template = document.createElement('template');
  template.innerHTML = markdownToHtml(source, streaming);
  const blocks = Array.from(template.content.children);
  // 只更新变化的块。已显示的代码区保留横向滚动位置和复制按钮焦点。
  blocks.forEach((block, i) => {
    const old = target.children[i];
    if (!old) target.append(block);
    else if (old.matches('.snippet') && block.matches('.snippet')) {
      const code = old.querySelector('code');
      const next = block.querySelector('code').textContent;
      if (code.textContent !== next) code.textContent = next;
      old.querySelector('span').textContent = block.querySelector('span').textContent;
    } else if (!old.isEqualNode(block)) old.replaceWith(block);
  });
  while (target.children.length > blocks.length) target.lastElementChild.remove();
}

export async function copyCode(button) {
  const code = button.closest('.snippet').querySelector('code');
  try {
    await navigator.clipboard.writeText(code.textContent);
    button.textContent = '已复制';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = '已选中，请手动复制';
  }
  setTimeout(() => { button.textContent = '复制代码'; }, 2000);
}
