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

/** Servers many teams use, ready to fill in. Addresses as of 2026-12; change them if a vendor moves. */
export const PRESETS: { label: string; note: string; server: MCPServer }[] = [
  { label: 'Atlassian (Jira · Confluence)', note: 'OAuth 로그인', server: { id: 'atlassian', name: 'Atlassian', transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', auth: 'oauth' } },
  { label: 'Slack', note: 'OAuth 로그인', server: { id: 'slack', name: 'Slack', transport: 'http', url: 'https://mcp.slack.com/mcp', auth: 'oauth' } },
  { label: 'GitHub', note: '개인 액세스 토큰(PAT)', server: { id: 'github', name: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' }, secrets: ['GITHUB_TOKEN'] } },
  { label: 'Notion', note: 'OAuth 로그인', server: { id: 'notion', name: 'Notion', transport: 'http', url: 'https://mcp.notion.com/mcp', auth: 'oauth' } },
  { label: 'Linear', note: 'OAuth 로그인', server: { id: 'linear', name: 'Linear', transport: 'http', url: 'https://mcp.linear.app/mcp', auth: 'oauth' } },
  { label: 'Sentry', note: 'OAuth 로그인', server: { id: 'sentry', name: 'Sentry', transport: 'http', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth' } },
  // AWS Labs servers run on this PC with uvx (Python uv) and the AWS profile of this PC
  { label: 'AWS CloudWatch (지표·로그)', note: 'uvx · 이 PC의 AWS 프로필', server: { id: 'aws-cloudwatch', name: 'AWS CloudWatch', transport: 'stdio', command: 'uvx', args: ['awslabs.cloudwatch-mcp-server@latest'], env: { AWS_PROFILE: 'default', AWS_REGION: 'ap-northeast-2', FASTMCP_LOG_LEVEL: 'ERROR' } } },
  { label: 'AWS 문서', note: 'uvx · 공개 문서 검색', server: { id: 'aws-docs', name: 'AWS 문서', transport: 'stdio', command: 'uvx', args: ['awslabs.aws-documentation-mcp-server@latest'], env: { FASTMCP_LOG_LEVEL: 'ERROR' } } },
  { label: 'Aurora·RDS MySQL (읽기 전용)', note: 'uvx · 인자의 ARN을 채우세요', server: { id: 'aws-mysql', name: 'Aurora MySQL', transport: 'stdio', command: 'uvx', args: ['awslabs.mysql-mcp-server@latest', '--resource_arn', '클러스터 ARN', '--secret_arn', '시크릿 ARN', '--database', 'DB 이름', '--region', 'ap-northeast-2', '--readonly', 'True'], env: { AWS_PROFILE: 'default', FASTMCP_LOG_LEVEL: 'ERROR' } } },
  { label: 'Aurora·RDS PostgreSQL (읽기 전용)', note: 'uvx · 인자의 ARN을 채우세요', server: { id: 'aws-postgres', name: 'Aurora PostgreSQL', transport: 'stdio', command: 'uvx', args: ['awslabs.postgres-mcp-server@latest', '--resource_arn', '클러스터 ARN', '--secret_arn', '시크릿 ARN', '--database', 'DB 이름', '--region', 'ap-northeast-2', '--readonly', 'True'], env: { AWS_PROFILE: 'default', FASTMCP_LOG_LEVEL: 'ERROR' } } },
  { label: 'Grafana', note: 'mcp-grafana · 서비스 계정 토큰', server: { id: 'grafana', name: 'Grafana', transport: 'stdio', command: 'mcp-grafana', args: [], env: { GRAFANA_URL: 'https://grafana 주소', GRAFANA_SERVICE_ACCOUNT_TOKEN: '${GRAFANA_SERVICE_ACCOUNT_TOKEN}' }, secrets: ['GRAFANA_SERVICE_ACCOUNT_TOKEN'] } },
];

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
          h('span', { class: `quiet${s.lastError ? ' task-blocked' : ''}` }, s.auth === 'oauth' || s.auth === 'connector' ? `${s.lastError ? (s.auth === 'oauth' ? '로그인 필요' : '연결 필요') : tested(s) ? '연결됨' : '확인 전'} · ${s.auth === 'oauth' ? 'OAuth' : 'claude.ai 커넥터'}` : s.lastError ? '연결 실패' : tested(s) ? `도구 ${s.tools?.length ?? 0}개` : '시험 전'),
        ),
      ),
      !list.length && !fresh ? h('p', { class: 'quiet small' }, '등록한 서버가 없습니다.') : null,
      fresh ? h('div', { class: 'rt-item on' }, h('b', {}, draft?.name || '새 서버'), h('span', { class: 'quiet' }, '저장 전')) : null,
      h('button', { class: 'rt-add', onclick: () => ((draft = blank()), (fresh = true), (secrets = {}), (note = ''), draw()) }, '＋ 새 서버'),
      (() => {
        const sel = h('select', { class: 'rm-preset', 'aria-label': '프리셋에서 추가' }, h('option', { value: '' }, '＋ 프리셋에서…'), ...PRESETS.map((p, i) => h('option', { value: String(i) }, `${p.label} · ${p.note}`))) as HTMLSelectElement;
        sel.addEventListener('change', () => {
          const p = PRESETS[Number(sel.value)];
          if (!p) return;
          let id = p.server.id;
          for (let n = 2; list.some((x) => x.id === id); n++) id = `${p.server.id}-${n}`;
          draft = { ...JSON.parse(JSON.stringify(p.server)), id };
          fresh = true;
          secrets = {};
          note = p.server.auth === 'oauth' ? '저장한 뒤 "로그인"을 누르면 브라우저에서 로그인합니다. claude.ai에 이미 연결한 서비스면 그 연결을 씁니다.' : p.server.transport === 'stdio' ? '인자와 환경 변수의 빈칸(ARN, 주소, 프로필)을 채우고 저장한 뒤 "연결 시험"을 누르세요. 이 PC에 uvx(또는 그 명령)가 있어야 합니다.' : '토큰을 적고 저장하세요.';
          draw();
        });
        return sel;
      })(),
      h('p', { class: 'quiet small' }, '역할마다 쓸 서버는 조직도(팀 관리)에서 정합니다.'),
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
      kind.addEventListener('change', () => {
        d.transport = kind.value as MCPServer['transport'];
        if (d.transport !== 'http') d.auth = '';
        draw();
      });
      const auth = h('select', {}, h('option', { value: '' }, '토큰 · 헤더에 비밀값'), h('option', { value: 'oauth' }, 'OAuth 로그인 · 브라우저에서'), h('option', { value: 'connector' }, 'claude.ai 커넥터 · Claude 계정에 연결된 것')) as HTMLSelectElement;
      auth.value = d.auth ?? '';
      auth.addEventListener('change', () => {
        d.auth = auth.value as MCPServer['auth'];
        if (d.auth === 'oauth' || d.auth === 'connector') {
          d.headers = {};
          d.secrets = [];
        }
        draw();
      });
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
              field('인증', auth),
              d.auth === 'connector'
                ? h('p', { class: 'quiet small' }, 'claude.ai 설정 > 커넥터에서 연결한 서버를 씁니다. 로그인은 Claude 계정에 있고, 터미널 claude가 같은 계정으로 로그인되어 있으면 에이전트가 그대로 씁니다. 이 서버를 쓰는 대화·역할은 다른 MCP 서버를 쓰지 못하게 막습니다.')
                : d.auth === 'oauth'
                ? h('p', { class: 'quiet small' }, '로그인은 브라우저에서 하고, 그 정보는 이 PC의 Claude Code가 보관합니다(앱은 토큰을 보지 않습니다). 로그인하면 이 서버가 터미널의 Claude Code에도 같은 이름으로 추가되고, 에이전트는 그 로그인으로 연결됩니다. 로그인 창이 뜨지 않으면 브라우저를 확인하세요. 로그인이 풀려 연결하지 못하면 프로젝트 창에 알려 드립니다.')
                : field('헤더 · 이름: 값, 비밀값은 ${이름}', area(lines(d.headers, ': '), (v) => (d.headers = pairs(v, /^([^:]+):(.*)$/)), 'Authorization: Bearer ${API_TOKEN}')),
            ),
        d.auth === 'oauth' || d.auth === 'connector'
          ? null
          : field(
              '비밀값 이름 · 쉼표로 구분 (값은 키체인에 저장)',
              text((d.secrets ?? []).join(', '), (v) => (d.secrets = v.split(',').map((x) => x.trim()).filter(Boolean)), { class: 'mono', placeholder: 'API_TOKEN' }),
            ),
        ...(d.auth === 'oauth' || d.auth === 'connector' ? [] : secretRows),
        h('h4', {}, d.auth === 'oauth' || d.auth === 'connector' ? '상태' : '도구'),
        d.auth === 'oauth' || d.auth === 'connector'
          ? h('p', { class: d.lastError ? 'error' : 'quiet small' }, d.lastError ? d.lastError : t ? '연결됨. 도구 목록은 Claude Code가 가지고 있어서, 역할에서 허용하면 이름이 읽기인 도구(search · list · get · read 등)만 묻지 않고 나머지는 승인을 받습니다.' : d.auth === 'oauth' ? '저장한 뒤 로그인하세요.' : '저장한 뒤 "연결 시험"을 누르세요.')
          : d.lastError
          ? h('p', { class: 'error' }, d.lastError)
          : !t
            ? h('p', { class: 'quiet' }, '저장한 뒤 "연결 시험"을 누르면 서버가 알려 주는 도구와 위험도를 읽어 옵니다.')
            : h(
                'ul',
                { class: 'roof-list' },
                ...(d.tools ?? []).map((x) => h('li', {}, h('b', {}, x.name), h('span', { class: `quiet rl-name${x.risk === 'high' ? ' task-blocked' : ''}`, title: x.description ?? '' }, `위험도 ${RISK[x.risk] ?? x.risk}${x.description ? ` · ${x.description}` : ''}`))),
              ),
        t ? h('p', { class: 'quiet small' }, `${t.toLocaleString('ko-KR')} 확인${d.auth === 'oauth' || d.auth === 'connector' ? '' : ' · 위험도 높음은 역할에서 허용해도 항상 승인을 받습니다.'}`) : null,
      );
    }
    const keyed = (d: MCPServer) => Object.fromEntries(Object.entries(secrets).filter(([k, v]) => v && (d.secrets ?? []).includes(k)));
    fill(
      dlg,
      h('h3', {}, '통신 랙 · MCP 서버'),
      h('p', { class: 'quiet' }, '에이전트가 쓸 외부 도구를 등록합니다. 비밀값은 설정에 적지 않고 키체인에 둡니다.'),
      h('div', { class: 'rt-body' }, left, main),
      note ? h('p', { class: /했습니다|읽었습니다|있습니다|세요|바꿨습니다|씁니다/.test(note) ? 'quiet' : 'error' }, note) : null,
      h(
        'div',
        { class: 'buttons' },
        draft && !fresh
          ? h('button', {
              class: 'rt-left-btn',
              disabled: busy || undefined,
              onclick: async () => {
                const d = draft!;
                if (!(await confirmAction('서버 지우기', `${d.name}을(를) 지울까요? 이 서버를 쓰는 팀은 조직도에서 그 역할의 MCP를 금지로 바꿔야 시작할 수 있습니다.`, '지우기', true))) return;
                void run(async () => {
                  await backend.roofDeleteMCPServer(d.id);
                  await load();
                  return '지웠습니다.';
                });
              },
            }, '지우기')
          : null,
        draft && !fresh && draft.auth === 'oauth'
          ? h('button', {
              disabled: busy || undefined,
              onclick: () =>
                void run(async () => {
                  note = '브라우저에서 로그인을 마쳐 주세요 (5분 안)…';
                  draw();
                  const out = await backend.roofLoginMCPServer(draft!.id).catch(async (e) => {
                    await load(draft!.id);
                    throw e;
                  });
                  await load(out.id);
                  return out.auth === 'connector' ? 'Slack처럼 Claude 계정의 커넥터로 연결된 서버라 그것을 쓰도록 바꿨습니다.' : '로그인했습니다.';
                }),
            }, busy ? '기다리는 중' : '로그인')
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
                  return out.auth === 'oauth' || out.auth === 'connector' ? '연결되어 있습니다.' : `연결했습니다 · 도구 ${out.tools?.length ?? 0}개를 읽었습니다.`;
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
