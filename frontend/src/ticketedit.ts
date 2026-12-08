// Changing a ticket I made, from its window: the title, the description and
// the fields its kind lists, laid out like the waybill it was written on.
// Only what changed is sent; Jira decides what may be changed.

import type { Backend } from './backend';
import type { Box } from './types';
import { type Ctx, type Value, control } from './waybill';
import { confirmAction, errText, h, toast } from './ui';

const same = (a: Value, b: Value) => (Array.isArray(a) || Array.isArray(b) ? [a].flat().join(',') === [b].flat().join(',') : a.trim() === b.trim());

/** Opens the form; `saved` is told once Jira has the change. */
export async function openTicketEdit(backend: Backend, b: Box, ctx: Ctx, saved: () => void = () => {}) {
  const dlg = h('dialog', { class: 'waybill ticket-edit' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const body = h('div', { class: 'wb-body' }, h('p', { class: 'quiet' }, '고칠 수 있는 항목을 Jira에서 읽는 중입니다.'));
  const error = h('p', { class: 'error', role: 'alert' });
  const send = h('button', { class: 'primary', type: 'submit', disabled: true }, '저장');
  let read: { id: string; name: string; required: boolean; start: Value; value: () => Value }[] = [];
  const changed = () => read.filter((r) => !same(r.value(), r.start));
  const leave = async () => {
    if (changed().length && !(await confirmAction('수정 그만두기', '고친 내용이 저장되지 않습니다.', '그만두기', true))) return;
    close();
  };
  const paper = h(
    'form',
    {
      class: 'wb-paper',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const diff = changed();
        if (!diff.length) return close();
        const empty = diff.find((r) => r.required && [r.value()].flat().join('').trim() === '');
        if (empty) return void (error.textContent = `${empty.name} 항목은 비울 수 없습니다.`);
        error.textContent = '';
        send.disabled = true;
        try {
          await backend.updateTicket(b.key, Object.fromEntries(diff.map((r) => [r.id, r.value()])));
          close();
          toast(`${b.key}을(를) 고쳤습니다 (${diff.map((r) => r.name).join(', ')}).`);
          saved();
        } catch (err) {
          error.textContent = errText(err);
          send.disabled = false;
        }
      },
    },
    h('header', {}, h('i', { class: 'wb-stripe' }), h('strong', {}, '티켓 수정'), h('span', { class: 'wb-route' }, b.key), h('span', { class: 'wb-code', 'aria-hidden': 'true' }), h('button', { class: 'close', type: 'button', 'aria-label': '닫기', onclick: () => void leave() }, '×')),
    body,
    error,
    h('footer', {}, h('span', { class: 'quiet' }, '바꾼 항목만 Jira에 저장됩니다.'), h('button', { type: 'button', onclick: () => void leave() }, '닫기'), send),
  );
  dlg.append(paper);
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), void leave()));
  document.body.append(dlg);
  dlg.showModal();
  try {
    const form = await backend.ticketEditForm(b.key);
    const made = form.fields.map((f) => {
      const c = control({ ...f, hasDefault: false }, ctx);
      return { f, ...c, start: c.value() };
    });
    read = made.map(({ f, value, start }) => ({ id: f.id, name: f.id === 'summary' ? '제목' : f.id === 'description' ? '내용' : f.name, required: f.required, start, value }));
    body.replaceChildren(
      ...made.flatMap(({ f, el }) => [h('label', { for: `wb-${f.id}` }, f.id === 'summary' ? '제목' : f.id === 'description' ? '내용' : f.name, f.required ? h('em', { title: '필수' }, ' *') : null), el]),
      form.kept.length ? h('p', { class: 'quiet wb-auto' }, `표·그림·링크가 들어 있어 Jira에서 고쳐야 하는 항목: ${form.kept.join(', ')}`) : '',
    );
    send.disabled = false;
    (body.querySelector('input, textarea, select') as HTMLElement | null)?.focus();
  } catch (e) {
    body.replaceChildren();
    error.textContent = errText(e);
  }
}
