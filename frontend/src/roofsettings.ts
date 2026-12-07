// The tool shed: the roof garden's own settings (internal/claude/app.Settings).
// Where claude is, the default model, the token budgets and the running
// limits, how long an approval waits, and which OS notifications to send.

import type { Backend } from './backend';
import type { RoofSettings } from './roofmodel';
import { errText, h, toast } from './ui';

const MODELS: [string, string][] = [
  ['sonnet', 'Sonnet'],
  ['opus', 'Opus'],
  ['haiku', 'Haiku'],
  ['', 'Claude Code 기본값'],
];

/** Opens the window. `saved` is told the settings once they are stored. */
export async function openRoofSettings(backend: Backend, saved: (s: RoofSettings) => void = () => {}) {
  let cur: RoofSettings;
  try {
    cur = await backend.roofSettings();
  } catch (e) {
    toast(`AI 사무실 설정을 읽지 못했습니다: ${errText(e)}`, 'error');
    return;
  }
  const dlg = h('dialog', { class: 'confirm roof-new roof-settings' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const input = (id: string, value: string | number, attrs: Record<string, string> = {}) => h('input', { id, value: String(value), ...attrs }) as HTMLInputElement;
  const k = (n: number) => String(Math.round(n / 1000));
  const bin = input('rs-bin', cur.claudeBin, { type: 'text', placeholder: 'claude' });
  const version = h('span', { class: 'quiet rn-dir' });
  const check = h('button', { type: 'button' }, '확인') as HTMLButtonElement;
  check.addEventListener('click', async () => {
    check.disabled = true;
    version.textContent = '확인 중…';
    try {
      version.textContent = await backend.roofClaudeVersion(bin.value.trim());
    } catch (e) {
      version.textContent = `찾지 못했습니다 · ${errText(e)}`;
    }
    check.disabled = false;
  });
  const model = h('select', { id: 'rs-model' }, ...MODELS.map(([v, n]) => h('option', { value: v }, n))) as HTMLSelectElement;
  model.value = cur.defaultModel;
  const project = input('rs-project', k(cur.projectBudget), { type: 'number', min: '10', max: '50000', step: '50' });
  const daily = input('rs-daily', k(cur.dailyLimit), { type: 'number', min: '10', step: '100' });
  const action = h('select', { id: 'rs-action' }, h('option', { value: 'stop' }, '멈춘다'), h('option', { value: 'warn' }, '알리기만 한다')) as HTMLSelectElement;
  action.value = cur.budgetAction;
  const projects = input('rs-projects', cur.maxProjects, { type: 'number', min: '1', max: '8' });
  const agents = input('rs-agents', cur.maxAgents, { type: 'number', min: '2', max: '32' });
  const wait = input('rs-wait', cur.gateWaitMinutes, { type: 'number', min: '1', max: '120' });
  const box = (on: boolean) => h('input', { type: 'checkbox', checked: on }) as HTMLInputElement;
  const autoWrite = box(!!cur.autoWrite);
  const safeShell = box(!!cur.safeShell);
  const gate = box(cur.notifyGate);
  const ask = box(cur.notifyAsk);
  const error = h('p', { class: 'error', hidden: true });
  const save = h('button', { class: 'primary' }, '저장') as HTMLButtonElement;
  save.addEventListener('click', async () => {
    save.disabled = true;
    error.hidden = true;
    const n = (el: HTMLInputElement) => Math.max(0, Math.round(Number(el.value) || 0));
    try {
      const next = await backend.roofSaveSettings({
        ...cur,
        claudeBin: bin.value.trim(),
        defaultModel: model.value,
        projectBudget: n(project) * 1000,
        dailyLimit: n(daily) * 1000,
        budgetAction: action.value as RoofSettings['budgetAction'],
        maxProjects: n(projects),
        maxAgents: n(agents),
        gateWaitMinutes: n(wait),
        autoWrite: autoWrite.checked,
        safeShell: safeShell.checked,
        notifyGate: gate.checked,
        notifyAsk: ask.checked,
      });
      close();
      saved(next);
    } catch (e) {
      error.textContent = errText(e);
      error.hidden = false;
      save.disabled = false;
    }
  });
  const row = (label: string, id: string, el: HTMLElement, unit = '') => h('div', { class: 'rs-row' }, h('label', { for: id }, label), el, unit ? h('span', { class: 'quiet' }, unit) : null);
  dlg.append(
    h('h3', {}, '설비실 · AI 사무실 설정'),
    h('h4', {}, 'Claude'),
    h('label', { for: 'rs-bin' }, 'claude 실행 파일 (이름만 적으면 PATH와 설치 위치에서 찾습니다)'),
    h('div', { class: 'rn-row' }, bin, check),
    version,
    row('기본 모델', 'rs-model', model),
    h('h4', {}, '토큰 예산'),
    row('프로젝트 하나', 'rs-project', project, 'k 토큰 · 1만~5천만'),
    row('넘으면', 'rs-action', action),
    row('하루', 'rs-daily', daily, 'k 토큰 · 넘으면 새 프로젝트·대화를 시작하지 않음'),
    h('h4', {}, '동시 실행'),
    row('프로젝트', 'rs-projects', projects, '개 · 넘으면 대기'),
    row('에이전트', 'rs-agents', agents, '명'),
    h('h4', {}, '승인 줄이기'),
    h('label', { class: 'rs-check' }, autoWrite, '작업 폴더 안의 파일 쓰기는 묻지 않음'),
    h('label', { class: 'rs-check' }, safeShell, '읽기만 하는 셸 명령은 묻지 않음 (ls, cat, grep, find, git status · log · diff 등)'),
    h('p', { class: 'quiet' }, '직접 승인으로 도는 대화·프로젝트에서, 역할이 "승인 필요"로 둔 것에만 적용됩니다. 폴더 밖은 항상 막히고, 지우기 · 덮어쓰기 · 설치 같은 셸 명령은 계속 묻습니다. 새로 시작하는 프로젝트와 대화부터 바뀝니다. 승인을 더 줄이려면 대화·프로젝트를 만들 때 승인 방식을 Auto로 고르세요.'),
    h('h4', {}, '승인과 알림'),
    row('승인 기다림', 'rs-wait', wait, '분 · 지나면 거절로 처리'),
    h('label', { class: 'rs-check' }, gate, '승인 요청이 오면 OS 알림'),
    h('label', { class: 'rs-check' }, ask, '리드가 물으면 OS 알림'),
    h('p', { class: 'quiet' }, '대화는 프로젝트 한도에 들지 않고, 하루 한도에만 듭니다.'),
    error,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '취소'), save),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
}
