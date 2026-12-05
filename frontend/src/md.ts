// A small Markdown view for Claude's answers in the roof chats. It builds
// DOM nodes (never innerHTML), so nothing in an answer can run as markup.
// Covers what answers use: headings, lists (nested by indent), quotes, code
// blocks, tables, rules, and inline code, bold, italic, strike and links.

import { h } from './ui';

type Open = (url: string) => void;

const SAFE = /^https?:\/\//i;

/** Inline text: `code`, **bold**, *italic* / _italic_, ~~strike~~, [text](url), <url>, bare urls. */
export function inline(text: string, open: Open): (Node | string)[] {
  const out: (Node | string)[] = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|\[([^\]]+)\]\(([^)\s]+)\)|<(https?:\/\/[^>\s|]+)(?:\|([^>]+))?>|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\w)|(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?![\w])/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > at) out.push(text.slice(at, m.index));
    at = m.index! + m[0].length;
    if (m[1] != null) out.push(h('code', {}, m[1]));
    else if (m[2] != null || m[3] != null) out.push(h('strong', {}, ...inline(m[2] ?? m[3], open)));
    else if (m[4] != null) out.push(h('del', {}, ...inline(m[4], open)));
    else if (m[5] != null) out.push(link(m[6], inline(m[5], open), open));
    else if (m[7] != null) out.push(link(m[7], [m[8] ?? m[7]], open));
    else if (m[9] != null) out.push(link(m[9], [m[9]], open));
    else out.push(h('em', {}, ...inline(m[10] ?? m[11], open)));
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function link(url: string, body: (Node | string)[], open: Open): Node | string {
  if (!SAFE.test(url)) return h('span', {}, ...body);
  const a = h('a', { href: url, title: url }, ...body);
  a.addEventListener('click', (e) => {
    e.preventDefault();
    open(url);
  });
  return a;
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const ROW = /^\s*\|.*\|\s*$/;
const DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** Renders Markdown into a div.md. */
export function markdown(src: string, open: Open): HTMLElement {
  const root = h('div', { class: 'md' });
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (!para.length) return;
    const p = h('p', {});
    para.forEach((l, k) => {
      if (k) p.append(h('br', {}));
      p.append(...inline(l, open));
    });
    root.append(p);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)\s*$/);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      i++;
      root.append(h('pre', {}, h('code', fence[2] ? { 'data-lang': fence[2] } : {}, body.join('\n'))));
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const head = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (head) {
      flush();
      const level = Math.min(6, head[1].length + 2); // h3..h6: smaller than the window's own title
      root.append(h(`h${level}` as 'h3', {}, ...inline(head[2], open)));
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      root.append(h('hr', {}));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
      root.append(h('blockquote', {}, markdown(body.join('\n'), open)));
      continue;
    }
    if (ROW.test(line) && i + 1 < lines.length && DIVIDER.test(lines[i + 1])) {
      flush();
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const table = h('table', {}, h('thead', {}, h('tr', {}, ...cells(line).map((c) => h('th', {}, ...inline(c, open))))));
      const body = h('tbody', {});
      for (i += 2; i < lines.length && ROW.test(lines[i]); i++) body.append(h('tr', {}, ...cells(lines[i]).map((c) => h('td', {}, ...inline(c, open)))));
      table.append(body);
      root.append(h('div', { class: 'md-table' }, table));
      continue;
    }
    if (LIST.test(line)) {
      flush();
      const items: { indent: number; ordered: boolean; text: string }[] = [];
      for (; i < lines.length; i++) {
        const m = lines[i].match(LIST);
        if (m) items.push({ indent: m[1].replace(/\t/g, '  ').length, ordered: /\d/.test(m[2]), text: m[3] });
        else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) items[items.length - 1].text += '\n' + lines[i].trim();
        else break;
      }
      root.append(list(items, 0, open).el);
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return root;
}

function list(items: { indent: number; ordered: boolean; text: string }[], from: number, open: Open): { el: HTMLElement; next: number } {
  const base = items[from].indent;
  const el = h(items[from].ordered ? 'ol' : 'ul', {});
  let i = from;
  while (i < items.length && items[i].indent >= base) {
    if (items[i].indent > base) {
      const sub = list(items, i, open);
      (el.lastElementChild ?? el).append(sub.el);
      i = sub.next;
      continue;
    }
    const li = h('li', {});
    items[i].text.split('\n').forEach((l, k) => {
      if (k) li.append(h('br', {}));
      li.append(...inline(l, open));
    });
    el.append(li);
    i++;
  }
  return { el, next: i };
}
