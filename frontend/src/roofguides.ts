// The guideline shelf: rules a project (or a 1:1 chat) follows besides its
// goal, such as house conventions, the output format, the documents to go
// by. A guideline picked when starting goes into every member's system
// prompt. Kept in the roof's own store, on this computer only.

import type { Backend } from './backend';
import type { Guide } from './roofmodel';
import { confirmAction, errText, fill, h } from './ui';

const LAST = 'argusdesk.roof.guide';
const MAX_BODY = 8000;

/** The guideline picked last time ('' = none), to start the next pick from. */
export function lastGuide(): string {
  try {
    return localStorage.getItem(LAST) ?? '';
  } catch {
    return '';
  }
}
export function keepGuide(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    // kept for this run only
  }
}

/** A select of the guidelines ("지침 없음" first); reload() reads them again. */
export function guidePicker(backend: Backend, id: string) {
  const sel = h('select', { id, 'aria-label': '지침' }) as HTMLSelectElement;
  const reload = async () => {
    const keep = sel.value || lastGuide();
    const list = await backend.roofGuides().catch(() => [] as Guide[]);
    sel.replaceChildren(h('option', { value: '' }, '지침 없음'), ...list.map((g) => h('option', { value: g.id }, g.name)));
    sel.value = list.some((g) => g.id === keep) ? keep : '';
  };
  void reload();
  return { sel, reload };
}

/** Opens the window. `changed` is told when guidelines were saved or removed. */
export async function openGuides(backend: Backend, changed: () => void = () => {}) {
  const dlg = h('dialog', { class: 'confirm roof-teams roof-guides' }) as HTMLDialogElement;
  document.body.append(dlg);
  let list: Guide[] = [];
  let open: Guide | null = null; // as edited
  let note = '';
  let busy = false;
  const saved = () => list.find((g) => g.id === open?.id);
  const dirty = () => !!open && (!open.id || open.name !== saved()?.name || open.body !== saved()?.body);
  const leave = async () => !dirty() || (await confirmAction('지침', '저장하지 않은 변경이 있습니다. 버릴까요?', '버리기', true));
  const close = async () => {
    if (!(await leave())) return;
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), void close()));
  const run = async (what: () => Promise<string>) => {
    busy = true;
    draw();
    try {
      note = await what();
    } catch (e) {
      note = errText(e);
    }
    busy = false;
    draw();
  };

  function draw() {
    const left = h(
      'aside',
      { class: 'rt-left' },
      h('p', { class: 'rt-cap' }, `지침 ${list.length}개`),
      ...list.map((g) =>
        h(
          'button',
          {
            class: `rt-item${open?.id === g.id ? ' on' : ''}`,
            onclick: async () => {
              if (!(await leave())) return;
              open = { ...g };
              note = '';
              draw();
            },
          },
          h('b', {}, g.name),
          h('span', { class: 'quiet' }, g.body.split('\n')[0].slice(0, 30)),
        ),
      ),
      open && !open.id ? h('div', { class: 'rt-item on' }, h('b', {}, open.name || '새 지침'), h('span', { class: 'quiet' }, '저장 전')) : null,
      h(
        'button',
        {
          class: 'rt-add',
          disabled: busy || undefined,
          onclick: async () => {
            if (!(await leave())) return;
            open = { id: '', name: '', body: '' };
            note = '';
            draw();
          },
        },
        '＋ 새 지침',
      ),
      h('p', { class: 'quiet small' }, '새 프로젝트, 화물 리프트, 새 대화에서 고릅니다.'),
    );
    let main: HTMLElement;
    if (!open) main = h('section', { class: 'rt-main' }, h('p', { class: 'quiet' }, '왼쪽에서 지침을 고르거나 새로 만드세요.'));
    else {
      const g = open;
      const name = h('input', { type: 'text', maxlength: '40', placeholder: 'DBA 보고 형식', 'aria-label': '지침 이름' }) as HTMLInputElement;
      name.value = g.name;
      const body = h('textarea', { class: 'rs-md', placeholder: '- 결론부터 쓴다.\n- 운영 DB에는 읽기 쿼리만 쓴다.\n- 결과는 표로 정리한다.', 'aria-label': '지침 내용' }) as HTMLTextAreaElement;
      body.value = g.body;
      const count = h('span', { class: 'quiet small' });
      const sync = () => {
        g.name = name.value;
        g.body = body.value;
        count.textContent = `${body.value.length.toLocaleString()} / ${MAX_BODY.toLocaleString()}자`;
        const b = dlg.querySelector<HTMLButtonElement>('.buttons .primary');
        if (b) b.disabled = busy || !dirty();
      };
      name.addEventListener('input', sync);
      body.addEventListener('input', sync);
      sync();
      main = h(
        'section',
        { class: 'rt-main' },
        h('label', { class: 'rt-field' }, h('span', {}, '이름'), name),
        h('label', { class: 'rt-field' }, h('span', {}, '내용 · 모든 팀원의 시스템 프롬프트 끝에 붙습니다'), body),
        count,
      );
    }
    fill(
      dlg,
      h('h3', {}, '규정 바인더 · 프로젝트 지침'),
      h('p', { class: 'quiet' }, '목표 말고도 지켜야 할 규칙을 묶어 둡니다: 사내 규칙, 결과 형식, 참고할 문서. 사용자가 직접 한 지시가 지침보다 앞섭니다.'),
      h('div', { class: 'rt-body' }, left, main),
      note ? h('p', { class: /했습니다|웠습니다/.test(note) ? 'quiet' : 'error' }, note) : null,
      h(
        'div',
        { class: 'buttons' },
        open?.id
          ? h('button', {
              class: 'rt-left-btn',
              disabled: busy || undefined,
              onclick: async () => {
                const g = saved();
                if (!g || !(await confirmAction('지침 지우기', `"${g.name}"을(를) 지울까요? 진행 중인 프로젝트는 시작할 때 받은 지침으로 계속하고, 이 지침을 고른 대화는 다음 메시지부터 지침 없이 답합니다.`, '지우기', true))) return;
                void run(async () => {
                  await backend.roofDeleteGuide(g.id);
                  list = await backend.roofGuides();
                  open = list[0] ? { ...list[0] } : null;
                  changed();
                  return '지웠습니다.';
                });
              },
            }, '지우기')
          : null,
        h('button', { onclick: () => void close() }, '닫기'),
        open
          ? h('button', {
              class: 'primary',
              disabled: busy || !dirty() || undefined,
              onclick: () =>
                void run(async () => {
                  const g = await backend.roofSaveGuide(open!);
                  list = await backend.roofGuides();
                  open = { ...g };
                  changed();
                  return '저장했습니다.';
                }),
            }, busy ? '저장하는 중' : '저장')
          : null,
      ),
    );
  }

  draw();
  dlg.showModal();
  try {
    list = await backend.roofGuides();
    open = list[0] ? { ...list[0] } : null;
  } catch (e) {
    note = `지침을 읽지 못했습니다: ${errText(e)}`;
  }
  draw();
}
