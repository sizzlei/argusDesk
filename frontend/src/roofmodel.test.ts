import { describe, expect, it } from 'vitest';
import { buildRuns, hivesOf, type Item } from './roofmodel';

let seq = 0;
const it_ = (runId: string, type: string, extra: Partial<Item> = {}): Item => ({ seq: ++seq, id: `e${seq}`, runId, type, actor: 'core', at: new Date(Date.UTC(2026, 11, 4, 10, 0, seq)).toISOString(), ...extra });
const started = (runId: string, title: string, type = 'run.started') =>
  it_(runId, type, { text: title, meta: { lead: 'lead', template: '조사·정리', roles: 'lead,writer', members: [{ id: 'lead', name: '리서처', abbr: '조사' }, { id: 'writer', name: '작성자', abbr: '작성' }] } });

describe('roof hives', () => {
  it('turns a project stream into a hive: bees, flowers, a gate and the budget', () => {
    const items = [
      started('r1', '주간 요약'),
      it_('r1', 'task.planned', { role: 'lead', meta: { code: 'T1', owner: 'lead' }, text: JSON.stringify({ title: '모으기' }) }),
      it_('r1', 'task.planned', { role: 'writer', meta: { code: 'T2', owner: 'writer' }, text: JSON.stringify({ title: '쓰기' }) }),
      it_('r1', 'task.claimed', { role: 'writer', meta: { code: 'T2' } }),
      it_('r1', 'agent.state', { role: 'lead', meta: { to: 'thinking' } }),
      it_('r1', 'gate.requested', { role: 'writer', subject: 'g1', meta: { tool: 'Bash' }, text: JSON.stringify({ command: 'ls -la' }) }),
      it_('r1', 'agent.tokens', { role: 'lead', meta: { in: 100, cache_write: 50, out: 50 } }),
      started('r2', '다음 일', 'run.queued'),
      started('r3', '지난 일'),
      it_('r3', 'run.ended', { meta: { reason: 'done' } }),
    ];
    const { live, queued, done } = hivesOf(buildRuns(items), 1000);
    expect(live).toHaveLength(1);
    expect(queued.map((v) => v.title)).toEqual(['다음 일']);
    expect(done.map((v) => v.title)).toEqual(['지난 일']);
    const h = live[0];
    expect(h.name).toBe('주간 요약');
    expect(h.agents.map((a) => [a.name, a.colour, a.lead, a.state])).toEqual([
      ['리서처', 'navy', true, 'think'],
      ['작성자', 'teal', false, 'wait'], // its approval waits
    ]);
    expect(h.agents[1].task).toBe(1);
    expect(h.tasks.map((t) => t.state)).toEqual(['planned', 'running']);
    expect(h.gate).toMatchObject({ id: 'g1', tool: 'Bash', label: '실행할 명령', body: 'ls -la', by: '작성자' });
    expect(h.budget).toBeCloseTo(0.2);
  });

  it('forgets an approval once decided, and a finished project waits for nobody', () => {
    const items = [
      started('r1', 'x'),
      it_('r1', 'gate.requested', { role: 'lead', subject: 'g1', meta: { tool: 'Write' } }),
      it_('r1', 'gate.decided', { role: 'lead', subject: 'g1', meta: { decision: 'approved' } }),
      started('r2', 'y'),
      it_('r2', 'user.asked', { role: 'lead', subject: 'a1', text: JSON.stringify({ question: '?' }) }),
      it_('r2', 'run.ended', { meta: { reason: 'canceled' } }),
    ];
    const { live, done } = hivesOf(buildRuns(items), 0);
    expect(live[0].gate).toBeUndefined();
    expect(live[0].budget).toBe(0);
    expect(done[0].asksPending).toEqual([]);
  });
});

describe('ticket projects', () => {
  it('keep the ticket, the board result and whether it was posted', () => {
    let n = 0;
    const at = (type: string, extra: Partial<Item> = {}): Item => ({ seq: ++n, id: `x${n}`, runId: 'r1', type, actor: 'a', at: new Date(2026, 11, 5, 9, n).toISOString(), ...extra });
    const items = [
      at('run.started', { text: 'OPS-1 요약', meta: { lead: 'lead', roles: 'lead', ticket: 'OPS-1' } }),
      at('agent.output', { role: 'lead', meta: { role: 'lead', final: true }, text: '마지막 답' }),
    ];
    let [v] = buildRuns(items);
    expect(v.ticket).toBe('OPS-1');
    expect(v.result).toBe('마지막 답');
    items.push(at('message.sent', { role: 'lead', meta: { from: 'lead', to: 'board' }, text: '보드 결과' }), at('run.ended', { meta: { reason: 'done' } }));
    [v] = buildRuns(items);
    expect(v.result).toBe('보드 결과');
    expect(v.posted).toBeFalsy();
    items.push(at('run.handoff', { meta: { ticket: 'OPS-1' } }));
    expect(buildRuns(items)[0].posted).toBe(true);
  });
});

describe('MCP states from the agents', () => {
  it('lists servers an agent could not use', () => {
    const at = (type: string, extra: Partial<Item> = {}): Item => ({ seq: 1, id: 'm', runId: 'r', type, actor: 'a', at: '2026-12-05T00:00:00Z', ...extra });
    const [v] = buildRuns([
      at('run.started', { meta: { roles: 'a,b' } }),
      at('agent.state', { role: 'a', meta: { to: 'thinking', mcp: { notion: 'needs-auth', wiki: 'connected' } } }),
      at('agent.state', { role: 'b', meta: { to: 'thinking', mcp: { notion: 'needs-auth' } } }),
    ]);
    expect(v.mcpIssues).toEqual(['notion · needs-auth']);
  });
});
