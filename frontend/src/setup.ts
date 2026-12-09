// First-run pages. The usual way in is Argus: type its address, sign in there
// in the browser, and the settings and the Jira key come from it. Without
// Argus, a settings file is picked and a Jira API token typed in; what Argus
// shares with the team stays hidden until it is connected (settings › Argus).

import type { Backend } from './backend';
import { SERVER_NEEDS } from './hud';
import type { AppState } from './types';
import { errText, h, openDiagnostics } from './ui';
import { openWizard } from './wizard';

let draft = ''; // a server address typed but not yet confirmed
let waiting = false; // the browser sign-in is under way
let start = false; // the address was just confirmed: go straight to the sign-in
let localWay = false; // "Argus 없이 시작" was chosen
let wizard = false; // the settings wizard is open

/** Shows the page the state calls for; resolves to false when nothing is missing. */
export function renderSetup(state: AppState, backend: Backend, done: (next: AppState) => void): boolean {
  const host = document.getElementById('setup')!;
  if (state.configLoaded && state.signedIn) {
    host.hidden = true;
    host.replaceChildren();
    draft = '';
    return false;
  }
  host.hidden = false;
  const error = h('p', { class: 'error', role: 'alert' });
  const fail = (e: unknown) => (error.textContent = errText(e));
  const again = () => renderSetup(state, backend, done);

  if (state.server || draft) return serverPage(host, state, backend, done, error, fail, again);
  if (wizard) {
    if (!host.querySelector('.wizard'))
      openWizard(host, state, backend, (next) => ((wizard = false), done(next)), () => ((wizard = false), again()));
    return true;
  }
  if (state.local || localWay) return localPage(host, state, backend, done, error, fail, again);

  const address = h('input', { id: 'server', placeholder: 'argus.example.com', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
  const where = h('p', { class: 'quiet' }, 'Argus 주소를 입력하면 브라우저에서 Argus 로그인 화면이 열립니다.');
  // The address is shown in full, as it will be opened, before the browser goes there.
  address.addEventListener('input', () => (where.textContent = address.value.trim() ? `${shown(address.value.trim())} 에 로그인합니다. 주소가 맞는지 확인하세요.` : 'Argus 주소를 입력하면 브라우저에서 Argus 로그인 화면이 열립니다.'));
  host.replaceChildren(
    h(
      'section',
      { class: 'card' },
      h('h1', {}, 'Argus Desk'),
      h('p', {}, 'Argus에 로그인하면 시작합니다. 설정과 Jira 연결은 Argus에 등록된 것을 받아 옵니다.'),
      h(
        'form',
        {
          class: 'inline',
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (!address.value.trim()) return fail('Argus 주소를 입력하세요');
            draft = address.value.trim();
            start = true;
            again();
          },
        },
        h('label', { for: 'server', class: 'sr' }, 'Argus 주소'),
        address,
        h('button', { class: 'primary', type: 'submit' }, 'Argus로 로그인'),
      ),
      where,
      error,
      h('div', { class: 'setup-alt' }, h('p', { class: 'quiet' }, 'Argus가 없다면 설정 파일과 Jira API 토큰으로 시작할 수 있습니다. 휴가 · 팀 캘린더 · 위치 공유 · Argus 알림은 나중에 Argus를 연결하면 나타납니다.'), h('button', { onclick: () => ((localWay = true), again()) }, 'Argus 없이 시작')),
      h('button', { class: 'link', onclick: () => void openDiagnostics(() => backend.diagnostics()) }, '진단 정보 보기'),
    ),
  );
  address.focus();
  return true;
}

/** Without Argus: pick the settings file, then sign in to Jira with an API token. */
function localPage(host: HTMLElement, state: AppState, backend: Backend, done: (next: AppState) => void, error: HTMLElement, fail: (e: unknown) => void, again: () => void): boolean {
  const back = h(
    'button',
    {
      class: 'link',
      onclick: () => {
        localWay = false;
        if (state.local) void backend.forgetConfigFile().then(done, fail);
        else again();
      },
    },
    'Argus로 시작하기',
  );
  const pick = async (btn: HTMLButtonElement) => {
    const path = await backend.chooseConfigFile().catch(() => '');
    if (!path) return;
    btn.disabled = true;
    error.textContent = '';
    backend.useConfigFile(path).then(done, (e) => ((btn.disabled = false), fail(e)));
  };
  const file = (state.configPath || '').split(/[\\/]/).pop() || '';
  if (!state.configLoaded) {
    const choose = h('button', { class: 'primary' }, '설정 파일 고르기') as HTMLButtonElement;
    choose.addEventListener('click', () => void pick(choose));
    host.replaceChildren(
      h(
        'section',
        { class: 'card' },
        h('h1', {}, 'Argus 없이 시작'),
        h('p', {}, '1. 팀의 설정 파일(YAML)을 고릅니다. 층 · 구역 · 상태 · 유형이 들어 있는 파일로, 운영자가 나눠 준 것을 씁니다.'),
        state.configError ? h('pre', { class: 'error' }, state.configError) : null,
        h('div', { class: 'row' }, choose),
        h('div', { class: 'setup-alt' }, h('p', { class: 'quiet' }, '설정 파일이 없다면 마법사가 Jira의 프로젝트와 상태를 읽어 첫 설정을 만들어 드립니다.'), h('button', { onclick: () => ((wizard = true), again()) }, '마법사로 만들기')),
        error,
        back,
      ),
    );
    return true;
  }
  const site = h('input', { id: 'jira-site', value: state.site || '', placeholder: 'example.atlassian.net', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }) as HTMLInputElement;
  const email = h('input', { id: 'jira-email', type: 'email', value: state.email || '', placeholder: 'me@example.com', autocomplete: 'username' }) as HTMLInputElement;
  const token = h('input', { id: 'jira-token', type: 'password', autocomplete: 'current-password' }) as HTMLInputElement;
  const go = h('button', { class: 'primary', type: 'submit' }, '시작') as HTMLButtonElement;
  const change = h('button', { class: 'link', type: 'button' }, '다른 파일 고르기') as HTMLButtonElement;
  change.addEventListener('click', () => void pick(change));
  host.replaceChildren(
    h(
      'section',
      { class: 'card' },
      h('h1', {}, 'Jira에 연결'),
      h('p', { class: 'quiet' }, `설정: ${state.configName || file}${state.configVersion ? ` (${state.configVersion})` : ''} · ${file} `, change),
      h('p', {}, '2. 본인 Jira 계정의 API 토큰을 넣습니다. 토큰은 이 컴퓨터의 자격 증명 저장소(키체인)에만 보관됩니다.'),
      h(
        'form',
        {
          class: 'stack',
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (!email.value.trim() || !token.value.trim()) return fail('이메일과 API 토큰을 입력하세요');
            go.disabled = true;
            error.textContent = '';
            backend.signInJira(site.value, email.value, token.value).then(done, (err) => ((go.disabled = false), fail(err)));
          },
        },
        h('label', { for: 'jira-site' }, 'Jira 주소'),
        site,
        h('label', { for: 'jira-email' }, '이메일'),
        email,
        h('label', { for: 'jira-token' }, 'API 토큰'),
        token,
        h('div', { class: 'row' }, go, h('button', { type: 'button', onclick: () => backend.openUrl('https://id.atlassian.com/manage-profile/security/api-tokens') }, 'API 토큰 만들기')),
      ),
      state.authError ? h('p', { class: 'error' }, state.authError) : null,
      error,
      back,
      h('button', { class: 'link', onclick: () => void openDiagnostics(() => backend.diagnostics()) }, '진단 정보 보기'),
    ),
  );
  (email.value ? token : email).focus();
  return true;
}

