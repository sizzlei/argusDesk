// Small DOM helpers shared by the HTML parts of the screen.

type Child = Node | string | null | undefined | false;

/** Creates an element: h('button', { class: 'primary', onclick }, 'Save'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface ToastAction {
  label: string;
  run(): void;
}

/** Shows a message at the bottom of the window. Messages with actions stay until dismissed. */
const MAX_TOASTS = 3; // more than this at once: the oldest plain notes make way

/**
 * Shows a short note. `key`: notes of one kind (the current view, say) replace
 * each other instead of stacking.
 */
export function toast(message: string, kind: 'info' | 'error' = 'info', actions: ToastAction[] = [], key = ''): HTMLElement {
  const host = document.getElementById('toasts')!;
  if (key) host.querySelectorAll<HTMLElement>(`.toast[data-key="${key}"]`).forEach((t) => t.remove());
  // The same note again while it is still up: it stays, counted, and its time starts over.
  const same = [...host.querySelectorAll<HTMLElement>('.toast')].find((t) => t.dataset.text === message && t.dataset.kind === kind);
  if (same) {
    const n = Number(same.dataset.n ?? '1') + 1;
    same.dataset.n = String(n);
    same.querySelector('.times')?.remove();
    same.querySelector('span')!.after(h('b', { class: 'times' }, `×${n}`));
    same.dispatchEvent(new Event('again'));
    return same;
  }
  const el = h('div', { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, h('span', {}, message));
  el.dataset.text = message;
  el.dataset.kind = kind;
  if (key) el.dataset.key = key;
  const close = () => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 180);
  };
  for (const a of actions) {
    el.append(h('button', { class: 'link', onclick: () => (close(), a.run()) }, a.label));
  }
  el.append(h('button', { class: 'close', 'aria-label': '닫기', onclick: close }, '×'));
  host.append(el);
  if (actions.length === 0) {
    let timer = setTimeout(close, kind === 'error' ? 8000 : 4000);
    el.addEventListener('again', () => {
      clearTimeout(timer);
      timer = setTimeout(close, kind === 'error' ? 8000 : 4000);
    });
  }
  // Too many at once: plain notes (no buttons, not errors) go first, oldest first.
  const up = [...host.querySelectorAll<HTMLElement>('.toast:not(.leaving)')];
  for (const t of up) {
    if (up.filter((x) => !x.classList.contains('leaving')).length <= MAX_TOASTS) break;
    if (t !== el && t.classList.contains('info') && !t.querySelector('.link')) {
      t.classList.add('leaving');
      setTimeout(() => t.remove(), 180);
    }
  }
  return el;
}

const two = (n: number) => String(n).padStart(2, '0');

/** "11월 25일 14:03" */
export function dateTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "14:03" */
export function clock(iso: string) {
  const d = new Date(iso);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** "3시간 20분", "2일 4시간" */
export function span(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}분`;
  const hours = Math.floor(m / 60);
  if (hours < 24) return m % 60 ? `${hours}시간 ${m % 60}분` : `${hours}시간`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}일 ${hours % 24}시간` : `${days}일`;
}

/** "3h" -> "3시간", "5d" -> "5일" */
export function limitText(after?: string) {
  const m = /^(\d+)([mhd])$/.exec(after ?? '');
  return m ? `${m[1]}${{ m: '분', h: '시간', d: '일' }[m[2] as 'm' | 'h' | 'd']}` : '';
}

/** Replaces an element's children, skipping empty ones. */
export function fill(el: Element, ...children: Child[]) {
  el.replaceChildren(...(children.filter(Boolean) as (Node | string)[]));
}

