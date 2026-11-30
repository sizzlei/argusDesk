// The week's report of the centre as a whole (no one by name): what came in,
// what was finished and how long it took, what is open now and what goes to
// production next week. Copied as a table for Confluence, or as text.

import type { Backend } from './backend';
import { dayOf } from './deploy';
import type { Snapshot, WeekFacts } from './types';
import { copyText, errText, h, toast } from './ui';
import { weekDeploys, weekStart } from './week';

export interface Report {
  title: string; // "주간 리포트 11/30 – 12/06"
  period: string; // "2026-11-30 (월) – 2026-12-06 (일)"
  arrived: number;
  done: number;
  lead: { avg: number; median: number } | null; // created → finished, in hours
  byType: { type: string; count: number; avg: number }[]; // most first
  open: number; // open now, finished and sent back aside
  stale: number; // of those, old ones
  next: { label: string; rows: { when: string; key: string; summary: string; dbs: string; sameDb: boolean }[] };
}

const NAMES = ['일', '월', '화', '수', '목', '금', '토'];
const short = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
const long = (d: Date) => `${dayOf(d)} (${NAMES[d.getDay()]})`;

/** "5시간", "2.3일" */
export function span(hours: number) {
  if (hours < 1) return '1시간 미만';
  if (hours < 24) return `${Math.round(hours)}시간`;
  return `${(hours / 24).toFixed(1)}일`;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The report of the week `offset` weeks from this one (0 = this week, -1 = last week). */
export function buildReport(snap: Snapshot, facts: WeekFacts, offset: number, now = new Date()): Report {
  const start = weekStart(now, offset, snap.weekStart ?? 1);
  const last = new Date(start);
  last.setDate(start.getDate() + 6);
  const hours = facts.finished.map((f) => (Date.parse(f.at) - Date.parse(f.created)) / 3_600_000).filter((x) => x >= 0);
  const types = new Map<string, number[]>();
  for (const f of facts.finished) {
    const x = (Date.parse(f.at) - Date.parse(f.created)) / 3_600_000;
    types.set(f.type, [...(types.get(f.type) ?? []), x]);
  }
  const kind = (spaceId: string, zone: string) => snap.spaces.find((s) => s.id === spaceId)?.zones.find((z) => z.id === zone)?.kind;
  const open = snap.boxes.filter((b) => kind(b.space, b.zone) !== 'done' && kind(b.space, b.zone) !== 'returned');
  const nextDays = weekDeploys(snap, offset + 1, now);
  const rows = nextDays.flatMap((d) =>
    d.slots
      .filter((s) => !s.done)
      .map((s) => ({ when: `${d.label}${s.time ? ` ${s.time}` : ''}`, key: s.box.key, summary: s.box.summary, dbs: (s.box.targets ?? []).join(', '), sameDb: s.sameDb.keys.length > 0 })),
  );
  return {
    title: `주간 리포트 ${short(start)} – ${short(last)}`,
    period: `${long(start)} – ${long(last)}${offset === 0 ? ' (진행 중)' : ''}`,
    arrived: facts.arrived,
    done: facts.finished.length,
    lead: hours.length ? { avg: hours.reduce((a, b) => a + b, 0) / hours.length, median: median(hours) } : null,
    byType: [...types.entries()]
      .map(([type, xs]) => ({ type, count: xs.length, avg: xs.reduce((a, b) => a + b, 0) / xs.length }))
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type)),
    open: open.length,
    stale: open.filter((b) => b.stale).length,
    next: { label: offset === 0 ? '다음 주 배포 예정' : offset === -1 ? '이번 주 배포 예정' : `${short(nextDays[0] ? new Date(nextDays[0].date) : start)} 주 배포 예정`, rows },
  };
}

/** The report as text: Markdown tables, which Confluence and Slack both read. */
export function toText(r: Report) {
  const lines = [
    `## ${r.title}`,
    '',
    `기간: ${r.period}`,
    '',
    '| 항목 | 값 |',
    '|---|---|',
    `| 들어온 요청 | ${r.arrived}건 |`,
    `| 처리 완료 | ${r.done}건 |`,
    `| 처리 시간 (접수 → 완료) | ${r.lead ? `평균 ${span(r.lead.avg)} · 중앙값 ${span(r.lead.median)}` : '-'} |`,
    `| 지금 열린 요청 | ${r.open}건 (묵은 상자 ${r.stale}건) |`,
    `| ${r.next.label} | ${r.next.rows.length}건${r.next.rows.some((x) => x.sameDb) ? ` (같은 날 같은 DB ${r.next.rows.filter((x) => x.sameDb).length}건)` : ''} |`,
  ];
  if (r.byType.length) {
    lines.push('', '### 유형별 처리', '', '| 유형 | 완료 | 평균 처리 시간 |', '|---|---:|---|', ...r.byType.map((t) => `| ${t.type} | ${t.count} | ${span(t.avg)} |`));
  }
  if (r.next.rows.length) {
    lines.push('', `### ${r.next.label}`, '', '| 일시 | 티켓 | 요약 | 대상 DB |', '|---|---|---|---|', ...r.next.rows.map((x) => `| ${x.when} | ${x.key} | ${x.summary.replace(/\|/g, '/')} | ${x.dbs}${x.sameDb ? ' ⚠ 같은 날 같은 DB' : ''} |`));
  }
  return lines.join('\n');
}

