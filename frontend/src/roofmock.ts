// Made-up multi-agent projects for the prototype: an event stream in the
// core's own format (internal/claude/feed.Item), so the roof is drawn through
// the same model as in the app, and its buttons answer.

import type { ChatSpec, Guide, Item, MCPServer, PendingReq, SkillDetail, RoofSettings, RoofTemplate, ToolGroup } from './roofmodel';
import type { Routine } from './roofchat';

type Member = { id: string; name: string; abbr: string };

const TEMPLATES: (RoofTemplate & { members: Member[] })[] = [
  { id: 'perf-tuning', name: '성능 튜닝', description: '슬로우 쿼리, 인덱스, 실행계획', lead: 'investigator', roles: [], members: [{ id: 'investigator', name: '조사관', abbr: '조사' }, { id: 'executor', name: '실행자', abbr: '실행' }, { id: 'analyst', name: '분석가', abbr: '분석' }] },
  { id: 'research-brief', name: '조사·정리', description: '가벼운 조사와 요약', lead: 'researcher', roles: [], members: [{ id: 'researcher', name: '리서처', abbr: '조사' }, { id: 'writer', name: '작성자', abbr: '작성' }] },
  { id: 'service-dev', name: '서비스 개발', description: '기능 하나를 기획부터 검증까지', lead: 'planner', roles: [], members: [{ id: 'planner', name: '기획자', abbr: '기획' }, { id: 'backend', name: '백엔드', abbr: '백엔' }, { id: 'qa', name: 'QA', abbr: 'QA' }] },
];
for (const t of TEMPLATES) t.roles = t.members.map((m) => ({ ...m, color: '', mission: `${m.name}로서 맡은 일을 합니다.`, model: '', tools: { read: 'allow', write: m.id === t.lead ? 'deny' : 'gate', shell: 'gate', websearch: 'deny', webfetch: 'deny', subagent: 'deny' } }));
for (const t of TEMPLATES) Object.assign(t, { builtin: true, modified: false, version: 1 });
const GROUPS: ToolGroup[] = [
  { key: 'read', label: '파일 읽기', note: 'Read · Glob · Grep', tools: [], noAllow: false },
  { key: 'write', label: '파일 쓰기', note: 'Write · Edit · 작업 폴더 안에서만', tools: [], noAllow: false },
  { key: 'shell', label: '셸 명령', note: 'Bash · 위험', tools: [], noAllow: true },
  { key: 'websearch', label: '웹 검색', note: 'WebSearch', tools: [], noAllow: false },
  { key: 'webfetch', label: '웹 페이지 읽기', note: 'WebFetch', tools: [], noAllow: false },
  { key: 'subagent', label: '하위 에이전트', note: 'Task · 비용 증가', tools: [], noAllow: false },
];
const shipped = JSON.stringify(TEMPLATES.map(({ members: _m, ...t }) => t));

