// The antenna: the MCP servers I registered for the roof garden
// (internal/claude/mcpreg). A server is started or reached the way it is
// written here; its secrets go to the OS keychain and reach an agent only as
// environment variables. Which role may use which server is set in the team
// window.

import type { Backend } from './backend';
import type { MCPServer } from './roofmodel';
import { confirmAction, errText, fill, h } from './ui';

const RISK: Record<string, string> = { read: '읽기', low: '낮음', medium: '중간', high: '높음' };
const tested = (s: MCPServer) => (s.testedAt && Date.parse(s.testedAt) > Date.parse('2000-01-01') ? new Date(s.testedAt) : null);
const lines = (o?: Record<string, string>, sep = '=') => Object.entries(o ?? {}).map(([k, v]) => `${k}${sep}${v}`).join('\n');
const pairs = (text: string, sep: RegExp) => {
  const out: Record<string, string> = {};
  for (const l of text.split('\n')) {
    const m = l.match(sep);
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
};
const blank = (): MCPServer => ({ id: '', name: '', transport: 'stdio', command: '', args: [], env: {}, secrets: [] });

/** Opens the window. */
export async function openMCP(backend: Backend) {
  const dlg = h('dialog', { class: 'confirm roof-teams roof-mcp' }) as HTMLDialogElement;
  document.body.append(dlg);
  let list: MCPServer[] = [];
  let draft: MCPServer | null = null;
  let fresh = false;
  let secrets: Record<string, string> = {}; // new values typed in, by name
  let note = '';
  let busy = false;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  const load = async (keep = '') => {
    list = await backend.roofMCPServers();
    const x = list.find((s) => s.id === keep) ?? (fresh ? null : list[0]);
    if (x) {
      draft = JSON.parse(JSON.stringify(x));
      fresh = false;
    } else if (!fresh) draft = null;
    secrets = {};
  };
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
      h('p', { class: 'rt-cap' }, '서버'),
      ...list.map((s) =>
        h(
          'button',
          { class: `rt-item${draft && !fresh && s.id === draft.id ? ' on' : ''}`, onclick: () => ((draft = JSON.parse(JSON.stringify(s))), (fresh = false), (secrets = {}), (note = ''), draw()) },
          h('b', {}, s.name),
          h('span', { class: `quiet${s.lastError ? ' task-blocked' : ''}` }, s.lastError ? '연결 실패' : tested(s) ? `도구 ${s.tools?.length ?? 0}개` : '시험 전'),
        ),
      ),
      !list.length && !fresh ? h('p', { class: 'quiet small' }, '등록한 서버가 없습니다.') : null,
      fresh ? h('div', { class: 'rt-item on' }, h('b', {}, draft?.name || '새 서버'), h('span', { class: 'quiet' }, '저장 전')) : null,
      h('button', { class: 'rt-add', onclick: () => ((draft = blank()), (fresh = true), (secrets = {}), (note = ''), draw()) }, '＋ 새 서버'),
      h('p', { class: 'quiet small' }, '역할마다 쓸 서버는 팀 게시판(팀 관리)에서 정합니다.'),
    );
    let main: HTMLElement;
    if (!draft) main = h('section', { class: 'rt-main' }, h('p', { class: 'quiet' }, '왼쪽에서 서버를 고르거나 새로 등록하세요.'));
    else {
      const d = draft;
      const field = (label: string, input: HTMLElement) => h('label', { class: 'rt-field' }, h('span', {}, label), input);
      const text = (value: string, set: (v: string) => void, attrs: Record<string, unknown> = {}) => {
        const el = h('input', { type: 'text', ...attrs }) as HTMLInputElement;
        el.value = value;
        el.addEventListener('input', () => set(el.value));
        return el;
      };
      const area = (value: string, set: (v: string) => void, placeholder: string) => {
        const el = h('textarea', { rows: '3', class: 'mono', placeholder }) as HTMLTextAreaElement;
        el.value = value;
        el.addEventListener('input', () => set(el.value));
        return el;
      };
      const kind = h('select', {}, h('option', { value: 'stdio' }, 'stdio · 이 PC에서 실행'), h('option', { value: 'http' }, 'http · 주소로 연결')) as HTMLSelectElement;
      kind.value = d.transport;
      kind.addEventListener('change', () => ((d.transport = kind.value as MCPServer['transport']), draw()));
      const secretRows = (d.secrets ?? []).map((name) => {
        const el = h('input', { type: 'password', placeholder: fresh ? '값' : '저장됨 · 바꿀 때만 적기', autocomplete: 'off', 'aria-label': `${name} 값` }) as HTMLInputElement;
        el.value = secrets[name] ?? '';
        el.addEventListener('input', () => (secrets[name] = el.value));
        return h('div', { class: 'rm-secret' }, h('code', {}, name), el);
      });
      const t = tested(d);
      main = h(
        'section',
        { class: 'rt-main' },
        h('div', { class: 'rt-grid' }, field('이름', text(d.name, (v) => (d.name = v), { maxlength: '40' })), field('ID · 도구 이름 앞에 붙음', text(d.id, (v) => (d.id = v.trim()), { class: 'mono', disabled: !fresh || undefined })), field('연결 방식', kind)),
        d.transport === 'stdio'
          ? h(
              'div',
              {},
              field('명령', text(d.command ?? '', (v) => (d.command = v.trim()), { class: 'mono', placeholder: 'npx' })),
              field('인자 · 한 줄에 하나', area((d.args ?? []).join('\n'), (v) => (d.args = v.split('\n').map((x) => x.trim()).filter(Boolean)), '-y\nsome-mcp-server')),
              field('환경 변수 · 이름=값, 비밀값은 ${이름}', area(lines(d.env), (v) => (d.env = pairs(v, /^([^=]+)=(.*)$/)), 'API_TOKEN=${API_TOKEN}')),
            )
          : h(
              'div',
              {},
              field('URL', text(d.url ?? '', (v) => (d.url = v.trim()), { class: 'mono', placeholder: 'https://…/mcp' })),
              field('헤더 · 이름: 값, 비밀값은 ${이름}', area(lines(d.headers, ': '), (v) => (d.headers = pairs(v, /^([^:]+):(.*)$/)), 'Authorization: Bearer ${API_TOKEN}')),
            ),
        field(
          '비밀값 이름 · 쉼표로 구분 (값은 키체인에 저장)',
          text((d.secrets ?? []).join(', '), (v) => (d.secrets = v.split(',').map((x) => x.trim()).filter(Boolean)), { class: 'mono', placeholder: 'API_TOKEN' }),
        ),
        ...secretRows,
        h('h4', {}, '도구'),
        d.lastError
          ? h('p', { class: 'error' }, d.lastError)
          : !t
            ? h('p', { class: 'quiet' }, '저장한 뒤 "연결 시험"을 누르면 서버가 알려 주는 도구와 위험도를 읽어 옵니다.')
            : h(
                'ul',
                { class: 'roof-list' },
                ...(d.tools ?? []).map((x) => h('li', {}, h('b', {}, x.name), h('span', { class: `quiet${x.risk === 'high' ? ' task-blocked' : ''}` }, `위험도 ${RISK[x.risk] ?? x.risk}${x.description ? ` · ${x.description}` : ''}`))),
              ),
        t ? h('p', { class: 'quiet small' }, `${t.toLocaleString('ko-KR')} 시험 · 위험도 높음은 역할에서 허용해도 항상 승인을 받습니다.`) : null,
      );
    }
    const keyed = (d: MCPServer) => Object.fromEntries(Object.entries(secrets).filter(([k, v]) => v && (d.secrets ?? []).includes(k)));
    fill(
      dlg,
      h('h3', {}, '안테나 · MCP 서버'),
      h('p', { class: 'quiet' }, '에이전트가 쓸 외부 도구를 등록합니다. 비밀값은 설정에 적지 않고 키체인에 둡니다.'),
      h('div', { class: 'rt-body' }, left, main),
      note ? h('p', { class: /했습니다|읽었습니다/.test(note) ? 'quiet' : 'error' }, note) : null,
      h(
        'div',
        { class: 'buttons' },
        draft && !fresh
          ? h('button', {
              class: 'rt-left-btn',
              disabled: busy || undefined,
              onclick: async () => {
                const d = draft!;
                if (!(await confirmAction('서버 지우기', `${d.name}을(를) 지울까요? 이 서버를 쓰는 팀은 팀 게시판에서 그 역할의 MCP를 금지로 바꿔야 시작할 수 있습니다.`, '지우기', true))) return;
                void run(async () => {
                  await backend.roofDeleteMCPServer(d.id);
                  await load();
                  return '지웠습니다.';
                });
              },
            }, '지우기')
          : null,
        draft && !fresh
          ? h('button', {
              disabled: busy || undefined,
              onclick: () =>
                void run(async () => {
                  const out = await backend.roofTestMCPServer(draft!.id).catch(async (e) => {
                    await load(draft!.id);
                    throw e;
                  });
                  await load(out.id);
                  return `연결했습니다 · 도구 ${out.tools?.length ?? 0}개를 읽었습니다.`;
                }),
            }, busy ? '시험하는 중' : '연결 시험')
          : null,
        h('button', { onclick: close }, '닫기'),
        draft
          ? h('button', {
              class: 'primary',
              disabled: busy || undefined,
              onclick: () =>
                void run(async () => {
                  const out = await backend.roofSaveMCPServer(draft!, keyed(draft!));
                  fresh = false;
                  await load(out.id);
                  return '저장했습니다.';
                }),
            }, '저장')
          : null,
      ),
    );
  }

  draw();
  dlg.showModal();
  try {
    await load();
  } catch (e) {
    note = `서버 목록을 읽지 못했습니다: ${errText(e)}`;
  }
  draw();
}
