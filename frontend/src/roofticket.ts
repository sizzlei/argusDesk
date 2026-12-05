// The cargo lift: a ticket handed from the centre to a Claude team on the
// roof. The team gets the ticket's summary, description and fields (never
// its comments or files); when it ends, its result is shown as a draft
// internal note that I read, change and put on the ticket myself.

import type { Backend } from './backend';
import type { RunView } from './roofmodel';
import type { Box, TicketDetail } from './types';
import { errText, h } from './ui';

/** Room for the ticket's text in the goal (the core takes 12,000 characters). */
const ROOM = 9000;

const text = (html: string) => {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
  doc.querySelectorAll('p, li, tr, h1, h2, h3, h4, pre, div').forEach((b) => b.append('\n'));
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
};

/** What the team is told about the ticket. */
export function ticketContext(b: Box, d: TicketDetail | null): string {
  const lines = [`Jira 티켓 ${b.key}`, `요약: ${b.summary}`, `유형 · 상태: ${b.type} · ${b.status}${b.priority ? ` · 우선순위 ${b.priority}` : ''}`];
  if (b.targets?.length) lines.push(`대상 DB: ${b.targets.join(', ')}`);
  if (b.deploy) lines.push(`배포: ${b.deploy}`);
  const fields = [...(d?.fields ?? []), ...(d?.forms ?? []).flatMap((f) => f.answers)].filter((f) => f.value.trim());
  if (fields.length) lines.push('', '[필드]', ...fields.map((f) => `${f.label}: ${f.value.replace(/\s+/g, ' ').trim()}`));
  let desc = text(d?.descriptionHtml ?? '');
  const used = lines.join('\n').length;
  if (desc.length > ROOM - used) desc = desc.slice(0, Math.max(0, ROOM - used)) + '\n…(설명이 길어 잘랐습니다)';
  if (desc) lines.push('', '[설명]', desc);
  return lines.join('\n');
}

/** The goal the lead receives: the ticket, what to do, and how to write the result. */
export function ticketGoal(context: string, todo: string): string {
  return [
    context,
    '',
    '[할 일]',
    todo.trim(),
    '',
    '[결과]',
    '마지막 결과는 이 티켓의 내부 메모 초안이 됩니다. 담당 DBA가 읽을 결과로, 확인한 것 · 결론 · 다음에 할 일을 짧게 쓰세요.',
    '요청자의 개인정보나 비밀번호, 토큰 같은 값은 옮겨 적지 마세요. 티켓은 직접 바꾸지 않습니다.',
  ].join('\n');
}

/** The draft note for a finished project. */
export function noteDraft(team: string, result: string): string {
  return `[AI 사무실 · ${team || 'Claude 팀'}] 결과\n\n${result.trim()}`;
}

/**
 * The draft note of a finished ticket project: read, changed if need be,
 * then put on the ticket as an internal note (a plain comment where the
 * ticket is not a service desk request). `posted` is told once it is there.
 */
export function openHandoff(backend: Backend, run: RunView, posted: () => void) {
  const key = run.ticket ?? '';
  const dlg = h('dialog', { class: 'confirm roof-new roof-handoff' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const text = h('textarea', { rows: '14', 'aria-label': '내부 메모' }) as HTMLTextAreaElement;
  text.value = noteDraft(run.template, run.result ?? '');
  const where = h('p', { class: 'quiet' }, '내부 메모로 올립니다 (요청자에게 보이지 않음).');
  const error = h('p', { class: 'error', hidden: true });
  const go = h('button', { class: 'primary' }, '내부 메모로 올리기') as HTMLButtonElement;
  let mode: 'internal' | 'plain' = 'internal';
  void backend.ticketActions(key).then(
    (a) => {
      if (a.serviceDesk === false) {
        mode = 'plain';
        where.textContent = '서비스 데스크 요청이 아니어서 일반 댓글로 올립니다.';
        go.textContent = '댓글로 올리기';
      }
    },
    () => {},
  );
  go.addEventListener('click', async () => {
    if (!text.value.trim()) return;
    go.disabled = true;
    error.hidden = true;
    try {
      await backend.addComment(key, text.value.trim(), mode, []);
      await backend.roofMarkHandoff(run.id, key).catch(() => {});
      close();
      posted();
    } catch (e) {
      error.textContent = errText(e);
      error.hidden = false;
      go.disabled = false;
    }
  });
  dlg.append(
    h('h3', {}, `결과 메모 · ${key}`),
    h('p', { class: 'quiet' }, `${run.title} · ${run.template || '팀'}의 결과입니다. 고쳐서 올려도 됩니다.`),
    text,
    where,
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '닫기'), go),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  text.focus();
}