export function roofMock() {
  const items: Item[] = [];
  const listeners: ((it: Item) => void)[] = [];
  let seq = 0;
  let clock = Date.now() - 50 * 60_000;
  const pending = new Map<string, PendingReq>();
  const push = (runId: string, type: string, actor: string, extra: Partial<Item> = {}) => {
    clock = Math.max(clock + 1000, Date.now() - 50 * 60_000 + seq * 15_000);
    const it: Item = { seq: ++seq, id: `e${seq}`, runId, type, actor, at: new Date(Math.min(clock, Date.now())).toISOString(), ...extra };
    items.push(it);
    listeners.forEach((cb) => cb(it));
    return it;
  };
  const start = (runId: string, tplId: string, goal: string, queued = false, ticket = '', guide = '') => {
    const t = TEMPLATES.find((x) => x.id === tplId) ?? TEMPLATES[0];
    push(runId, queued ? 'run.queued' : 'run.started', 'core', {
      text: goal,
      meta: { model: 'sonnet', lead: t.lead, template: t.name, roles: t.members.map((m) => m.id).join(','), members: t.members, ...(ticket ? { ticket } : {}), ...(guide ? { guide } : {}) },
    });
    if (!queued) for (const m of t.members) push(runId, 'agent.state', 'core', { role: m.id, meta: { to: 'thinking' } });
    return t;
  };
  const plan = (runId: string, owner: string, code: string, title: string) => push(runId, 'task.planned', owner, { role: owner, meta: { code, owner }, text: JSON.stringify({ title, done_when: '' }) });
  const say = (runId: string, from: string, to: string, text: string) => push(runId, 'message.sent', from, { role: from, meta: { kind: 'dm', from, to }, text });
  const tokens = (runId: string, role: string, n: number) => push(runId, 'agent.tokens', role, { role, meta: { in: n * 0.6, cache_write: n * 0.3, out: n * 0.1, live: true } });

  // a performance check with an approval waiting
  start('r1', 'perf-tuning', '슬로우 쿼리 점검');
  ['느린 쿼리 상위 10개 모으기', '실행 계획 비교', '스테이지에서 실측', '인덱스 후보 정리', '보고서로 합치기'].forEach((t, i) => plan('r1', ['investigator', 'analyst', 'executor', 'analyst', 'investigator'][i], `T${i + 1}`, t));
  push('r1', 'task.claimed', 'investigator', { role: 'investigator', meta: { code: 'T1' } });
  push('r1', 'task.status', 'investigator', { role: 'investigator', meta: { code: 'T1', to: 'done' }, text: '상위 10개 정리' });
  push('r1', 'task.claimed', 'analyst', { role: 'analyst', meta: { code: 'T2' } });
  push('r1', 'task.claimed', 'executor', { role: 'executor', meta: { code: 'T3' } });
  say('r1', 'investigator', 'analyst', 'T2 맡아 주세요. 상위 3개부터 비교하면 됩니다.');
  say('r1', 'analyst', 'investigator', '두 번째 쿼리는 인덱스를 타지 않습니다.');
  push('r1', 'tool.called', 'analyst', { role: 'analyst', subject: 'c1', meta: { tool: 'Read' } });
  push('r1', 'gate.requested', 'executor', { role: 'executor', subject: 'g1', meta: { tool: 'Bash', risk: 'high' }, text: JSON.stringify({ command: 'mysql -h stage-db -e "EXPLAIN ANALYZE SELECT * FROM sample_order WHERE created_at > NOW() - INTERVAL 1 DAY"' }) });
  pending.set('g1', { id: 'g1', kind: 'gate', runId: 'r1', role: 'executor', tool: 'Bash', risk: 'high', at: new Date().toISOString() });
  tokens('r1', 'investigator', 180_000);
  tokens('r1', 'analyst', 90_000);
  tokens('r1', 'executor', 40_000);
  // a summary whose lead asks a question
  start('r2', 'research-brief', '주간 변경 요약');
  plan('r2', 'researcher', 'T1', '이번 주 DDL 배포 모으기');
  plan('r2', 'researcher', 'T2', '계정 요청 흐름 정리');
  plan('r2', 'writer', 'T3', '요약문 쓰기');
  push('r2', 'task.claimed', 'researcher', { role: 'researcher', meta: { code: 'T1' } });
  push('r2', 'task.status', 'researcher', { role: 'researcher', meta: { code: 'T1', to: 'done' } });
  push('r2', 'task.claimed', 'researcher', { role: 'researcher', meta: { code: 'T2' } });
  push('r2', 'user.asked', 'researcher', { role: 'researcher', subject: 'a1', text: JSON.stringify({ question: '요약 범위를 이번 주로 할까요, 지난 2주로 할까요?', options: ['이번 주', '지난 2주'] }) });
  pending.set('a1', { id: 'a1', kind: 'ask', runId: 'r2', role: 'researcher', at: new Date().toISOString() });
  tokens('r2', 'researcher', 120_000);
  // waiting for a slot, and finished ones
  start('r3', 'perf-tuning', '인덱스 정리 제안', true);
  start('r0', 'research-brief', '지난주 장애 회고 정리');
  plan('r0', 'researcher', 'T1', '장애 타임라인 모으기');
  plan('r0', 'researcher', 'T2', '원인과 조치 정리');
  plan('r0', 'writer', 'T3', '회고 문서 쓰기');
  push('r0', 'task.claimed', 'researcher', { role: 'researcher', meta: { code: 'T1' } });
  push('r0', 'agent.state', 'core', { role: 'researcher', meta: { to: 'tool' } });
  push('r0', 'tool.called', 'researcher', { role: 'researcher', meta: { tool: 'Read' } });
  push('r0', 'tool.called', 'researcher', { role: 'researcher', meta: { tool: 'Grep' } });
  push('r0', 'task.status', 'researcher', { role: 'researcher', meta: { code: 'T1', to: 'done' }, text: '타임라인 14줄' });
  push('r0', 'agent.state', 'core', { role: 'researcher', meta: { to: 'thinking' } });
  push('r0', 'task.claimed', 'researcher', { role: 'researcher', meta: { code: 'T2' } });
  say('r0', 'researcher', 'writer', 'T1 끝났습니다. 타임라인은 notes/timeline.md에 있습니다.');
  push('r0', 'agent.state', 'core', { role: 'writer', meta: { to: 'waiting' } });
  push('r0', 'task.status', 'researcher', { role: 'researcher', meta: { code: 'T2', to: 'done' }, text: '원인: 커넥션 풀 고갈' });
  push('r0', 'task.claimed', 'writer', { role: 'writer', meta: { code: 'T3' } });
  push('r0', 'agent.state', 'core', { role: 'writer', meta: { to: 'tool' } });
  push('r0', 'gate.requested', 'writer', { role: 'writer', subject: 'g0', meta: { tool: 'Write', risk: 'medium' }, text: '{}' });
  push('r0', 'gate.decided', 'user', { role: 'writer', subject: 'g0', meta: { decision: 'approved', by: 'human', tool: 'Write' } });
  push('r0', 'task.status', 'writer', { role: 'writer', meta: { code: 'T3', to: 'done' }, text: '회고 초안 작성' });
  push('r0', 'message.sent', 'researcher', { role: 'researcher', meta: { kind: 'board', from: 'researcher', to: 'board' }, text: '회고 초안을 retro.md로 남겼습니다.' });
  push('r0', 'agent.state', 'core', { role: 'writer', meta: { to: 'done' } });
  push('r0', 'agent.state', 'core', { role: 'researcher', meta: { to: 'done' } });
  push('r0', 'run.ended', 'core', { meta: { reason: 'done' } });
  // a ticket handed over by the cargo lift, finished, its note not put on the ticket yet
  start('r9', 'research-brief', 'REQ-123 오래된 계정 정리', false, 'REQ-123');
  push('r9', 'message.sent', 'researcher', { role: 'researcher', meta: { kind: 'board', from: 'researcher', to: 'board' }, text: '확인한 것\n- 90일 넘게 접속하지 않은 계정 12개 (member_db)\n- 그중 3개는 배치가 쓰는 계정\n\n결론\n- 9개는 잠금 후 30일 뒤 삭제를 제안합니다.\n\n다음에 할 일\n- 배치 계정 3개는 담당 팀에 사용 여부 확인' });
  push('r9', 'run.ended', 'core', { meta: { reason: 'done' } });
  start('r00', 'service-dev', '계정 요청 자동화 초안');
  push('r00', 'run.ended', 'core', { meta: { reason: 'canceled' } });

  // 1:1 chats: one with a few answers, one waiting on an approval
  const chatOpen = (id: string, title: string, dir: string) => push(id, 'chat.started', 'user', { text: title, meta: { dir: dir || `~/.argusdesk/roof/chats/${id}`, scratch: !dir, model: 'sonnet' } });
  const turn = (id: string, q: string) => push(id, 'chat.turn', 'user', { meta: { state: 'start' }, text: q });
  const reply = (id: string, a: string, n = 6000) => {
    push(id, 'agent.output', `ag_${id}`, { role: 'gardener', text: a });
    push(id, 'agent.tokens', `ag_${id}_${seq}`, { role: 'gardener', meta: { in: n * 0.7, out: n * 0.3 } });
    push(id, 'chat.turn', 'system', { meta: { state: 'end', reason: 'done', session: 's1' } });
  };
  chatOpen('chat_1', '로그 정리 도움', '');
  turn('chat_1', 'MySQL 슬로우 로그에서 같은 쿼리를 묶는 방법이 있을까?');
  reply('chat_1', 'pt-query-digest를 쓰면 쿼리를 지문(fingerprint)으로 묶어 횟수와 총 시간을 보여 줍니다.\n\npt-query-digest slow.log > report.txt');
  turn('chat_1', '결과에서 무엇부터 보면 돼?');
  reply('chat_1', '맨 위 Profile 표에서 Response time 비율이 큰 순서로 보세요. 상위 3~5개가 대개 전체 시간의 대부분입니다.');
  push('chat_t', 'chat.started', 'user', { text: 'OPS-207 주문 테이블 인덱스 검토', meta: { dir: '~/.argusdesk/roof/chats/chat_t', scratch: true, model: 'sonnet', ticket: 'OPS-207' } });
  turn('chat_t', 'Jira 티켓 OPS-207\n요약: 주문 테이블 인덱스 검토\n\n[할 일]\n실행 계획을 보고 인덱스 후보와 위험을 정리');
  reply('chat_t', '확인한 것\n- 실행 계획에서 주문일 범위 조건이 풀 스캔으로 풀립니다.\n\n결론\n- (주문일, 상태) 복합 인덱스가 후보입니다. 프로토타입이라 예시 결과입니다.\n\n다음에 할 일\n- 스테이징에서 쓰기 지연 확인');
  chatOpen('chat_2', '점검 스크립트 정리', '/Users/me/work/schema-tools');
  turn('chat_2', 'check.sh의 반복되는 부분을 함수로 묶어 줘');
  push('chat_2', 'tool.called', 'ag_chat_2', { role: 'gardener', meta: { tool: 'Read' } });
  push('chat_2', 'agent.output', 'ag_chat_2', { role: 'gardener', text: '세 군데가 같은 접속 코드를 씁니다. connect 함수로 묶겠습니다.' });
  push('chat_2', 'gate.requested', 'ag_chat_2', { role: 'gardener', subject: 'g2', meta: { tool: 'Edit', risk: 'medium' }, text: JSON.stringify({ file_path: 'check.sh', old_string: 'mysql -h "$HOST" -u "$USER"', new_string: 'connect' }) });
  pending.set('g2', { id: 'g2', kind: 'gate', runId: 'chat_2', role: 'gardener', tool: 'Edit', risk: 'medium', at: new Date().toISOString() });

  // now and then something happens: a state changes, a message goes
  const busy = ['thinking', 'tool', 'thinking', 'waiting'];
  setInterval(() => {
    const live = ['r1', 'r2'].filter((r) => !items.some((x) => x.runId === r && x.type === 'run.ended'));
    const run = live[Math.floor(Math.random() * live.length)];
    if (!run) return;
    const t = TEMPLATES.find((x) => x.name === items.find((i) => i.runId === run && i.type === 'run.started')?.meta?.template) ?? TEMPLATES[0];
    const a = t.members[Math.floor(Math.random() * t.members.length)];
    if (Math.random() < 0.4) {
      const b = t.members.find((m) => m.id !== a.id) ?? a;
      say(run, a.id, b.id, ['확인했습니다.', '결과 올려 두었습니다.', '이 부분 다시 봐 주세요.'][Math.floor(Math.random() * 3)]);
    } else push(run, 'agent.state', 'core', { role: a.id, meta: { to: busy[Math.floor(Math.random() * busy.length)] } });
  }, 7000);

  let next = 4;
  let chats = 2;
  const busy2 = new Map<string, number>();
  const finish = (id: string, text: string) => {
    busy2.delete(id);
    reply(id, text, 3000);
  };
  const routines = new Map<string, Routine>();
  const jobTitle = new Map<string, string>();
  const ran = new Set<string>(); // routines that ran today
  const runRoutine = async (id: string, manual = false) => {
    const r = routines.get(id);
    if (!r) throw new Error('매일 보낼 내용이 없는 대화입니다');
    if (busy2.has(id)) throw new Error('답을 쓰는 중입니다. 끝난 뒤에 보내세요');
    const d = new Date(Date.now() - 86400_000);
    const day = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    const span = `${day(d)}(${'일월화수목금토'[d.getDay()]}) 00:00 ~ 지금`;
    busy2.set(id, 1);
    ran.add(id);
    push(id, 'chat.turn', 'user', { meta: { state: 'start', routine: day(new Date()) }, text: `${manual ? '지금 실행' : `매일 ${r.at} 자동`} · ${span}` });
    setTimeout(() => busy2.has(id) && push(id, 'tool.called', `ag_${id}`, { role: 'gardener', meta: { tool: 'mcp__slack__slack_search_public_and_private' } }), 900);
    setTimeout(() => busy2.has(id) && push(id, 'tool.called', `ag_${id}`, { role: 'gardener', meta: { tool: 'mcp__slack__slack_read_thread' } }), 1800);
    setTimeout(
      () =>
        busy2.has(id) &&
        finish(
          id,
          !/슬랙/.test(jobTitle.get(id) ?? '') ? `## ${jobTitle.get(id)} (예시)\n\n${span}\n\n| 티켓 | 대상 DB | 상태 |\n|---|---|---|\n| REQ-201 | order_db | 승인 완료 |\n| REQ-204 | coupon_db | **승인 대기** |\n\n> 프로토타입이라 실제 Jira는 읽지 않습니다.` : `## ${span} 슬랙 요약 (예시)\n\n### #db-운영\n- 새벽 배치 지연 원인은 **인덱스 누락**으로 확인, 오늘 오전 반영 예정 (홍길동) [원문](https://example.com/archives/C1/p1)\n- 다음 주 화요일 점검 창 확정\n  - 공지는 \`#공지\` 채널에\n\n### 나에게 온 것\n| 어디 | 내용 | 답 |\n|---|---|---|\n| DM · 김철수 | 권한 신청 건 확인 부탁 | 필요 |\n| #dba-요청 | 테이블 용량 문의 2건 | 필요 |\n\n---\n\n**오늘 먼저 볼 것**\n1. 김철수 DM 답하기\n2. 배치 지연 인덱스 반영 확인\n3. 점검 공지 초안\n\n> 프로토타입이라 실제 Slack은 읽지 않습니다.`,
        ),
      3600,
    );
    if (r.save) setTimeout(() => push(id, 'chat.saved', 'system', { meta: { path: `~/Documents/ArgusDesk/${jobTitle.get(id)}/${day(new Date())} 0900 ${jobTitle.get(id)}.md` } }), 3800);
  };
  let settings: RoofSettings = { claudeBin: 'claude', defaultModel: 'sonnet', projectBudget: 800_000, dailyLimit: 5_000_000, gateWaitMinutes: 10, budgetAction: 'stop', maxProjects: 4, maxAgents: 16, notifyGate: true, notifyAsk: true, animation: 'rich', neon: 'off' };
  const servers: MCPServer[] = [
    { id: 'notes-db', name: '노트 DB', transport: 'stdio', command: 'npx', args: ['-y', 'sample-notes-mcp'], env: { NOTES_TOKEN: '${NOTES_TOKEN}' }, secrets: ['NOTES_TOKEN'], tools: [{ name: 'search', readOnly: true, destructive: false, risk: 'read' }, { name: 'append', readOnly: false, destructive: false, risk: 'medium' }], testedAt: new Date(Date.now() - 3 * 3600_000).toISOString() },
    { id: 'wiki', name: '사내 위키(예시)', transport: 'http', url: 'https://wiki.example.com/mcp', headers: { Authorization: 'Bearer ${WIKI_TOKEN}' }, secrets: ['WIKI_TOKEN'], lastError: '연결하지 못했습니다: 401' },
  ];
  const front = (md: string) => {
    const m = md.match(/^---\n([\s\S]*?)\n---/);
    const get = (k: string) => m?.[1].match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1].trim() ?? '';
    return { ok: !!m, title: get('name'), description: get('description') };
  };
  const skill = (name: string, description: string, body: string, others: string[] = [], hours = 30): SkillDetail => ({ name, title: name, description, files: others.length, modified: new Date(Date.now() - hours * 3600_000).toISOString(), content: `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`, others, dir: `~/.claude/skills/${name}` });
  const skills: SkillDetail[] = [
    skill('slow-query-review', '슬로우 쿼리를 볼 때 쓴다. 실행 계획, 인덱스 후보, 재작성안을 정해진 순서로 정리한다.', '# 슬로우 쿼리 검토\n\n1. EXPLAIN 결과에서 type, rows, Extra를 먼저 본다.\n2. 인덱스 후보는 선택도가 높은 컬럼부터.\n3. 결과는 표로 정리한다.\n', ['reference/checklist.md'], 5),
    skill('ddl-precheck', 'DDL 배포 전 점검. 잠금 시간, 테이블 크기, 온라인 변경 가능 여부를 확인한다.', '# DDL 사전 점검\n\n- 테이블 크기와 행 수\n- 온라인 DDL 가능 여부\n', ['scripts/size.sql', 'scripts/locks.sql'], 72),
    { ...skill('old-notes', '', '메모'), content: '머리말 없는 메모', description: '', title: '', problem: 'SKILL.md 앞에 --- 머리말이 없습니다' },
  ];
  const guides: Guide[] = [
    { id: 'guide_1', name: 'DBA 보고 형식', body: '- 결론부터 쓴다.\n- 확인한 수치는 표로 정리한다.\n- 운영 DB에는 읽기 쿼리만 쓴다. 쓰기는 스테이지에서만.', updatedAt: new Date(Date.now() - 2 * 86400_000).toISOString() },
    { id: 'guide_2', name: '변경 요청 검토', body: '- 잠금 시간과 롤백 방법을 반드시 적는다.\n- 배포 창 밖의 작업은 제안하지 않는다.', updatedAt: new Date(Date.now() - 9 * 86400_000).toISOString() },
  ];
  const guideName = (id: string) => guides.find((g) => g.id === id)?.name ?? '';
  const versions = new Map<string, { id: string; at: string; size: number; title: string; body: string }[]>([
    ['slow-query-review', [{ id: 'v1.md', at: new Date(Date.now() - 3 * 86400_000).toISOString(), size: 120, title: '슬로우 쿼리를 볼 때 쓴다.', body: skills[0].content.replace('3. 결과는 표로 정리한다.\n', '').replace('실행 계획, 인덱스 후보, 재작성안을 정해진 순서로 정리한다.', '') }]],
  ]);
  const info = ({ content: _c, others: _o, dir: _d, ...x }: SkillDetail) => x;
  return {
    skills: async () => skills.map(info),
    skill: async (name: string) => {
      const x = skills.find((k) => k.name === name);
      if (!x) throw new Error(`스킬 ${name}가 없습니다`);
      return { ...x };
    },
    skillVersions: async (name: string) => (versions.get(name) ?? []).map(({ body: _b, ...v }) => v),
    skillVersion: async (name: string, id: string) => {
      const v = versions.get(name)?.find((x) => x.id === id);
      if (!v) throw new Error('없는 판입니다');
      return v.body;
    },
    saveSkill: async (name: string, content: string) => {
      const x = skills.find((k) => k.name === name);
      if (!x) throw new Error(`스킬 ${name}가 없습니다`);
      if (x.content !== content) versions.set(name, [{ id: `${Date.now()}.md`, at: new Date().toISOString(), size: x.content.length, title: x.description, body: x.content }, ...(versions.get(name) ?? [])].slice(0, 30));
      const f = front(content);
      if (!f.ok) throw new Error('맨 앞에 --- 로 둘러싼 머리말(name, description)이 있어야 합니다');
      if (!f.title) throw new Error('머리말에 name이 있어야 합니다');
      if (!f.description) throw new Error('머리말에 description이 있어야 합니다. Claude는 이 설명을 보고 스킬을 쓸지 정합니다');
      Object.assign(x, { content, title: f.title, description: f.description, problem: undefined, modified: new Date().toISOString() });
      return { ...x };
    },
    newSkill: async (name: string, description: string) => {
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw new Error(`스킬 이름 "${name}"는 영문 소문자·숫자·-로 된 64자 이내여야 합니다`);
      if (!description.trim()) throw new Error('언제 쓰는 스킬인지 설명을 적어 주세요');
      if (skills.some((k) => k.name === name)) throw new Error(`스킬 ${name}가 이미 있습니다`);
      const x = skill(name, description.trim(), `# ${name}\n\n## 할 일\n\n1. \n`, [], 0);
      skills.push(x);
      skills.sort((a, b) => a.name.localeCompare(b.name));
      return { ...x };
    },
    importSkill: async (replace: boolean) => {
      const i = skills.findIndex((k) => k.name === 'query-checklist');
      if (i >= 0 && !replace) throw new Error('exists: 같은 이름의 스킬이 이미 있습니다: query-checklist');
      if (i >= 0) skills.splice(i, 1);
      const x = skill('query-checklist', '쿼리 리뷰 요청을 받을 때 쓰는 점검표.', '# 쿼리 점검표\n', ['checklist.md'], 0);
      skills.push(x);
      skills.sort((a, b) => a.name.localeCompare(b.name));
      return { ...x };
    },
    removeSkill: async (name: string) => void skills.splice(skills.findIndex((k) => k.name === name), 1),
    history: async () => items.slice(),
    on: (cb: (it: Item) => void) => void listeners.push(cb),
    pending: async () => [...pending.values()],
    templates: async () => JSON.parse(JSON.stringify(TEMPLATES.map(({ members: _m, ...t }) => t))) as RoofTemplate[],
    toolGroups: async () => GROUPS,
    saveTemplate: async (t: RoofTemplate) => {
      const i = TEMPLATES.findIndex((x) => x.id === t.id);
      const base = (JSON.parse(shipped) as RoofTemplate[]).find((x) => x.id === t.id);
      const next = { ...JSON.parse(JSON.stringify(t)), builtin: !!base, modified: !!base, version: (t.version ?? 0) + 1, members: t.roles.map((r) => ({ id: r.id, name: r.name, abbr: r.abbr })) };
      if (i >= 0) TEMPLATES[i] = next;
      else TEMPLATES.push(next);
      return next as RoofTemplate;
    },
    deleteTemplate: async (id: string) => {
      const i = TEMPLATES.findIndex((x) => x.id === id);
      const base = (JSON.parse(shipped) as RoofTemplate[]).find((x) => x.id === id);
      if (i < 0) return;
      if (base) TEMPLATES[i] = { ...base, members: base.roles.map((r) => ({ id: r.id, name: r.name, abbr: r.abbr })) } as (typeof TEMPLATES)[number];
      else TEMPLATES.splice(i, 1);
    },
    settings: async (): Promise<RoofSettings> => ({ ...settings }),
    saveSettings: async (st: RoofSettings) => {
      if (st.maxAgents < 1 || st.maxProjects < 1) throw new Error('동시 실행 한도는 1 이상이어야 합니다');
      settings = { ...st };
      return { ...settings };
    },
    guides: async () => JSON.parse(JSON.stringify(guides)) as Guide[],
    saveGuide: async (g: Guide) => {
      if (!g.name.trim() || g.name.length > 40) throw new Error('지침 이름은 1~40자입니다');
      if (!g.body.trim()) throw new Error('지침 내용을 적어 주세요');
      if (guides.some((x) => x.name === g.name.trim() && x.id !== g.id)) throw new Error(`"${g.name}" 지침이 이미 있습니다`);
      const next = { ...g, name: g.name.trim(), body: g.body.trim(), id: g.id || `guide_${guides.length + 1}`, updatedAt: new Date().toISOString() };
      const i = guides.findIndex((x) => x.id === next.id);
      if (i >= 0) guides[i] = next;
      else guides.push(next);
      guides.sort((a, b) => a.name.localeCompare(b.name));
      return { ...next };
    },
    deleteGuide: async (id: string) => void guides.splice(guides.findIndex((x) => x.id === id), 1),
    chatOpen: async (sp: ChatSpec) => {
      const id = `chat_${++chats}`;
      const gone = sp.skills.filter((n) => !skills.some((k) => k.name === n));
      if (sp.onlySkills && gone.length) throw new Error(`스킬 ${gone[0]}를 자료실에서 찾을 수 없습니다`);
      const lost = sp.mcp.find((m) => !servers.some((x) => x.id === m));
      if (lost) throw new Error(`MCP 서버 "${lost}"가 통신 랙에 없습니다. 먼저 등록하세요`);
      if (sp.routine && !/^([01]\d|2[0-3]):[0-5]\d$/.test(sp.routine.at)) throw new Error('시각은 09:00처럼 적어 주세요');
      const g = sp.guide;
      push(id, 'chat.started', 'user', { text: sp.title || '새 대화', meta: { dir: sp.dir || `~/.argusdesk/roof/chats/${id}`, scratch: !sp.dir, model: sp.model || settings.defaultModel, ...(sp.onlySkills ? { onlySkills: true, skills: sp.skills } : {}), ...(g ? { guideId: g, guide: guideName(g) } : {}), ...(sp.mcp.length ? { mcp: sp.mcp } : {}), ...(sp.kind ? { kind: sp.kind } : {}), ...(sp.readOnly ? { readOnly: true } : sp.auto ? { auto: true } : {}), ...(sp.ticket ? { ticket: sp.ticket } : {}) } });
      if (sp.routine) {
        routines.set(id, sp.routine);
        jobTitle.set(id, sp.title || '반복 작업');
        push(id, 'chat.routine', 'user', { meta: { at: sp.routine.at, ...(sp.routine.days?.length ? { days: sp.routine.days } : {}), ...(sp.routine.save ? { save: true, saveDir: sp.routine.saveDir ?? '' } : {}) }, text: sp.routine.prompt });
        const [hh, mm] = sp.routine.at.split(':').map(Number);
        const now = new Date();
        if (now.getHours() * 60 + now.getMinutes() >= hh * 60 + mm && (!sp.routine.days?.length || sp.routine.days.includes(now.getDay()))) setTimeout(() => !ran.has(id) && void runRoutine(id).catch(() => {}), 1500); // today's, at the first look
      }
      return id;
    },
    chatRoutine: async (id: string, r: Routine | null) => {
      if (r && !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.at)) throw new Error('시각은 09:00처럼 적어 주세요');
      if (r) routines.set(id, r);
      else routines.delete(id);
      push(id, 'chat.routine', 'user', r ? { meta: { at: r.at, ...(r.save ? { save: true, saveDir: r.saveDir ?? '' } : {}) }, text: r.prompt } : { meta: { off: true } });
    },
    chatRun: (id: string) => runRoutine(id, true),
    chatSend: async (id: string, text: string) => {
      if (busy2.has(id)) throw new Error('답을 쓰는 중입니다. 끝난 뒤에 보내세요');
      turn(id, text);
      busy2.set(id, 1);
      setTimeout(() => busy2.has(id) && push(id, 'tool.called', `ag_${id}`, { role: 'gardener', meta: { tool: 'Read' } }), 1200);
      if (/만들|고쳐|써 줘|저장/.test(text)) {
        setTimeout(() => {
          if (!busy2.has(id)) return;
          const g = `g${++seq}`;
          push(id, 'gate.requested', `ag_${id}`, { role: 'gardener', subject: g, meta: { tool: 'Write', risk: 'medium' }, text: JSON.stringify({ file_path: 'notes.md', content: '# 메모\n\n- 오늘 할 일 정리\n' }) });
          pending.set(g, { id: g, kind: 'gate', runId: id, role: 'gardener', tool: 'Write', risk: 'medium', at: new Date().toISOString() });
        }, 2400);
      } else setTimeout(() => busy2.has(id) && finish(id, `"${text.slice(0, 20)}"에 대한 예시 답입니다. 프로토타입이라 실제 Claude는 부르지 않습니다.`), 3200);
    },
    chatStop: async (id: string) => {
      if (!busy2.has(id)) throw new Error('답을 쓰는 중이 아닙니다');
      busy2.delete(id);
      for (const [k, p] of pending) if (p.runId === id) pending.delete(k);
      push(id, 'chat.turn', 'system', { meta: { state: 'end', reason: 'canceled' } });
    },
    chatEnd: async (id: string) => {
      busy2.delete(id);
      push(id, 'chat.ended', 'user');
    },
    mcpList: async () => JSON.parse(JSON.stringify(servers)) as MCPServer[],
    mcpSave: async (srv: MCPServer) => {
      if (!/^[a-z][a-z0-9-]{1,30}$/.test(srv.id)) throw new Error(`서버 ID "${srv.id}"는 영문 소문자로 시작하는 2~31자(영문 소문자·숫자·-)여야 합니다`);
      if (!srv.name.trim()) throw new Error('이름을 적어 주세요');
      const i = servers.findIndex((x) => x.id === srv.id);
      const next = { ...srv, tools: i >= 0 ? servers[i].tools : [], testedAt: i >= 0 ? servers[i].testedAt : undefined };
      if (i >= 0) servers[i] = next;
      else servers.push(next);
      return next;
    },
    mcpDelete: async (id: string) => void servers.splice(servers.findIndex((x) => x.id === id), 1),
    mcpLogin: async (id: string) => {
      const x = servers.find((s) => s.id === id);
      if (!x) throw new Error('등록되지 않은 서버입니다');
      await new Promise((r) => setTimeout(r, 1200));
      (x as MCPServer & { signedIn?: boolean }).signedIn = true;
      if (x.url === 'https://mcp.slack.com/mcp') x.auth = 'connector'; // Slack takes no sign-in from Claude Code: the claude.ai connector
      Object.assign(x, { testedAt: new Date().toISOString(), lastError: undefined, tools: [] });
      return { ...x };
    },
    mcpTest: async (id: string) => {
      const x = servers.find((s) => s.id === id);
      if (!x) throw new Error('등록되지 않은 서버입니다');
      if (x.auth === 'oauth') {
        await new Promise((r) => setTimeout(r, 400));
        const ok = (x as MCPServer & { signedIn?: boolean }).signedIn;
        Object.assign(x, { testedAt: new Date().toISOString(), lastError: ok ? undefined : '로그인이 필요합니다: ! Needs authentication', tools: [] });
        if (!ok) throw new Error(x.lastError);
        return { ...x };
      }
      await new Promise((r) => setTimeout(r, 600));
      x.tools = [{ name: 'lookup', readOnly: true, destructive: false, risk: 'read' }, { name: 'update', readOnly: false, destructive: true, risk: 'high' }];
      x.testedAt = new Date().toISOString();
      x.lastError = undefined;
      return { ...x };
    },
    start: async (template: string, goal: string, guide: string) => {
      const id = `r${++next}`;
      const t = start(id, template, goal, false, '', guideName(guide));
      plan(id, t.lead, 'T1', '목표를 나누기');
      return id;
    },
    startTicket: async (template: string, ticket: string, title: string, _goal: string, guide: string) => {
      const id = `r${++next}`;
      const t = start(id, template, title, false, ticket, guideName(guide));
      plan(id, t.lead, 'T1', '티켓 내용 파악');
      setTimeout(() => {
        push(id, 'message.sent', t.lead, { role: t.lead, meta: { kind: 'board', from: t.lead, to: 'board' }, text: `확인한 것\n- ${ticket}의 설명과 필드\n\n결론\n- 프로토타입이라 예시 결과입니다.\n\n다음에 할 일\n- 실제 앱에서 확인` });
        push(id, 'run.ended', 'core', { meta: { reason: 'done' } });
      }, 6000);
      return id;
    },
    markHandoff: async (run: string, ticket: string) => void push(run, 'run.handoff', 'user', { meta: { ticket } }),
    stop: async (run: string) => void push(run, 'run.ended', 'core', { meta: { reason: 'canceled' } }),
    decide: async (gate: string, approve: boolean, note: string, _always = false) => {
      const p = pending.get(gate);
      if (!p) throw new Error('이미 처리됐거나 기다리는 요청이 아닙니다');
      pending.delete(gate);
      push(p.runId, 'gate.decided', 'user', { role: p.role, subject: gate, meta: { decision: approve ? 'approved' : 'denied', by: 'human' }, text: note });
      if (p.runId.startsWith('chat_')) {
        busy2.set(p.runId, 1);
        setTimeout(() => finish(p.runId, approve ? '파일을 고쳤습니다.' : '고치지 않았습니다. 다른 방법을 알려 주시면 그렇게 하겠습니다.'), 1500);
        return;
      }
      push(p.runId, 'agent.state', 'core', { role: p.role, meta: { to: approve ? 'tool' : 'thinking' } });
    },
    answer: async (ask: string, text: string) => {
      const p = pending.get(ask);
      if (!p) throw new Error('이미 처리됐거나 기다리는 요청이 아닙니다');
      pending.delete(ask);
      push(p.runId, 'user.answered', 'user', { role: p.role, subject: ask, text });
    },
    send: async (run: string, to: string, text: string) => say(run, 'user', to, text).id,
  };
}
