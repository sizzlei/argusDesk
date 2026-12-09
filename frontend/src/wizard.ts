// The settings wizard, for working without Argus. Signed in to Jira, it
// reads the projects, their kinds of ticket and statuses, suggests a room
// for each status, and writes a first settings file to start from. What it
// does not ask (workflow paths, waybill fields, approvers) is added to the
// file later, by hand.

import type { Backend } from './backend';
import type { AppState, WizardFloor, WizardFloorSpec, WizardProject } from './types';
import { errText, h } from './ui';

const ZONES: [string, string][] = [
  ['lobby', '대기'],
  ['review', '검토실'],
  ['approval', '승인 데스크'],
  ['work', '작업장'],
  ['done', '완료'],
  ['returns', '반송함'],
  ['', '빼기'],
];
const CATEGORY: Record<string, string> = { new: '할 일', indeterminate: '진행 중', done: '완료' };
const DAYS: [string, string][] = [
  ['monday', '월요일'],
  ['tuesday', '화요일'],
  ['wednesday', '수요일'],
  ['thursday', '목요일'],
  ['friday', '금요일'],
  ['saturday', '토요일'],
  ['sunday', '일요일'],
];

type Draft = {
  name: string;
  weekStart: string;
  projects: WizardProject[];
  picked: Map<string, boolean>; // key -> the team writes its own tickets there
  floors: WizardFloor[];
  specs: WizardFloorSpec[];
  at: number; // the floor being set up
  text: string; // the settings written
};

/**
 * Runs the wizard in `host` (the first-run card). `done` takes the state once
 * the file is saved and in use; `back` leaves the wizard.
 */
