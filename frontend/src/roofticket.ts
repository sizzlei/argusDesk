// The cargo lift: a ticket handed from the centre to the AI office, as a
// 1:1 chat or as a multi-agent project. Claude gets the ticket's summary,
// description and fields (never its comments or files); its result is shown
// as a draft internal note that I read, change and put on the ticket myself.

import type { Backend } from './backend';
import type { RunView } from './roofmodel';
import type { ChatView } from './roofchat';
import type { Box, TicketDetail } from './types';
import { errText, h } from './ui';

/** A ticket coming up the cargo lift: its key, the chat's or hive's name, and what Claude is told about it. */
export type LiftTicket = { key: string; title: string; context: string };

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
    '마지막 결과(답)는 이 티켓의 내부 메모 초안이 됩니다. 담당 DBA가 읽을 결과로, 확인한 것 · 결론 · 다음에 할 일을 짧게 쓰세요.',
    '요청자의 개인정보나 비밀번호, 토큰 같은 값은 옮겨 적지 마세요. 티켓은 직접 바꾸지 않습니다.',
  ].join('\n');
}

/** The draft note for a finished project or a chat's answer. */
export function noteDraft(by: string, result: string): string {
  return `[AI 사무실 · ${by || 'Claude 팀'}] 결과\n\n${result.trim()}`;
}

/** A ticket handed over, by a project or a chat, as the mail counter lists it. */
export type Lifted = {
  id: string; // the run or the chat
  ticket: string;
  title: string;
  by: string; // the team, or "1:1 대화"
  chat: boolean;
  state: string; // what it is doing, in words
  live: boolean; // still at work
  ready: boolean; // a result to put on the ticket
  posted: boolean;
  startedAt: string;
  result: string;
};

export const CHAT_BY = '1:1 대화';

export function liftOfRun(v: RunView): Lifted {
  const state = v.queued ? '대기' : !v.ended ? '진행 중' : v.ended !== 'done' ? (v.ended === 'canceled' ? '중지' : '오류') : v.posted ? '메모 올림' : v.result ? '결과 메모 대기' : '결과 없음';
  return { id: v.id, ticket: v.ticket ?? '', title: v.title, by: v.template || '팀', chat: false, state, live: !v.ended, ready: v.ended === 'done' && !!v.result, posted: !!v.posted, startedAt: v.startedAt, result: v.result ?? '' };
}

/** A chat's latest answer is what goes on the ticket. */
export function liftOfChat(c: ChatView): Lifted {
  const result = [...c.lines].reverse().find((l) => l.who === 'bot')?.text ?? '';
  const ready = !c.busy && !!result;
  const state = c.gate ? '승인 대기' : c.busy ? '답 쓰는 중' : c.posted ? '메모 올림' : ready ? '결과 메모 대기' : '대화 중';
  return { id: c.id, ticket: c.ticket ?? '', title: c.title, by: CHAT_BY, chat: true, state, live: c.busy, ready, posted: !!c.posted, startedAt: c.startedAt, result };
}

/**
 * The draft note of a finished ticket project: read, changed if need be,
 * then put on the ticket as an internal note (a plain comment where the
 * ticket is not a service desk request). `posted` is told once it is there.
 */
export function openHandoff(backend: Backend, run: Lifted, posted: () => void) {
  const key = run.ticket;
  const dlg = h('dialog', { class: 'confirm roof-new roof-handoff' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const text = h('textarea', { rows: '14', 'aria-label': '내부 메모' }) as HTMLTextAreaElement;
  text.value = noteDraft(run.by, run.result);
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
    h('p', { class: 'quiet' }, `${run.title} · ${run.chat ? '1:1 대화의 마지막 답' : `${run.by}의 결과`}입니다. 고쳐서 올려도 됩니다.`),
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
