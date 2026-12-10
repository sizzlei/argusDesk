// The formatting bar over a text box that goes to Jira as rich text
// (comments, the waybill, a ticket's description). It writes the marks the
// app turns into Jira's format (internal/jira/inline.go):
//
//   **굵게**  *기울임*  ~~취소선~~  `코드`  [글](https://주소)  - 목록  1. 목록  ---
//
// so what is typed by hand and what the buttons write are the same thing.

import { h } from './ui';

type Wrap = { kind: 'wrap'; open: string; close: string; empty: string };
type Lines = { kind: 'lines'; mark: 'bullet' | 'number' };
type Tool = { id: string; label: string; title: string; key?: string; act: Wrap | Lines | { kind: 'link' } | { kind: 'rule' } | { kind: 'fence' } };

const TOOLS: Tool[] = [
  { id: 'bold', label: 'B', title: '굵게', key: 'b', act: { kind: 'wrap', open: '**', close: '**', empty: '굵게' } },
  { id: 'italic', label: 'I', title: '기울임', key: 'i', act: { kind: 'wrap', open: '*', close: '*', empty: '기울임' } },
  { id: 'strike', label: 'S', title: '취소선', act: { kind: 'wrap', open: '~~', close: '~~', empty: '취소선' } },
  { id: 'code', label: '`', title: '코드 (한 줄 안)', act: { kind: 'wrap', open: '`', close: '`', empty: 'code' } },
  { id: 'link', label: '링크', title: '링크: 선택한 글에 주소를 겁니다', act: { kind: 'link' } },
  { id: 'bullet', label: '•', title: '글머리 목록', act: { kind: 'lines', mark: 'bullet' } },
  { id: 'number', label: '1.', title: '번호 목록', act: { kind: 'lines', mark: 'number' } },
  { id: 'rule', label: '―', title: '구분선', act: { kind: 'rule' } },
];
const FENCE: Tool = { id: 'fence', label: '</>', title: '코드 블록', act: { kind: 'fence' } };

const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

/** Puts `text` in place of [from, to), selects [selFrom, selTo) after it, and tells listeners. */
function put(area: HTMLTextAreaElement, from: number, to: number, text: string, selFrom: number, selTo: number) {
  area.focus();
  area.setSelectionRange(from, to);
  // execCommand keeps the box's own undo (⌘Z) working; setRangeText where it is not there
  if (!document.execCommand?.('insertText', false, text)) area.setRangeText(text, from, to, 'end');
  area.setSelectionRange(selFrom, selTo);
  area.dispatchEvent(new Event('input', { bubbles: true }));
}

function wrap(area: HTMLTextAreaElement, w: Wrap) {
  const { selectionStart: a, selectionEnd: b, value: v } = area;
  const before = v.slice(a - w.open.length, a);
  const after = v.slice(b, b + w.close.length);
  // already marked: the marks come off
  if (before === w.open && after === w.close && !(w.open === '*' && (v[a - 2] === '*' || v[b + 1] === '*'))) {
    put(area, a - w.open.length, b + w.close.length, v.slice(a, b), a - w.open.length, b - w.open.length);
    return;
  }
  const picked = v.slice(a, b);
  // a selection's spaces stay outside the marks: "**굵게 **" would not be bold
  const lead = picked.match(/^\s*/)![0];
  const trail = picked.slice(lead.length).match(/\s*$/)![0];
  const core = picked.slice(lead.length, picked.length - trail.length) || w.empty;
  const text = lead + w.open + core + w.close + trail;
  const start = a + lead.length + w.open.length;
  put(area, a, b, text, start, start + core.length);
}

function link(area: HTMLTextAreaElement) {
  const { selectionStart: a, selectionEnd: b, value: v } = area;
  const picked = v.slice(a, b).trim();
  if (/^https?:\/\/\S+$/.test(picked)) {
    // an address was selected: it becomes the link, the words are to be typed
    put(area, a, b, `[글](${picked})`, a + 1, a + 2);
    return;
  }
  const words = picked || '글';
  const text = `[${words}](https://)`;
  const at = a + words.length + 3; // after "](", on "https://"
  put(area, a, b, text, at, at + 8);
}

