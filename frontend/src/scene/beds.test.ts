import { describe, expect, it } from 'vitest';
import type { RoofSession } from '../types';
import { BEDS, bedsOf, waitingSessions } from './beds';

const now = Date.parse('2026-12-04T15:00:00Z');
const one = (id: string, folder: string, state: RoofSession['state'], minutesAgo: number): RoofSession => ({
  id,
  place: `-w-${folder}`,
  folder,
  state,
  started: new Date(now - 3600_000).toISOString(),
  last: new Date(now - minutesAgo * 60_000).toISOString(),
  context: 0,
  helpers: 0,
});

describe('roof planters', () => {
  it('gives one planter to a folder, its waiting and working sessions first', () => {
    const { beds } = bedsOf([one('a', 'shop', 'idle', 1), one('b', 'shop', 'wait', 3), one('c', 'shop', 'tool', 2)], now);
    expect(beds).toHaveLength(1);
    expect(beds[0].sessions.map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });

  it('puts folders that need me first, then work, rest, and stopped ones; the rest go on the shelf', () => {
    const list = [
      one('old', 'old', 'tool', 120), // stopped long ago: last, whatever it said
      one('rest', 'rest', 'idle', 5),
      one('busy', 'busy', 'think', 1),
      one('ask', 'ask', 'wait', 10),
      ...Array.from({ length: BEDS }, (_, i) => one(`x${i}`, `x${i}`, 'idle', 20 + i)),
    ];
    const { beds, shelved } = bedsOf(list, now);
    expect(beds.map((b) => b.folder).slice(0, 3)).toEqual(['ask', 'busy', 'rest']);
    expect(beds).toHaveLength(BEDS);
    expect(shelved).toBe(list.length - BEDS);
    expect(beds.some((b) => b.folder === 'old')).toBe(false);
  });

  it('counts only fresh questions as waiting', () => {
    expect(waitingSessions([one('a', 'a', 'wait', 2), one('b', 'b', 'wait', 90), one('c', 'c', 'tool', 1)], now).map((s) => s.id)).toEqual(['a']);
  });
});
