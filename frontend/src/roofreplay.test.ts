import { describe, expect, it } from 'vitest';
import { logLine } from './roofreplay';
import type { Item } from './roofmodel';

const at = (type: string, extra: Partial<Item> = {}): Item => ({ seq: 1, id: 'e', runId: 'r', type, actor: 'a', at: '2026-12-05T00:00:00Z', ...extra });
const name = (r: string) => ({ lead: '리드', w: '작성자', user: '나' })[r] ?? r;

describe('logLine', () => {
  it('says what happened in a line', () => {
    expect(logLine(at('message.sent', { role: 'lead', meta: { from: 'lead', to: 'w' }, text: '첫 줄\n둘째' }), name)).toBe('리드 → 작성자: 첫 줄');
    expect(logLine(at('message.sent', { meta: { from: 'lead', to: 'board' }, text: '결과' }), name)).toBe('리드 → 보드: 결과');
    expect(logLine(at('task.planned', { meta: { code: 'T1', owner: 'w' }, text: '{"title":"쓰기"}' }), name)).toBe('T1 계획 · 작성자: 쓰기');
    expect(logLine(at('task.status', { role: 'w', meta: { code: 'T1', to: 'blocked' }, text: '막힘 이유' }), name)).toBe('T1 막힘 · 작성자: 막힘 이유');
    expect(logLine(at('gate.decided', { meta: { decision: 'denied', by: 'policy', tool: 'mcp__x__y' } }), name)).toBe('반려 (자동) · x__y');
    expect(logLine(at('run.ended', { meta: { reason: 'done' } }), name)).toBe('끝 · 완료');
    expect(logLine(at('agent.tokens'), name)).toBeNull();
  });
});
