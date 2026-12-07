// The honey store's replay: a finished project played back from its events.
// One lane per agent shows what it was doing over time (thinking, a tool,
// waiting); messages are dots on the sender's lane. Moving the cursor (or
// pressing play) shows the tasks and the log as they stood at that moment.

import { type Item, type RunView, buildRuns, clock, kTok, shortTool, stateLabel } from './roofmodel';
import { h } from './ui';

const W = 1000;
const LANE = 26;
const TOP = 22;
const COLOR: Record<string, string> = { thinking: '#8fb3e8', tool: '#e0a85a', waiting: '#d9629a' };
const TASK: Record<string, string> = { queued: '계획', running: '진행', done: '완료', blocked: '막힘' };

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const one = (t?: string) => (t ?? '').split('\n')[0].slice(0, 160);

/** One line of the log, or null for events not worth a line. */
export function logLine(it: Item, name: (role: string) => string): string | null {
  const m = it.meta ?? {};
  const who = name(it.role ?? str(m.from));
  switch (it.type) {
    case 'run.started':
      return '시작';
    case 'message.sent': {
      const to = str(m.to);
      return `${name(str(m.from) || (it.role ?? ''))} → ${to === 'board' ? '보드' : to === 'all' ? '모두' : name(to)}: ${one(it.text)}`;
    }
    case 'task.planned': {
      let title = '';
      try {
        title = (JSON.parse(it.text ?? '{}') as { title?: string }).title ?? '';
      } catch {
        /* empty */
      }
      return `${str(m.code)} 계획 · ${name(str(m.owner))}: ${title}`;
    }
    case 'task.claimed':
      return `${str(m.code)} 시작 · ${who}`;
    case 'task.status':
      return `${str(m.code)} ${str(m.to) === 'blocked' ? '막힘' : '완료'} · ${who}${it.text ? `: ${one(it.text)}` : ''}`;
    case 'gate.requested':
      return `승인 요청 · ${who} · ${shortTool(str(m.tool))}`;
    case 'gate.decided':
      return `${m.decision === 'approved' ? '승인' : '반려'}${m.by === 'human' ? '' : ' (자동)'} · ${shortTool(str(m.tool))}`;
    case 'user.asked': {
      let q = '';
      try {
        q = (JSON.parse(it.text ?? '{}') as { question?: string }).question ?? '';
      } catch {
        /* empty */
      }
      return `질문 · ${who}: ${q}`;
    }
    case 'user.answered':
      return `답 · ${one(it.text)}`;
    case 'run.budget':
      return `예산 ${m.level === 'over' ? '초과' : '경고'}`;
    case 'run.ended':
      return `끝 · ${({ done: '완료', canceled: '중지', error: '오류' } as Record<string, string>)[str(m.reason)] ?? str(m.reason)}`;
  }
  return null;
}

