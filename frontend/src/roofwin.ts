// Floating windows for the roof garden (a project, for now): moved by the
// title bar, resized from the corner, made big, folded to the title bar, as
// the ticket windows are. Their content is drawn again when the roof
// changes; what is typed in a field marked data-keep survives that.

import { h } from './ui';

type RW = { key: string; el: HTMLElement; title: HTMLElement; body: HTMLElement; min: boolean; big: { l: string; t: string; w: string; h: string } | null; sig: string; onClose?: () => void };
export type WinOptions = { wide?: boolean; onClose?: () => void };

const wins = new Map<string, RW>();
let top = 500;

const host = () => document.getElementById('windows') ?? document.body;
/** Below the top bar, as the ticket windows open. */
const topLimit = () => {
  const bar = document.getElementById('hud')?.getBoundingClientRect();
  const box = host().getBoundingClientRect();
  return bar && bar.height ? Math.round(bar.bottom - box.top + 10) : 80;
};

function front(w: RW) {
  w.el.style.zIndex = String(++top);
  wins.forEach((o) => o.el.classList.toggle('front', o === w));
}

function setMin(w: RW, min: boolean) {
  if (w.min === min) return;
  if (min && w.big) setBig(w, false);
  w.min = min;
  w.el.classList.toggle('mini', min);
  const fold = w.el.querySelector<HTMLElement>('.fold')!;
  fold.textContent = min ? '▢' : '–';
  fold.title = min ? '펼치기' : '최소화';
}

function setBig(w: RW, on: boolean) {
  if (on === !!w.big) return;
  if (w.min) setMin(w, false);
  const st = w.el.style;
  if (on) {
    w.big = { l: st.left, t: st.top, w: st.width, h: st.height };
    const box = host().getBoundingClientRect();
    st.left = '80px';
    st.top = `${topLimit()}px`;
    st.width = `${box.width - 160}px`;
    st.height = `${box.height - topLimit() - 12}px`;
  } else if (w.big) {
    ({ l: st.left, t: st.top, w: st.width, h: st.height } = w.big);
    w.big = null;
  }
  w.el.classList.toggle('big', !!w.big);
  const grow = w.el.querySelector<HTMLElement>('.grow')!;
  grow.textContent = w.big ? '❐' : '□';
  grow.title = w.big ? '원래 크기로' : '크게 보기';
}

/** Draws a window's content, keeping what was typed in data-keep fields and the scroll. */
function fillBody(w: RW, build: () => (HTMLElement | null)[]) {
  const kept = new Map<string, string>();
  w.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-keep]').forEach((el) => kept.set(el.dataset.keep!, el.value));
  const focus = (document.activeElement as HTMLElement | null)?.dataset?.keep;
  const scroll = w.body.scrollTop;
  w.body.replaceChildren(...build().filter((x): x is HTMLElement => !!x));
  w.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-keep]').forEach((el) => {
    const v = kept.get(el.dataset.keep!);
    if (v !== undefined) el.value = v;
    if (focus && el.dataset.keep === focus) el.focus();
  });
  w.body.scrollTop = scroll;
}

/**
 * Opens (or brings forward) the window `key`. sig says when its content
 * changed: the same sig does not draw it again.
 */
export function roofWindow(key: string, title: string, sig: string, build: () => (HTMLElement | null)[], opts: WinOptions = {}) {
  let w = wins.get(key);
  if (w) {
    setMin(w, false);
    front(w);
    updateWindow(key, title, sig, build);
    return;
  }
  const t = h('div', { class: 'rw-title' }, title);
  const fold = h('button', { class: 'close fold', title: '최소화', 'aria-label': '최소화' }, '–');
  const grow = h('button', { class: 'close grow', title: '크게 보기', 'aria-label': '크게 보기' }, '□');
  const shut = h('button', { class: 'close', 'aria-label': '닫기' }, '×');
  const head = h('header', { class: 'rw-head' }, t, h('span', { class: 'rw-buttons' }, fold, grow, shut));
  const body = h('div', { class: 'rw-body' });
  const el = h('section', { class: 'rw', role: 'dialog', 'aria-label': title }, head, body);
  w = { key, el, title: t, body, min: false, big: null, sig: '', onClose: opts.onClose };
  const me = w;
  const box = host().getBoundingClientRect();
  const n = wins.size;
  const width = Math.min(opts.wide ? 1120 : 620, box.width - 120);
  el.style.width = `${width}px`;
  el.style.height = `${Math.min(box.height - topLimit() - 12, opts.wide ? 860 : 820)}px`;
  el.style.left = `${Math.max(80, box.width - width - 90 - n * 28)}px`;
  el.style.top = `${topLimit() + n * 26}px`;
  host().append(el);
  wins.set(key, w);
  front(w);
  el.addEventListener('pointerdown', () => front(me), true);
  fold.addEventListener('click', () => setMin(me, !me.min));
  grow.addEventListener('click', () => setBig(me, !me.big));
  shut.addEventListener('click', () => closeWindow(key));
  head.addEventListener('dblclick', (e) => !(e.target as HTMLElement).closest('button') && setBig(me, !me.big));
  // moved by the title bar
  head.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, l: el.offsetLeft, t: el.offsetTop };
    head.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      el.style.left = `${Math.max(0, Math.min(host().clientWidth - 120, start.l + m.clientX - start.x))}px`;
      el.style.top = `${Math.max(0, Math.min(host().clientHeight - 40, start.t + m.clientY - start.y))}px`;
    };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });
  el.addEventListener('keydown', (e) => e.key === 'Escape' && (e.stopPropagation(), closeWindow(key)));
  updateWindow(key, title, sig, build);
}

/** Draws an open window again when its content changed. */
export function updateWindow(key: string, title: string, sig: string, build: () => (HTMLElement | null)[]) {
  const w = wins.get(key);
  if (!w) return;
  w.title.textContent = title;
  if (w.sig === sig) return;
  w.sig = sig;
  fillBody(w, build);
}

export const openWindows = () => [...wins.keys()];

export function closeWindow(key: string) {
  const w = wins.get(key);
  w?.el.remove();
  wins.delete(key);
  w?.onClose?.();
}
