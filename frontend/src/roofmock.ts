// Made-up multi-agent projects for the prototype: an event stream in the
// core's own format (internal/claude/feed.Item), so the roof is drawn through
// the same model as in the app, and its buttons answer.

import type { Item, PendingReq, RoofSettings, RoofTemplate, ToolGroup } from './roofmodel';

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
  const start = (runId: string, tplId: string, goal: string, queued = false) => {
    const t = TEMPLATES.find((x) => x.id === tplId) ?? TEMPLATES[0];
    push(runId, queued ? 'run.queued' : 'run.started', 'core', {
      text: goal,
      meta: { model: 'sonnet', lead: t.lead, template: t.name, roles: t.members.map((m) => m.id).join(','), members: t.members },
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
  push('r0', 'run.ended', 'core', { meta: { reason: 'done' } });
  start('r00', 'service-dev', '계정 요청 자동화 초안');
  push('r00', 'run.ended', 'core', { meta: { reason: 'canceled' } });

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
  return {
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
    settings: async (): Promise<RoofSettings> => ({ claudeBin: 'claude', defaultModel: 'sonnet', projectBudget: 800_000, dailyLimit: 5_000_000, gateWaitMinutes: 10, budgetAction: 'stop', maxProjects: 4, maxAgents: 16, notifyGate: true, notifyAsk: true, animation: 'rich', neon: 'off' }),
    start: async (template: string, goal: string) => {
      const id = `r${++next}`;
      const t = start(id, template, goal);
      plan(id, t.lead, 'T1', '목표를 나누기');
      return id;
    },
    stop: async (run: string) => void push(run, 'run.ended', 'core', { meta: { reason: 'canceled' } }),
    decide: async (gate: string, approve: boolean, note: string) => {
      const p = pending.get(gate);
      if (!p) throw new Error('이미 처리됐거나 기다리는 요청이 아닙니다');
      pending.delete(gate);
      push(p.runId, 'gate.decided', 'user', { role: p.role, subject: gate, meta: { decision: approve ? 'approved' : 'denied', by: 'human' }, text: note });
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
