// A line diff for showing what changed between two versions of a text:
// the longest common subsequence of lines, kept small enough for SKILL.md.

export type DiffLine = { op: ' ' | '-' | '+'; text: string };

/** Lines of a turned into b. Past `limit` lines on either side it gives up on alignment. */
export function lineDiff(a: string, b: string, limit = 2000): DiffLine[] {
  const x = a.replace(/\r\n/g, '\n').split('\n');
  const y = b.replace(/\r\n/g, '\n').split('\n');
  if (x.length > limit || y.length > limit) return [...x.map((t) => ({ op: '-' as const, text: t })), ...y.map((t) => ({ op: '+' as const, text: t }))];
  // common head and tail first: most edits touch a few lines
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const xs = x.slice(head, x.length - tail);
  const ys = y.slice(head, y.length - tail);
  const n = xs.length;
  const m = ys.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = xs[i] === ys[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const mid: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (xs[i] === ys[j]) {
      mid.push({ op: ' ', text: xs[i] });
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ op: '-', text: xs[i++] });
    else mid.push({ op: '+', text: ys[j++] });
  }
  while (i < n) mid.push({ op: '-', text: xs[i++] });
  while (j < m) mid.push({ op: '+', text: ys[j++] });
  return [...x.slice(0, head).map((t) => ({ op: ' ' as const, text: t })), ...mid, ...x.slice(x.length - tail).map((t) => ({ op: ' ' as const, text: t }))];
}