/** Puts text on the clipboard; falls back to a hidden text area where the clipboard API is refused. */
let nativeCopy: ((text: string) => Promise<unknown>) | null = null;
/** The app's own clipboard; the web view's is not dependable in a desktop window. */
export function setNativeCopy(fn: (text: string) => Promise<unknown>) {
  nativeCopy = fn;
}
export async function copyText(text: string) {
  if (nativeCopy) {
    try {
      await nativeCopy(text);
      return true;
    } catch {
      // fall through to the web view
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;opacity:0;pointer-events:none' });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** A small "복사" button; the text is read when it is pressed. */
export function copyButton(text: () => string, name = '복사') {
  const b = h('button', { class: 'copy', type: 'button' }, name);
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await copyText(text());
    b.textContent = ok ? '복사됨' : '복사 실패';
    b.classList.toggle('done', ok);
    setTimeout(() => {
      b.textContent = name;
      b.classList.remove('done');
    }, 1500);
  });
  return b;
}

// Long lines of code wrap to the window as it is opened, unless the 줄바꿈
// switch was turned off (then they scroll inside their block). The choice
// holds for every block and is kept for next time.
const WRAP = 'argusdesk.wrapCode';
let wrapped = true;
try {
  wrapped = localStorage.getItem(WRAP) !== '0';
} catch {
  // no storage: long lines wrap
}
if (typeof document !== 'undefined') document.body.classList.toggle('wrap-code', wrapped);

/** A block of code with a copy button and a line-wrap switch in its corner. */
export function codeBlock(pre: HTMLElement) {
  const wrap = h('button', { class: 'copy wrap', type: 'button', title: '긴 줄을 창 너비에 맞춰 접거나, 한 줄로 두고 옆으로 넘깁니다' }, '줄바꿈');
  wrap.addEventListener('click', (e) => {
    e.stopPropagation();
    const on = document.body.classList.toggle('wrap-code');
    try {
      localStorage.setItem(WRAP, on ? '1' : '0');
    } catch {
      // not kept
    }
  });
  return h('div', { class: 'code' }, h('span', { class: 'code-tools' }, wrap, copyButton(() => pre.innerText || pre.textContent || '')), pre);
}

/** Asks before something is changed in Jira. Resolves true when confirmed. */
/** `careful`: the cursor starts on 취소, so a double click or Enter by habit does not say yes. */
export function confirmAction(title: string, detail: string, okLabel: string, danger = false, careful = false): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm' });
    const done = (v: boolean) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    const ok = h('button', { class: danger ? 'primary danger' : 'primary', onclick: () => done(true) }, okLabel);
    const no = h('button', { onclick: () => done(false) }, '취소');
    dlg.append(h('h3', {}, title), h('p', {}, detail), h('div', { class: 'buttons' }, no, ok));
    dlg.addEventListener('cancel', (e) => (e.preventDefault(), done(false)));
    document.body.append(dlg);
    dlg.showModal();
    (careful ? no : ok).focus();
  });
}

/** Asks which of a few ways to go. Resolves to the chosen value, or null when called off. */
export function chooseAction(title: string, detail: string, options: { label: string; value: string }[]): Promise<string | null> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'confirm choose' });
    const done = (v: string | null) => {
      dlg.close();
      dlg.remove();
      resolve(v);
    };
    // the choices one under another, however many: a row of them runs out of room
    dlg.append(
      h('h3', {}, title),
      h('p', {}, detail),
      h('div', { class: 'choose-list', role: 'list' }, ...options.map((o) => h('button', { class: 'choose-item', role: 'listitem', onclick: () => done(o.value) }, h('span', {}, o.label), h('span', { class: 'choose-go', 'aria-hidden': 'true' }, '›')))),
      h('div', { class: 'buttons' }, h('button', { onclick: () => done(null) }, '취소')),
    );
    dlg.addEventListener('cancel', (e) => (e.preventDefault(), done(null)));
    document.body.append(dlg);
    dlg.showModal();
  });
}

/**
 * Shows where the app stands and what it did lately, to read or to copy for
 * whoever looks after the app. `read` fetches the text.
 */
export async function openDiagnostics(read: () => Promise<string>) {
  const dlg = h('dialog', { class: 'confirm diag' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const text = h('pre', { tabindex: '0' }, '읽는 중…');
  const load = () =>
    read().then(
      (t) => (text.textContent = t),
      (e) => (text.textContent = `진단 정보를 읽지 못했습니다: ${errText(e)}`),
    );
  dlg.append(
    h('h3', {}, '진단 정보'),
    h('p', { class: 'quiet' }, '앱이 어디까지 진행했고 무엇에서 멈췄는지입니다. 토큰과 메일 주소는 들어 있지 않습니다.'),
    text,
    h('div', { class: 'buttons' }, h('button', { onclick: () => void load() }, '다시 읽기'), copyButton(() => text.textContent ?? '', '복사'), h('button', { class: 'primary', onclick: close }, '닫기')),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  await load();
}
