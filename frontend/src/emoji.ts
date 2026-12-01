// A small emoji board for comments: the ones a desk uses, the ones I used
// last on top. The operating system's own picker (⌃⌘Space on a Mac, Win+.
// on Windows) works in the comment box as well, for everything else.

import { h } from './ui';

const RECENT = 'argusdesk.emoji';
const MAX_RECENT = 6; // one row

/** The board, in groups: answering, the work, how it went. */
export const GROUPS: [string, string[]][] = [
  ['답변', ['👍', '🙏', '🙇', '👌', '🙌', '👀', '😊', '😅', '🤔', '💪', '❤️', '🎉']],
  ['진행', ['✅', '☑️', '✔️', '❌', '⏳', '⏰', '🚀', '🔥', '⚠️', '❗', '❓', '⛔']],
  ['작업', ['📌', '📎', '📝', '🔍', '🛠️', '🐛', '📊', '🗄️', '💾', '🔒', '💡', '➡️']],
];

/** What I picked last, newest first. */
export function recent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

function remember(e: string) {
  try {
    localStorage.setItem(RECENT, JSON.stringify([e, ...recent().filter((x) => x !== e)].slice(0, MAX_RECENT)));
  } catch {
    // kept for this run only
  }
}

/** Puts text where the cursor is in a text area (in place of what is selected). */
export function insertAt(area: HTMLTextAreaElement, text: string) {
  const [a, b] = [area.selectionStart ?? area.value.length, area.selectionEnd ?? area.value.length];
  area.value = area.value.slice(0, a) + text + area.value.slice(b);
  area.setSelectionRange(a + text.length, a + text.length);
  area.dispatchEvent(new Event('input', { bubbles: true }));
}

let open: HTMLElement | null = null;
let unhook: (() => void) | null = null;

/** Closes the board if it is open. */
export function closeEmoji() {
  open?.remove();
  open = null;
  unhook?.();
  unhook = null;
}

/**
 * A button that opens the board above itself; a pick goes into `area` at its
 * cursor. The board closes on a pick, on Esc and on a click elsewhere.
 */
export function emojiButton(area: () => HTMLTextAreaElement, disabled = false) {
  const btn = h('button', { type: 'button', class: 'emoji-btn', title: '이모지 넣기 (Mac ⌃⌘Space · Windows Win+. 로 전체 목록)', 'aria-label': '이모지 넣기', disabled: disabled || undefined }, '😊');
  btn.addEventListener('mousedown', (e) => e.preventDefault()); // the text area keeps its cursor
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (open) return closeEmoji();
    const pick = (emoji: string) => {
      const t = area();
      t.focus();
      insertAt(t, emoji);
      remember(emoji);
      closeEmoji();
    };
    const cell = (emoji: string) => h('button', { type: 'button', class: 'emoji', 'aria-label': emoji, onmousedown: (ev: Event) => ev.preventDefault(), onclick: () => pick(emoji) }, emoji);
    const last = recent();
    const board = h(
      'div',
      { class: 'emoji-board', role: 'dialog', 'aria-label': '이모지' },
      ...(last.length ? [h('p', {}, '최근'), h('div', { class: 'emoji-row' }, ...last.map(cell))] : []),
      ...GROUPS.flatMap(([name, list]) => [h('p', {}, name), h('div', { class: 'emoji-row' }, ...list.map(cell))]),
      h('p', { class: 'hint' }, '더 많은 이모지: Mac ⌃⌘Space · Windows Win+.'),
    );
    document.body.append(board);
    open = board;
    // above the button, kept inside the window
    const r = btn.getBoundingClientRect();
    const w = board.offsetWidth;
    const hgt = board.offsetHeight;
    board.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    board.style.top = `${r.top - hgt - 6 >= 8 ? r.top - hgt - 6 : r.bottom + 6}px`;
    const away = (ev: Event) => {
      if (!board.contains(ev.target as Node) && ev.target !== btn) closeEmoji();
    };
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation(); // the board goes, not the ticket window under it
      closeEmoji();
    };
    document.addEventListener('mousedown', away, true);
    document.addEventListener('keydown', esc, true);
    unhook = () => {
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('keydown', esc, true);
    };
  });
  return btn;
}