/** "argus.example.com" → "https://argus.example.com", as the app will use it. */
const shown = (address: string) => (/^https?:\/\//i.test(address) ? address : `https://${address}`).replace(/\/+$/, '');

/** The pages of the team-server way in: confirm the address, sign in, then whatever the server still needs. */
function serverPage(host: HTMLElement, state: AppState, backend: Backend, done: (next: AppState) => void, error: HTMLElement, fail: (e: unknown) => void, again: () => void): boolean {
  const address = state.server || shown(draft);
  const leave = h(
    'button',
    {
      class: 'link',
      onclick: () => {
        draft = '';
        waiting = false;
        start = false;
        if (state.server) void backend.cancelServerLogin().then(() => backend.forgetServer()).then(done, fail);
        else again();
      },
    },
    '다른 주소로 로그인',
  );
  const retry = (label: string) =>
    h('button', { class: 'primary', onclick: (e: Event) => (((e.target as HTMLButtonElement).disabled = true), void backend.syncServer().then(done, fail)) }, label);
  const page = (title: string, ...body: (Node | string | null)[]) =>
    host.replaceChildren(
      h(
        'section',
        { class: 'card' },
        h('h1', {}, title),
        // The address is shown in full before anything is typed into a sign-in page: a wrong one could be an imitation.
        h('p', { class: 'server-address' }, address),
        ...body,
        error,
        leave,
        h('button', { class: 'link', onclick: () => void openDiagnostics(() => backend.diagnostics()) }, '진단 정보 보기'),
      ),
    );

  const signIn = () => {
    waiting = true;
    error.textContent = '';
    again();
    backend
      .connectServer(address)
      .then(
        (next) => {
          waiting = false;
          draft = '';
          done(next);
        },
        (e) => {
          waiting = false;
          again();
          host.querySelector('.error')!.textContent = errText(e);
        },
      );
  };

  if (start && !waiting) {
    start = false;
    signIn(); // the address was typed on the first page: no second click
    return true;
  }
  if (waiting || state.serverBusy) {
    page(
      '브라우저에서 로그인하는 중',
      h('p', {}, '브라우저에 열린 Argus 로그인 화면에서 로그인을 마치면 자동으로 넘어갑니다.'),
      h('p', { class: 'quiet' }, '브라우저 주소 창의 주소가 위 주소와 같은지 확인하세요. 3분 안에 끝내지 않으면 취소됩니다.'),
      h('button', { onclick: () => void backend.cancelServerLogin() }, '취소'),
    );
    return true;
  }
  const needs = state.server ? state.serverNeeds : 'login';
  if (needs === 'login' || !state.server) {
    page(
      'Argus에 로그인',
      h('p', {}, '이 주소의 Argus에 로그인합니다. 주소가 맞는지 확인하세요.'),
      state.server && state.serverProblem ? h('p', { class: 'error' }, state.serverProblem) : null,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: signIn }, '브라우저에서 로그인'), state.server && state.serverProblem ? h('button', { onclick: () => void backend.syncServer().then(done, fail) }, '다시 시도') : null),
    );
    return true;
  }
  if (needs === 'jira') {
    page(
      'Jira 토큰 등록이 필요합니다',
      h('p', {}, state.authError || SERVER_NEEDS.jira),
      h('p', { class: 'quiet' }, 'Argus 상단 아바타 메뉴 › 나의 ArgusDesk에서 등록합니다. 토큰은 Argus에 암호화되어 보관되고, 이 앱은 로그인한 본인의 것만 받아 옵니다.'),
      h('button', { onclick: () => backend.openUrl(`${address}/desk/my`) }, 'Argus에서 등록하기'),
      retry('등록했습니다. 다시 확인'),
    );
    return true;
  }
  if (needs) {
    page('아직 시작할 수 없습니다', h('p', {}, SERVER_NEEDS[needs] ?? state.serverProblem), retry('다시 확인'));
    return true;
  }
  // Signed in, nothing reported missing: still fetching, or the server cannot be reached.
  page(
    state.serverProblem ? '아직 시작하지 못했습니다' : 'Argus에서 받아 오는 중',
    state.serverProblem ? h('p', { class: 'error' }, state.serverProblem) : h('p', { class: 'quiet' }, '설정과 Jira 연결을 받아 오고 있습니다.'),
    state.configError ? h('pre', { class: 'error' }, state.configError) : null,
    retry('다시 확인'),
  );
  return true;
}