/** The whole lines the selection touches: [start, end). */
function lineSpan(v: string, a: number, b: number): [number, number] {
  const start = v.lastIndexOf('\n', a - 1) + 1;
  let end = v.indexOf('\n', b > a && v[b - 1] === '\n' ? b - 1 : b);
  if (end < 0) end = v.length;
  return [start, end];
}

function lines(area: HTMLTextAreaElement, l: Lines) {
  const { selectionStart: a, selectionEnd: b, value: v } = area;
  const [start, end] = lineSpan(v, a, b);
  const rows = v.slice(start, end).split('\n');
  const marked = (r: string) => (l.mark === 'bullet' ? /^\s*[-*•]\s+/ : /^\s*\d{1,3}[.)]\s+/).test(r);
  const strip = (r: string) => r.replace(/^(\s*)(?:[-*•]|\d{1,3}[.)])\s+/, '$1');
  const off = rows.filter((r) => r.trim()).every(marked); // all marked already: take the marks off
  let n = 0;
  const out = rows.map((r) => {
    if (!r.trim()) return r;
    const indent = r.match(/^\s*/)![0];
    const bare = strip(r).slice(indent.length);
    if (off) return indent + bare;
    n += 1;
    return indent + (l.mark === 'bullet' ? '- ' : `${n}. `) + bare;
  });
  const text = out.join('\n');
  put(area, start, end, text, start + (rows.length === 1 && !v.slice(start, end).trim() ? text.length : 0), start + text.length);
}

/** Puts a block on lines of its own at the cursor: before it and after it a line break if needed. */
function block(area: HTMLTextAreaElement, body: string, cursor: number) {
  const { selectionStart: a, selectionEnd: b, value: v } = area;
  const pre = a > 0 && v[a - 1] !== '\n' ? '\n' : '';
  const post = b < v.length && v[b] !== '\n' ? '\n' : '';
  const text = pre + body + post;
  put(area, a, b, text, a + pre.length + cursor, a + pre.length + cursor);
}

function run(area: HTMLTextAreaElement, t: Tool) {
  if (area.disabled || area.readOnly) return;
  switch (t.act.kind) {
    case 'wrap':
      return wrap(area, t.act);
    case 'link':
      return link(area);
    case 'lines':
      return lines(area, t.act);
    case 'rule':
      return block(area, '---\n', 4);
    case 'fence': {
      const picked = area.value.slice(area.selectionStart, area.selectionEnd);
      return block(area, '```sql\n' + (picked || '') + '\n```', 7 + picked.length);
    }
  }
}

/**
 * The bar for `area`. `fence` adds a code block button (where the box has
 * no code blocks of its own, as the comment box does). ⌘B / ⌘I work in the box.
 */
export function formatBar(area: HTMLTextAreaElement, opts: { fence?: boolean } = {}) {
  const tools = opts.fence ? [...TOOLS, FENCE] : TOOLS;
  const bar = h(
    'div',
    { class: 'fmt-bar', role: 'toolbar', 'aria-label': '서식' },
    ...tools.map((t) => {
      const btn = h('button', { type: 'button', class: `fmt fmt-${t.id}`, title: t.key ? `${t.title} (${mod}${t.key.toUpperCase()})` : t.title, 'aria-label': t.title, tabindex: '-1' }, t.label);
      btn.addEventListener('mousedown', (e) => e.preventDefault()); // the box keeps its selection
      btn.addEventListener('click', () => run(area, t));
      return btn;
    }),
  );
  area.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.isComposing) return;
    const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
    if (!t) return;
    e.preventDefault();
    e.stopPropagation();
    run(area, t);
  });
  const sync = () => bar.classList.toggle('off', area.disabled);
  sync();
  new MutationObserver(sync).observe(area, { attributes: true, attributeFilter: ['disabled'] });
  return bar;
}

/** The box with its bar above it, as one piece. */
export function withBar(area: HTMLTextAreaElement, opts: { fence?: boolean } = {}) {
  return h('div', { class: 'fmt-box' }, formatBar(area, opts), area);
}