export function openWizard(host: HTMLElement, state: AppState, backend: Backend, done: (next: AppState) => void, back: () => void) {
  const d: Draft = { name: '', weekStart: 'monday', projects: [], picked: new Map(), floors: [], specs: [], at: 0, text: '' };
  const error = h('p', { class: 'error', role: 'alert' });
  const fail = (e: unknown) => (error.textContent = errText(e));
  const page = (step: number, title: string, ...body: (Node | string | null)[]) => {
    error.textContent = '';
    host.replaceChildren(
      h(
        'section',
        { class: 'card wizard' },
        h('p', { class: 'wz-steps' }, ...['Jira 연결', '층 고르기', '층 설정', '확인'].map((s, i) => h('span', { class: i === step ? 'on' : i < step ? 'done' : '' }, `${i + 1}. ${s}`))),
        h('h1', {}, title),
        ...body,
        error,
        h('button', { class: 'link', onclick: back }, '마법사 그만두기'),
      ),
    );
  };

  // 1. Jira
  const jira = () => {
    const site = h('input', { id: 'wz-site', value: state.site || '', placeholder: 'example.atlassian.net', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }) as HTMLInputElement;
    const email = h('input', { id: 'wz-email', type: 'email', value: state.email || '', placeholder: 'me@example.com', autocomplete: 'username' }) as HTMLInputElement;
    const token = h('input', { id: 'wz-token', type: 'password', autocomplete: 'current-password' }) as HTMLInputElement;
    const go = h('button', { class: 'primary', type: 'submit' }, '연결하고 다음') as HTMLButtonElement;
    page(
      0,
      '설정 마법사',
      h('p', {}, 'Jira에 연결하면 볼 수 있는 프로젝트와 상태를 읽어 첫 설정 파일을 만들어 드립니다. 토큰은 이 컴퓨터의 키체인에만 보관됩니다.'),
      h(
        'form',
        {
          class: 'stack',
          onsubmit: (e: Event) => {
            e.preventDefault();
            go.disabled = true;
            backend.wizardConnect(site.value, email.value, token.value).then(
              (next) => ((state = next), projects()),
              (err) => ((go.disabled = false), fail(err)),
            );
          },
        },
        h('label', { for: 'wz-site' }, 'Jira 주소'),
        site,
        h('label', { for: 'wz-email' }, '이메일'),
        email,
        h('label', { for: 'wz-token' }, 'API 토큰'),
        token,
        h('div', { class: 'row' }, go, h('button', { type: 'button', onclick: () => backend.openUrl('https://id.atlassian.com/manage-profile/security/api-tokens') }, 'API 토큰 만들기')),
      ),
    );
    (site.value ? (email.value ? token : email) : site).focus();
  };

  // 2. which projects are floors
  const projects = async () => {
    page(1, '층 고르기', h('p', { class: 'quiet' }, 'Jira에서 프로젝트를 읽는 중입니다.'));
    try {
      if (!d.projects.length) d.projects = await backend.wizardProjects();
    } catch (e) {
      return fail(e);
    }
    const name = h('input', { id: 'wz-name', value: d.name, placeholder: '예: DBA 센터' }) as HTMLInputElement;
    const week = h('select', { id: 'wz-week' }, ...DAYS.map(([v, n]) => h('option', { value: v }, n))) as HTMLSelectElement;
    week.value = d.weekStart;
    const find = h('input', { type: 'search', placeholder: '프로젝트 찾기 (이름 또는 키)', 'aria-label': '프로젝트 찾기' }) as HTMLInputElement;
    const list = h('ul', { class: 'wz-projects' });
    const next = h('button', { class: 'primary' }, '다음') as HTMLButtonElement;
    const draw = () => {
      const q = find.value.trim().toLowerCase();
      list.replaceChildren(
        ...d.projects
          .filter((p) => !q || p.name.toLowerCase().includes(q) || p.key.toLowerCase().includes(q) || d.picked.has(p.key))
          .map((p) => {
            const on = d.picked.has(p.key);
            const box = h('input', { type: 'checkbox', checked: on }) as HTMLInputElement;
            const own = h('input', { type: 'checkbox', checked: !!d.picked.get(p.key), disabled: !on }) as HTMLInputElement;
            box.addEventListener('change', () => (box.checked ? d.picked.set(p.key, !p.serviceDesk) : d.picked.delete(p.key), draw()));
            own.addEventListener('change', () => d.picked.set(p.key, own.checked));
            return h(
              'li',
              { class: on ? 'on' : '' },
              h('label', { class: 'wz-pick' }, box, h('b', {}, p.name), h('span', { class: 'quiet' }, `${p.key}${p.serviceDesk ? ' · 서비스 데스크' : ''}`)),
              h('label', { class: 'wz-own', title: '팀이 이 프로젝트에 티켓을 직접 만듭니다: 송장으로 만들 수 있게 합니다' }, own, ' 직접 만들기'),
            );
          }),
      );
      next.disabled = d.picked.size === 0;
    };
    find.addEventListener('input', draw);
    next.addEventListener('click', async () => {
      d.name = name.value.trim();
      d.weekStart = week.value;
      next.disabled = true;
      const keys = [...d.picked.keys()];
      const keep = new Map(d.floors.map((f) => [f.key, f]));
      const floors: WizardFloor[] = [];
      for (const [i, key] of keys.entries()) {
        next.textContent = `읽는 중 ${i + 1}/${keys.length}`;
        try {
          floors.push(keep.get(key) ?? (await backend.wizardFloor(key)));
        } catch (e) {
          next.textContent = '다음';
          next.disabled = false;
          return fail(`${key}: ${errText(e)}`);
        }
      }
      d.floors = floors;
      d.specs = floors.map((f) => d.specs.find((s) => s.key === f.key) ?? specOf(f, !!d.picked.get(f.key)));
      d.at = 0;
      floor();
    });
    page(
      1,
      '층 고르기',
      h('div', { class: 'wz-two' }, h('div', {}, h('label', { for: 'wz-name' }, '센터 이름'), name), h('div', {}, h('label', { for: 'wz-week' }, '한 주의 시작'), week)),
      h('p', {}, '프로젝트 하나가 층 하나가 됩니다. 팀이 받는 서비스 데스크와, 팀이 직접 만드는 프로젝트를 고르세요.'),
      find,
      list,
      h('div', { class: 'row' }, h('button', { onclick: jira }, '이전'), next),
    );
    draw();
    name.focus();
  };

  // 3. one floor: rooms for the statuses, kinds of ticket, dates
  const floor = () => {
    const f = d.floors[d.at];
    const s = d.specs[d.at];
    const fname = h('input', { id: 'wz-floor', value: s.name }) as HTMLInputElement;
    fname.addEventListener('input', () => (s.name = fname.value));
    const rows = f.statuses.map((st) => {
      const sel = h('select', { 'aria-label': `${st.name} 구역` }, ...ZONES.map(([v, n]) => h('option', { value: v }, n))) as HTMLSelectElement;
      sel.value = s.statusZones[st.id] ?? '';
      sel.addEventListener('change', () => (s.statusZones[st.id] = sel.value));
      return h('tr', {}, h('td', {}, h('b', {}, st.name), h('span', { class: `wz-cat cat-${st.category}` }, CATEGORY[st.category] ?? st.category)), h('td', { class: 'quiet', title: st.types.join(', ') }, `${st.types.length}개 유형`), h('td', {}, sel));
    });
    const types = h(
      'div',
      { class: 'wz-types' },
      ...f.types.map((t) => {
        const box = h('input', { type: 'checkbox', checked: s.types.includes(t) }) as HTMLInputElement;
        box.addEventListener('change', () => (s.types = box.checked ? [...s.types, t].filter((x, i, all) => all.indexOf(x) === i) : s.types.filter((x) => x !== t)));
        return h('label', { class: 'check' }, box, ` ${t}`);
      }),
    );
    const dateOpts = (none: string) => [h('option', { value: '' }, none), ...f.dates.map((x) => h('option', { value: x.id }, `${x.name}${x.kind === 'datetime' ? ' (일시)' : ''}`))];
    const deploy = h('select', { id: 'wz-deploy' }, ...dateOpts('없음')) as HTMLSelectElement;
    deploy.value = s.deployField;
    deploy.addEventListener('change', () => (s.deployField = deploy.value));
    const stale = h('select', { id: 'wz-stale' }, h('option', { value: 'created' }, '만든 날'), ...dateOpts('').slice(1)) as HTMLSelectElement;
    stale.value = s.staleField || 'created';
    stale.addEventListener('change', () => (s.staleField = stale.value));
    const num = (id: string, v: number, set: (n: number) => void) => {
      const el = h('input', { id, type: 'number', min: '0', max: '999', value: String(v) }) as HTMLInputElement;
      el.addEventListener('input', () => set(Math.max(0, Math.round(Number(el.value) || 0))));
      return el;
    };
    const last = d.at === d.floors.length - 1;
    page(
      2,
      `${d.at + 1}/${d.floors.length}층 · ${f.key}`,
      h('label', { for: 'wz-floor' }, '층 이름'),
      fname,
      h('h3', {}, '상태를 어느 구역에 둘까요'),
      h('p', { class: 'quiet' }, 'Jira의 상태 분류와 이름으로 추천해 두었습니다. "빼기"로 둔 상태의 상자는 미분류 선반에 놓입니다.'),
      h('div', { class: 'wz-table' }, h('table', {}, h('tbody', {}, ...rows))),
      h('h3', {}, '보여 줄 유형'),
      types,
      h('h3', {}, '날짜와 묵은 상자'),
      h(
        'div',
        { class: 'wz-two' },
        h('div', {}, h('label', { for: 'wz-deploy' }, '운영 배포 일시 필드'), deploy),
        h('div', {}, h('label', { for: 'wz-stale' }, '작업장 기준 날짜'), stale),
        h('div', {}, h('label', { for: 'wz-review' }, '검토·승인 구역에서 묵는 시간'), h('div', { class: 'wz-unit' }, num('wz-review', s.reviewHours, (n) => (s.reviewHours = n)), '시간')),
        h('div', {}, h('label', { for: 'wz-work' }, '작업장에서 묵는 날'), h('div', { class: 'wz-unit' }, num('wz-work', s.workDays, (n) => (s.workDays = n)), '일')),
      ),
      h('p', { class: 'quiet' }, '0이면 묵은 상자로 세지 않습니다. 배포 일시가 있으면 오늘 배포와 주간 배포 일정판이 나옵니다.'),
      h('div', { class: 'row' }, h('button', { onclick: () => (d.at > 0 ? ((d.at -= 1), floor()) : void projects()) }, '이전'), h('button', { class: 'primary', onclick: () => (last ? void review() : ((d.at += 1), floor())) }, last ? '설정 만들기' : '다음 층')),
    );
  };

  // 4. the file, then save it and start
  const review = async () => {
    try {
      d.text = await backend.wizardBuild({ name: d.name, weekStart: d.weekStart, floors: d.specs });
    } catch (e) {
      return fail(e);
    }
    const save = h('button', { class: 'primary' }, '파일로 저장하고 시작') as HTMLButtonElement;
    save.addEventListener('click', async () => {
      const path = await backend.chooseSaveConfig().catch(() => '');
      if (!path) return;
      save.disabled = true;
      backend.wizardSave(path, d.text).then(done, (e) => ((save.disabled = false), fail(e)));
    });
    page(
      3,
      '설정 확인',
      h('p', {}, '아래 내용으로 설정 파일을 저장하고 바로 시작합니다. 워크플로우 경로, 송장 항목, 승인자 필드는 나중에 이 파일에 더할 수 있습니다(설정 가이드 참고).'),
      h('pre', { class: 'wz-yaml' }, d.text),
      h('div', { class: 'row' }, h('button', { onclick: () => ((d.at = d.floors.length - 1), floor()) }, '이전'), save),
    );
  };

  if (state.signedIn) void projects();
  else jira();
}

/** The first suggestion for a floor. */
function specOf(f: WizardFloor, create: boolean): WizardFloorSpec {
  const dateLike = (re: RegExp) => f.dates.find((x) => re.test(x.name))?.id ?? '';
  const deploy = dateLike(/배포|deploy|release|작업.?완료.?요청|due/i);
  return {
    key: f.key,
    name: f.name || f.key,
    create,
    statusNames: Object.fromEntries(f.statuses.map((s) => [s.id, s.name])),
    statusZones: Object.fromEntries(f.statuses.map((s) => [s.id, s.zone])),
    types: f.types.filter((t) => !/하위|sub-?task/i.test(t)),
    deployField: deploy,
    staleField: deploy || 'created',
    workDays: 5,
    reviewHours: 3,
  };
}
