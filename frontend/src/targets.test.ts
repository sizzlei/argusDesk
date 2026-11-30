import { describe, expect, it } from 'vitest';
import { clashMap, related, sameDayClashes, shared } from './targets';
import type { Box, Snapshot } from './types';
import { weekDeploys } from './week';

const box = (key: string, zone: string, targets: string[], deploy = '', extra: Partial<Box> = {}) =>
  ({ key, zone, space: 'dt', targets, deploy: deploy || undefined, summary: key, created: `2026-11-0${key.length}T00:00:00Z`, mine: false, ...extra }) as Box;
const snap = (boxes: Box[]) =>
  ({
    boxes,
    spaces: [{ id: 'dt', zones: [{ id: 'work', kind: 'desk' }, { id: 'dock', kind: 'done' }, { id: 'back', kind: 'returned' }] }],
  }) as unknown as Snapshot;

describe('target databases', () => {
  const all = snap([
    box('A', 'work', ['order_db', 'member_db'], '2026-11-27'),
    box('B', 'work', ['ORDER_DB'], new Date(2026, 10, 27, 22).toISOString()),
    box('C', 'work', ['member_db'], '2026-11-30'),
    box('D', 'dock', ['order_db'], '2026-11-27'), // finished: no longer a worry
    box('E', 'back', ['member_db']), // sent back
    box('F', 'work', ['stock_db'], '2026-11-27'),
    box('G', 'work', []),
  ]);

  it('compares names without case', () => {
    expect(shared(all.boxes[0], all.boxes[1])).toEqual(['order_db']);
    expect(shared(all.boxes[0], all.boxes[6])).toEqual([]);
  });

  it('lists the other open requests on the same databases', () => {
    expect(related(all, all.boxes[0]).map((l) => [l.box.key, l.dbs])).toEqual([
      ['B', ['order_db']],
      ['C', ['member_db']],
    ]);
    expect(related(all, all.boxes[6])).toEqual([]);
  });

  it('finds deployments of the same day on the same database', () => {
    expect(sameDayClashes(all, all.boxes[0]).map((l) => l.box.key)).toEqual(['B']);
    expect(sameDayClashes(all, all.boxes[2])).toEqual([]); // another day
    expect(sameDayClashes(all, all.boxes[3])).toEqual([]); // finished
    expect([...clashMap(all).keys()]).toEqual(['A', 'B']);
  });

  it('marks them on the week board', () => {
    const days = weekDeploys(all, 0, new Date(2026, 10, 27, 9));
    const fri = days[4];
    expect(fri.sameDb).toBe(true);
    expect(fri.slots.map((s) => [s.box.key, s.sameDb.keys])).toEqual([
      ['B', ['A']],
      ['A', ['B']],
      ['D', []],
      ['F', []],
    ]);
    expect(days[3].sameDb).toBe(false);
  });
});