/** The report as HTML tables, for pasting into Confluence with its layout. */
export function toHtml(r: Report): HTMLElement {
  const table = (head: string[], rows: (string | number)[][]) =>
    h('table', {}, h('thead', {}, h('tr', {}, ...head.map((x) => h('th', {}, x)))), h('tbody', {}, ...rows.map((row) => h('tr', {}, ...row.map((c) => h('td', {}, String(c)))))));
  return h(
    'div',
    { class: 'report-body' },
    h('h2', {}, r.title),
    h('p', {}, `기간: ${r.period}`),
    table(
      ['항목', '값'],
      [
        ['들어온 요청', `${r.arrived}건`],
        ['처리 완료', `${r.done}건`],
        ['처리 시간 (접수 → 완료)', r.lead ? `평균 ${span(r.lead.avg)} · 중앙값 ${span(r.lead.median)}` : '-'],
        ['지금 열린 요청', `${r.open}건 (묵은 상자 ${r.stale}건)`],
        [r.next.label, `${r.next.rows.length}건${r.next.rows.some((x) => x.sameDb) ? ` (같은 날 같은 DB ${r.next.rows.filter((x) => x.sameDb).length}건)` : ''}`],
      ],
    ),
    r.byType.length ? h('h3', {}, '유형별 처리') : null,
    r.byType.length ? table(['유형', '완료', '평균 처리 시간'], r.byType.map((t) => [t.type, t.count, span(t.avg)])) : null,
    r.next.rows.length ? h('h3', {}, r.next.label) : null,
    r.next.rows.length ? table(['일시', '티켓', '요약', '대상 DB'], r.next.rows.map((x) => [x.when, x.key, x.summary, `${x.dbs}${x.sameDb ? ' ⚠ 같은 날 같은 DB' : ''}`])) : null,
  );
}

/** Copies with the layout where the window allows it (HTML and text), otherwise as text. */
async function copyRich(html: string, text: string) {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('no rich clipboard');
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([text], { type: 'text/plain' }) })]);
    return true;
  } catch {
    return false;
  }
}

/** The report window: a week to pick, the report, and ways to copy it. */
export function openReport(backend: Backend, snap: () => Snapshot | null) {
  let offset = 0;
  const dlg = h('dialog', { class: 'confirm report' }) as HTMLDialogElement;
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const body = h('div', { class: 'report-view' });
  let current: Report | null = null;
  const draw = async () => {
    const s = snap();
    if (!s) return;
    const start = weekStart(new Date(), offset, s.weekStart ?? 1);
    const end = new Date(start);
    end.setDate(start.getDate() + 7);
    current = null;
    body.replaceChildren(h('p', { class: 'quiet' }, 'Jira에서 이 주의 기록을 읽는 중입니다.'));
    nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.offset) === offset));
    try {
      const facts = await backend.weekFacts(dayOf(start), dayOf(end));
      current = buildReport(s, facts, offset);
      body.replaceChildren(toHtml(current));
    } catch (e) {
      body.replaceChildren(h('p', { class: 'error' }, `리포트를 만들지 못했습니다: ${errText(e)}`), h('button', { onclick: () => void draw() }, '다시 시도'));
    }
  };
  const nav = h(
    'div',
    { class: 'wk-nav', role: 'group', 'aria-label': '주 고르기' },
    h('button', { type: 'button', 'data-offset': '-1', onclick: () => ((offset = -1), void draw()) }, '지난 주'),
    h('button', { type: 'button', 'data-offset': '0', onclick: () => ((offset = 0), void draw()) }, '이번 주'),
  );
  const copyTable = h('button', { class: 'primary', type: 'button' }, '표로 복사');
  copyTable.addEventListener('click', async () => {
    if (!current) return;
    const ok = (await copyRich(toHtml(current).outerHTML, toText(current))) || (await copyText(toText(current)));
    toast(ok ? '리포트를 복사했습니다. Confluence에 붙여 넣으면 표로 들어갑니다.' : '복사하지 못했습니다.', ok ? 'info' : 'error');
  });
  const copyPlain = h('button', { type: 'button' }, '텍스트로 복사');
  copyPlain.addEventListener('click', async () => {
    if (!current) return;
    const ok = await copyText(toText(current));
    toast(ok ? '리포트를 Markdown 텍스트로 복사했습니다.' : '복사하지 못했습니다.', ok ? 'info' : 'error');
  });
  dlg.append(
    h('div', { class: 'report-head' }, h('h3', {}, '센터 주간 리포트'), nav),
    h('p', { class: 'quiet' }, '팀 전체 기준입니다. 처리 완료는 완료 구역에 들어간 티켓만 셉니다(반려·취소 제외).'),
    body,
    h('div', { class: 'buttons' }, h('button', { onclick: close }, '닫기'), copyPlain, copyTable),
  );
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  document.body.append(dlg);
  dlg.showModal();
  void draw();
}
