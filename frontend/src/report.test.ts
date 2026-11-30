import { describe, expect, it } from 'vitest';
import { buildReport, span, toText } from './report';
import type { Box, Snapshot, WeekFacts } from './types';

const box = (key: string, zone: string, extra: Partial<Box> = {}) => ({ key, zone, space: 'dt', summary: `요약 ${key}`, mine: false, stale: false, ...extra }) as Box;
const snap = (boxes: Box[]) =>
  ({
    boxes,
    weekStart: 1,
    spaces: [{ id: 'dt', zones: [{ id: 'work', kind: 'desk' }, { id: 'dock', kind: 'done' }, { id: 'back', kind: 'returned' }] }],
  }) as unknown as Snapshot;

describe('weekly report', () => {
  const now = new Date(2026, 10, 27, 9); // Friday 27 November 2026: the week of 23 – 29
  const facts: WeekFacts = {
    from: '2026-11-23',
    to: '2026-11-30',
    arrived: 9,
    finished: [
      { key: 'A', space: 'dt', type: 'DDL', created: '2026-11-23T00:00:00Z', at: '2026-11-23T05:00:00Z' }, // 5h
      { key: 'B', space: 'dt', type: 'DDL', created: '2026-11-22T00:00:00Z', at: '2026-11-24T00:00:00Z' }, // 48h
      { key: 'C', space: 'dt', type: '계정', created: '2026-11-25T00:00:00Z', at: '2026-11-25T02:00:00Z' }, // 2h
    ],
  };
  const s = snap([
    box('W1', 'work', { stale: true }),
    box('W2', 'work', { deploy: '2026-12-01', targets: ['order_db'] }),
    box('W3', 'work', { deploy: new Date(2026, 11, 1, 22).toISOString(), targets: ['order_db'] }),
    box('D1', 'dock'),
    box('R1', 'back'),
  ]);

  it('sums the week for the centre as a whole', () => {
    const r = buildReport(s, facts, 0, now);
    expect(r.title).toBe('주간 리포트 11/23 – 11/29');
    expect([r.arrived, r.done, r.open, r.stale]).toEqual([9, 3, 3, 1]);
    expect(r.lead?.median).toBe(5);
    expect(r.byType.map((t) => [t.type, t.count, Math.round(t.avg)])).toEqual([['DDL', 2, 27], ['계정', 1, 2]]);
    expect(r.next.label).toBe('다음 주 배포 예정');
    expect(r.next.rows.map((x) => [x.key, x.sameDb])).toEqual([['W3', true], ['W2', true]]);
  });

  it('reads as a Markdown table, without names of people', () => {
    const text = toText(buildReport(s, facts, 0, now));
    expect(text).toContain('| 처리 완료 | 3건 |');
    expect(text).toContain('| DDL | 2 | 1.1일 |');
    expect(text).toContain('같은 날 같은 DB 2건');
  });

  it('writes spans in hours or days', () => {
    expect([span(0.2), span(5), span(36)]).toEqual(['1시간 미만', '5시간', '1.5일']);
  });
});
