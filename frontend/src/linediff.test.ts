import { describe, expect, it } from 'vitest';
import { lineDiff } from './linediff';

describe('lineDiff', () => {
  it('marks removed and added lines and keeps the rest', () => {
    const d = lineDiff('a\nb\nc\nd', 'a\nB\nc\nd\ne');
    expect(d.map((l) => l.op + l.text)).toEqual([' a', '-b', '+B', ' c', ' d', '+e']);
  });
  it('is all kept for the same text', () => {
    expect(lineDiff('x\ny', 'x\ny').every((l) => l.op === ' ')).toBe(true);
  });
});