/** Opens the replay of one project. items: its events, oldest first. */
export function openReplay(run: RunView, items: Item[]) {
  const evs = items.filter((x) => x.runId === run.id).sort((a, b) => a.seq - b.seq);
  if (!evs.length) return;
  const t0 = Date.parse(evs[0].at);
  const t1 = Math.max(t0 + 1000, Date.parse(evs[evs.length - 1].at));
  const x = (at: string) => ((Date.parse(at) - t0) / (t1 - t0)) * W;
  const roles = run.agents.map((a) => a.role);
  const name = (r: string) => (r === 'user' ? '나' : run.agents.find((a) => a.role === r)?.name ?? r);
  const lane = (r: string) => Math.max(0, roles.indexOf(r));

  // the lanes: state segments, tool ticks and message dots, drawn once
  const ns = 'http://www.w3.org/2000/svg';
  const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
    const e = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  };
  const H = TOP + roles.length * LANE + 8;
  const svg = el('svg', { viewBox: `0 0 ${W + 110} ${H}`, class: 'rp-lanes', role: 'img', 'aria-label': '에이전트별 활동' });
  roles.forEach((r, i) => {
    const y = TOP + i * LANE;
    const label = el('text', { x: 0, y: y + 15, class: 'rp-name' });
    label.textContent = name(r);
    svg.append(el('rect', { x: 110, y: y + 4, width: W, height: LANE - 8, rx: 4, class: 'rp-bg' }), label);
  });
  const marks = el('g', {}); // ticks, dots and triangles over the segments
  const open = new Map<string, { state: string; from: string }>();
  const close = (r: string, at: string) => {
    const s = open.get(r);
    if (s && COLOR[s.state]) svg.append(el('rect', { x: 110 + x(s.from), y: TOP + lane(r) * LANE + 4, width: Math.max(1.5, x(at) - x(s.from)), height: LANE - 8, rx: 3, fill: COLOR[s.state] }));
    open.delete(r);
  };
  for (const it of evs) {
    const r = it.role ?? '';
    if (it.type === 'agent.state' && roles.includes(r)) {
      close(r, it.at);
      open.set(r, { state: str(it.meta?.to), from: it.at });
    } else if (it.type === 'tool.called' && roles.includes(r)) {
      marks.append(el('rect', { x: 110 + x(it.at), y: TOP + lane(r) * LANE + 2, width: 1.5, height: LANE - 4, class: 'rp-tick' }));
    } else if (it.type === 'message.sent') {
      const from = str(it.meta?.from) || r;
      if (roles.includes(from)) marks.append(el('circle', { cx: 110 + x(it.at), cy: TOP + lane(from) * LANE + LANE / 2, r: 3.5, class: str(it.meta?.to) === 'board' ? 'rp-board' : 'rp-msg' }));
    } else if (it.type === 'gate.requested' && roles.includes(r)) {
      marks.append(el('path', { d: `M${110 + x(it.at)} ${TOP + lane(r) * LANE + 2} l4 6 l-8 0 z`, class: 'rp-gate' }));
    }
  }
  for (const r of [...open.keys()]) close(r, evs[evs.length - 1].at);
  svg.append(marks);
  // time marks
  for (let k = 0; k <= 4; k++) {
    const t = new Date(t0 + ((t1 - t0) * k) / 4).toISOString();
    const mark = el('text', { x: 110 + (W * k) / 4, y: 12, class: 'rp-time', 'text-anchor': k === 0 ? 'start' : k === 4 ? 'end' : 'middle' });
    mark.textContent = clock(t, t1 - t0 < 3600_000);
    svg.append(mark);
  }
  const cursor = el('line', { x1: 110, x2: 110, y1: TOP - 4, y2: H, class: 'rp-cursor' });
  svg.append(cursor);

  // what stood at the cursor
  const range = h('input', { type: 'range', min: '0', max: String(W), value: String(W), 'aria-label': '시점' }) as HTMLInputElement;
  const play = h('button', {}, '재생') as HTMLButtonElement;
  const now = h('span', { class: 'quiet rp-now' });
  const tasks = h('ul', { class: 'roof-list rp-tasks' });
  const log = h('ol', { class: 'rp-log' });
  const show = () => {
    const pos = Number(range.value);
    const until = t0 + ((t1 - t0) * pos) / W;
    cursor.setAttribute('x1', String(110 + pos));
    cursor.setAttribute('x2', String(110 + pos));
    const upto = evs.filter((e) => Date.parse(e.at) <= until);
    now.textContent = `${clock(new Date(until).toISOString(), true)} · 이벤트 ${upto.length}/${evs.length}`;
    const v = upto.length ? buildRuns(upto)[0] : null;
    tasks.replaceChildren(
      ...(v?.tasks.length
        ? v.tasks.map((t) => h('li', {}, h('b', {}, t.code), t.title, h('span', { class: `quiet task-${t.status === 'blocked' ? 'blocked' : ''}` }, `${name(t.owner)} · ${TASK[t.status]}`)))
        : [h('li', { class: 'quiet' }, '아직 Task가 없습니다')]),
      ...(v ? v.agents.map((a) => h('li', { class: 'rp-agent' }, h('span', {}, a.name), h('span', { class: 'quiet' }, `${stateLabel[a.state] ?? a.state}${a.lastTool ? ` · ${a.lastTool}` : ''} · ${kTok(a.tokens)}`))) : []),
    );
    const lines = upto.map((e) => ({ at: e.at, text: logLine(e, name) })).filter((l): l is { at: string; text: string } => !!l.text);
    log.replaceChildren(...lines.slice(-40).map((l) => h('li', {}, h('span', { class: 'rp-at' }, clock(l.at, true)), l.text)));
    log.scrollTop = log.scrollHeight;
  };
  range.addEventListener('input', show);
  let timer = 0;
  const stop = () => {
    window.clearInterval(timer);
    timer = 0;
    play.textContent = '재생';
  };
  play.addEventListener('click', () => {
    if (timer) return stop();
    if (Number(range.value) >= W) range.value = '0';
    play.textContent = '멈춤';
    timer = window.setInterval(() => {
      range.value = String(Math.min(W, Number(range.value) + W / 300)); // about 20 seconds end to end
      show();
      if (Number(range.value) >= W) stop();
    }, 66);
  });

  const dlg = h('dialog', { class: 'confirm roof-replay' }) as HTMLDialogElement;
  const shut = () => {
    stop();
    dlg.close();
    dlg.remove();
  };
  const why: Record<string, string> = { done: '완료', canceled: '중지', error: '오류' };
  dlg.append(
    h('button', { class: 'close', 'aria-label': '닫기', onclick: shut }, '×'),
    h('h3', {}, `다시 보기 · ${run.title || '프로젝트'}`),
    h('p', { class: 'quiet' }, `${run.template || '팀'} · ${clock(run.startedAt)} ~ ${clock(evs[evs.length - 1].at)} · ${why[run.ended ?? ''] ?? run.ended ?? ''} · ${kTok(run.tokens)} 토큰${run.ticket ? ` · ${run.ticket}` : ''}${run.guide ? ` · 지침 ${run.guide}` : ''}${run.auto ? ' · Auto 승인' : ''}`),
    svg,
    h('div', { class: 'rp-legend quiet' }, ...Object.entries({ thinking: '생각', tool: '도구', waiting: '기다림' }).map(([k, l]) => h('span', {}, h('i', { class: `k-${k}` }), l)), h('span', {}, h('i', { class: 'dot' }), '메시지'), h('span', {}, h('i', { class: 'dot board' }), '보드'), h('span', {}, h('i', { class: 'tri' }), '승인 요청')),
    h('div', { class: 'rp-bar' }, play, range, now),
    h('div', { class: 'rp-body' }, h('div', {}, h('h4', {}, '그때의 Task · 에이전트'), tasks), h('div', {}, h('h4', {}, '기록'), log)),
  );
  if (run.result) dlg.append(h('details', {}, h('summary', {}, '최종 결과'), h('pre', { class: 'roof-pre' }, run.result)));
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), shut()));
  document.body.append(dlg);
  dlg.showModal();
  show();
}
