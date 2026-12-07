// Starting a multi-agent project from the roof garden: a team template, a
// goal, the folder the agents may work in, and a model. Over the limits the
// core queues it and it starts when a slot frees up.

import type { Backend } from './backend';
import { errText, h } from './ui';
import { openTeams } from './roofteams';
import { type LiftTicket, ticketGoal } from './roofticket';
import { guidePicker, keepGuide, openGuides } from './roofguides';
import { approvalPicker } from './roofapproval';

export type { LiftTicket };

const MODELS: [string, string][] = [
  ['', '설정의 기본 모델'],
  ['sonnet', 'Sonnet'],
  ['opus', 'Opus'],
  ['haiku', 'Haiku'],
];

/** Opens the window. `started` is told the new project's id. */
export async function openNewProject(backend: Backend, started: (id: string) => void, ticket?: LiftTicket) {
  const dlg = h('dialog', { class: 'confirm roof-new' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const tpl = h('select', { id: 'rn-tpl' }) as HTMLSelectElement;
  const about = h('p', { class: 'quiet' });
  const goal = h('textarea', { id: 'rn-goal', rows: '4', placeholder: ticket ? '이 티켓에서 팀이 할 일. 예: 실행 계획을 보고 인덱스 후보와 위험을 정리' : '무엇을 해 주면 되는지. 리드가 이것을 Task로 나눕니다.' }) as HTMLTextAreaElement;
  let dir = '';
  const where = h('span', { class: 'quiet rn-dir' }, '고른 폴더가 없습니다');
  const pick = h('button', { type: 'button' }, '폴더 고르기') as HTMLButtonElement;
  const model = h('select', { id: 'rn-model' }, ...MODELS.map(([v, n]) => h('option', { value: v }, n))) as HTMLSelectElement;
  const guide = guidePicker(backend, 'rn-guide');
  const approval = approvalPicker('rn-approval');
  const error = h('p', { class: 'error', hidden: true });
  const go = h('button', { class: 'primary', disabled: true }, '시작') as HTMLButtonElement;
  const ready = () => (go.disabled = !tpl.value || !goal.value.trim() || !dir);
  pick.addEventListener('click', async () => {
    const chosen = await backend.chooseFolder('에이전트가 일할 폴더').catch(() => '');
    if (!chosen) return;
    dir = chosen;
    where.textContent = chosen;
    ready();
  });
  goal.addEventListener('input', ready);
  go.addEventListener('click', async () => {
    go.disabled = true;
    error.hidden = true;
    try {
      const id = await backend.roofStartProject({
        template: tpl.value,
        title: ticket?.title ?? '',
        goal: ticket ? ticketGoal(ticket.context, goal.value) : goal.value.trim(),
        model: model.value,
        dir,
        ticket: ticket?.key ?? '',
        guide: guide.sel.value,
        auto: approval.auto(),
      });
      keepGuide(guide.sel.value);
      close();
      started(id);
    } catch (e) {
      error.textContent = errText(e);
      error.hidden = false;
      ready();
    }
  });
  dlg.append(h('h3', {}, ticket ? `화물 리프트 · ${ticket.key}` : '새 프로젝트'));
  if (ticket)
    dlg.append(
      h('p', { class: 'quiet' }, `${ticket.title.slice(ticket.key.length).trim()} · 끝나면 결과를 내부 메모 초안으로 보여 드립니다. 확인한 뒤에 올립니다.`),
      h('details', { class: 'rn-ticket' }, h('summary', {}, '팀에 넘길 티켓 내용 (요약 · 설명 · 필드, 댓글과 첨부는 빼고)'), h('pre', { class: 'roof-pre' }, ticket.context)),
    );
  dlg.append(
    h('label', { for: 'rn-tpl' }, '팀'),
    h('div', { class: 'rn-row' }, tpl, h('button', { type: 'button', onclick: () => void openTeams(backend, () => void reloadTeams()) }, '팀 관리')),
    about,
    h('label', { for: 'rn-goal' }, ticket ? '할 일' : '목표'),
    goal,
    h('label', {}, '작업 폴더'),
    h('div', { class: 'rn-row' }, pick, where),
    h('p', { class: 'quiet' }, '에이전트는 이 폴더 안에서만 파일을 읽고 씁니다.'),
    h('label', { for: 'rn-approval' }, '승인 방식'),
    approval.sel,
    approval.note,
    h('label', { for: 'rn-model' }, '모델'),
    model,
    h('label', { for: 'rn-guide' }, '지침'),
    h('div', { class: 'rn-row' }, guide.sel, h('button', { type: 'button', onclick: () => void openGuides(backend, () => void guide.reload()) }, '지침 관리')),
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '취소'), go),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  goal.focus();
  let list: Awaited<ReturnType<Backend['roofTemplates']>> = [];
  const show = () => {
    const t = list.find((x) => x.id === tpl.value);
    about.textContent = t ? `${t.description}${t.roles.length ? ` · ${t.roles.map((r) => r.name).join(', ')}` : ''}` : '';
  };
  tpl.addEventListener('change', show);
  // the teams, read again after they were changed in the team window
  async function reloadTeams() {
    try {
      const keep = tpl.value;
      list = await backend.roofTemplates();
      tpl.replaceChildren(...list.map((t) => h('option', { value: t.id }, t.name)));
      if (list.some((t) => t.id === keep)) tpl.value = keep;
      show();
      ready();
    } catch (e) {
      error.textContent = `팀 템플릿을 읽지 못했습니다: ${errText(e)}`;
      error.hidden = false;
    }
  }
  await reloadTeams();
}
