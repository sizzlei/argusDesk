// Quick search: Cmd/Ctrl+K (or "/") opens it, typing narrows the list, Enter
// goes to the box. It looks through every open box, whatever the filter shows,
// and, after a short pause in the typing, asks Jira too: finished and older
// tickets of the same projects come below, under their own heading.

import { TAGS } from './scene';
import { search } from './search';
import type { Box, Snapshot } from './types';
import { fill, h } from './ui';

let open = false;
let query = '';
let at = 0; // the highlighted result
let source: () => Snapshot | null = () => null;
let go: (box: Box) => void = () => {};
let back: HTMLElement | null = null; // what had the focus before
let ask: ((query: string) => Promise<Box[]>) | null = null; // Jira, when the app can ask it
// what Jira answered, and for which text
let past: Box[] = [];
let pastFor = '';
let pastState: 'idle' | 'loading' | 'done' | 'error' = 'idle';
let pastError = '';
let asked = 0; // the newest question: older answers are dropped
let wait: ReturnType<typeof setTimeout> | undefined;

/** Enough to ask Jira: two letters, or a number or a key. */
const worthAsking = (q: string) => q.length >= 2 || /^\d+$/.test(q);

/** What the list holds, in order: the open boxes, then Jira's that are not among them. */
function items(snap: Snapshot | null): { box: Box; past: boolean }[] {
  const open = snap ? search(snap.boxes, query) : [];
  const keys = new Set(open.map((b) => b.key));
  const fromJira = pastFor === query.trim() ? past.filter((b) => !keys.has(b.key)) : [];
  return [...open.map((box) => ({ box, past: false })), ...fromJira.map((box) => ({ box, past: true }))];
}

function askJira() {
  clearTimeout(wait);
  const q = query.trim();
  if (!ask || !worthAsking(q)) {
    pastState = 'idle';
    past = [];
    pastFor = '';
    return;
  }
  if (q === pastFor && pastState === 'done') return;
  pastState = 'loading';
  const n = ++asked;
  wait = setTimeout(() => {
    ask!(q).then(
      (found) => {
        if (n !== asked) return;
        past = found ?? [];
        pastFor = q;
        pastState = 'done';
        render();
      },
      (e) => {
        if (n !== asked) return;
        past = [];
        pastFor = q;
        pastState = 'error';
        pastError = e instanceof Error ? e.message : String(e);
        render();
      },
    );
  }, 350);
}

const day = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;

function close() {
  open = false;
  render();
  back?.focus();
}

function pick(box: Box | undefined) {
  if (!box) return;
  open = false;
  render();
  go(box);
}

function render() {
  const el = document.getElementById('finder')!;
  el.hidden = !open;
  if (!open) return;
  const snap = source();
  const list_ = items(snap);
  at = Math.max(0, Math.min(at, list_.length - 1));
  const floor = (b: Box) => {
    const i = snap?.spaces.findIndex((s) => s.id === b.space) ?? -1;
    const zone = snap?.spaces[i]?.zones.find((z) => z.id === b.zone)?.name ?? b.status;
    return i < 0 ? zone : `${i + 1}F · ${zone}`;
  };
  const row = ({ box: b, past: old }: { box: Box; past: boolean }, i: number) =>
    h(
      'li',
      { role: 'option', id: `finder-${i}`, 'aria-selected': String(i === at), class: [i === at ? 'on' : '', old ? 'past' : ''].filter(Boolean).join(' '), onclick: () => pick(b), onmousemove: () => i !== at && ((at = i), render()) },
      h('i', { class: 'tag', style: `background:${css(TAGS[b.tag] ?? TAGS.gray)}` }),
      h('b', {}, b.key),
      h('span', { class: 'what' }, b.summary),
      h('span', { class: 'quiet' }, old ? `${floor(b)} · ${b.status} · ${day(b.updated)} 갱신 · ${b.assignee || '미배정'}` : `${floor(b)} · ${b.assignee || '미배정'}${b.stale ? ' · 묵음' : ''}`),
    );
  const q = query.trim();
  const openCount = list_.filter((x) => !x.past).length;
  const jira = ask && worthAsking(q);
  const list = document.getElementById('finder-list')!;
  fill(
    list,
    ...list_.slice(0, openCount).map(row),
    !openCount ? h('li', { class: 'none quiet' }, q ? '열려 있는 상자 중에는 없습니다.' : ask ? '키, 제목, 요청자, 담당자, 유형으로 찾습니다. 두 글자부터 Jira의 지난 티켓도 찾습니다.' : '키, 제목, 요청자, 담당자, 유형으로 찾습니다.') : null,
    jira ? h('li', { class: 'section quiet', role: 'presentation' }, 'Jira · 지난 티켓 포함') : null,
    ...(jira ? list_.slice(openCount).map((x, n) => row(x, openCount + n)) : []),
    jira && pastState === 'loading' ? h('li', { class: 'none quiet', role: 'presentation' }, 'Jira에서 찾는 중…') : null,
    jira && pastState === 'done' && list_.length === openCount ? h('li', { class: 'none quiet', role: 'presentation' }, past.length ? '위에 보이는 상자 말고는 없습니다.' : 'Jira에도 없습니다.') : null,
    jira && pastState === 'done' && past.length >= 30 ? h('li', { class: 'none quiet', role: 'presentation' }, '최근 갱신 순으로 30건까지 보입니다. 더 좁혀 찾아 보세요.') : null,
    jira && pastState === 'error'
      ? h(
          'li',
          { class: 'none quiet', role: 'presentation' },
          `Jira에서 찾지 못했습니다: ${pastError} `,
          h('button', { class: 'link', onclick: () => ((pastFor = ''), askJira(), render()) }, '다시 시도'),
        )
      : null,
  );
  const input = document.getElementById('finder-input') as HTMLInputElement;
  input.setAttribute('aria-activedescendant', list_.length ? `finder-${at}` : '');
  list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
}

export function openFinder() {
  if (!source()) return;
  back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  open = true;
  query = '';
  at = 0;
  askJira();
  const input = document.getElementById('finder-input') as HTMLInputElement;
  input.value = '';
  render();
  input.focus();
}

/**
 * Sets the search up once: where the boxes come from, what choosing one does,
 * and how to ask Jira for the rest (left out, only the open boxes are searched).
 */
export function initFinder(snapshot: () => Snapshot | null, visit: (box: Box) => void, find?: (query: string) => Promise<Box[]>) {
  source = snapshot;
  go = visit;
  ask = find ?? null;
  const el = document.getElementById('finder')!;
  const input = document.getElementById('finder-input') as HTMLInputElement;
  input.addEventListener('input', () => {
    query = input.value;
    at = 0;
    askJira();
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return; // Korean input in progress: the keys belong to it
    const n = document.querySelectorAll('#finder-list li[role=option]').length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (n) at = (at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(items(source())[at]?.box);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  el.addEventListener('mousedown', (e) => {
    if (e.target === el) close(); // a click beside the box closes it
  });
  window.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    if (e.key === '/' && !typing && !open && !e.defaultPrevented) {
      e.preventDefault();
      openFinder();
    }
  });
}

export const finderOpen = () => open;

/** Opens the search, or closes it when it is open. */
export function toggleFinder() {
  if (open) close();
  else openFinder();
}
