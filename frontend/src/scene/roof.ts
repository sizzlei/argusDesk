// The roof: the rest area above the AI office (see office.ts). The robots of
// chats nobody has used for a day sit on its benches, the parasol table holds
// the morning Slack summary, and the solar panels count today's tokens. This
// file also keeps what the office's cards and windows share: the data the
// roof and the office draw (RoofData), the actions their buttons call, and
// the project window.

import { Graphics, type FederatedPointerEvent } from 'pixi.js';
import type { Scene } from '../scene';
import { type BeeState, type HiveView, type RunView, clock, kTok, nowLine } from '../roofmodel';
import { type ChatView, folderName, openChatId, today } from '../roofchat';
import { isSlackChat, slackSeen } from '../roofslack';
import { grid, ROW_GAP, PAD, STOREY, iso } from './grid';
import { shade, tint } from './palette';
import { block, shadow, floorPoly, tree, hedge, bench } from './props';
import { robot } from './robot';
import { resting } from './office';
import { GONE } from './parts';
import { confirmAction, h } from '../ui';
import { openWindows, roofWindow, updateWindow } from '../roofwin';
import { dropStage, hiveStage } from '../roofhive';

// ---- what the office and the roof show ------------------------------------------------------

export type GardenerState = ChatView['state'];

/** What the roof shows: my chats, and my multi-agent projects. */
export interface RoofData {
  chats: ChatView[]; // open, oldest first
  hives: HiveView[]; // running projects
  queued: RunView[]; // waiting for a free slot
  done: RunView[]; // finished, newest first
  ready: boolean; // the multi-agent part is open
  problem?: string; // why it is not
  today: number; // tokens used today
  lifted: RunView[]; // projects handed over from tickets (the cargo lift), newest first
  now: number;
}

/** What the cards' buttons do: given by the screen. */
export const roofActions = {
  create: () => {},
  decide: (_gate: string, _approve: boolean, _note: string, _always: boolean): Promise<void> => Promise.resolve(),
  answer: (_ask: string, _text: string): Promise<void> => Promise.resolve(),
  stop: (_run: string): Promise<void> => Promise.resolve(),
  send: (_run: string, _to: string, _text: string): Promise<void> => Promise.resolve(),
  newChat: () => {},
  chat: (_id: string) => {},
  slack: () => {},
  teams: () => {},
  settings: () => {},
  mcp: () => {},
  skills: () => {},
  handoff: (_run: RunView) => {},
  replay: (_run: RunView) => {},
  guides: () => {},
};

export const CHAT_TEXT: Record<GardenerState, string> = { think: '답 쓰는 중', tool: '작업 중', wait: '승인 대기', idle: '' };
export const BEE_TEXT: Record<BeeState, string> = { think: '생각 중', tool: '작업 중', wait: '기다림', idle: '쉬는 중' };
const TASK_TEXT: Record<HiveView['tasks'][number]['state'], string> = { planned: '계획', running: '진행', done: '완료', blocked: '막힘' };

// ---- the card a click opens ------------------------------------------------------

let card: HTMLElement | null = null;
export const shut = () => {
  card?.remove();
  card = null;
};
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => e.key === 'Escape' && shut());
  document.addEventListener('pointerdown', (e) => card && !card.contains(e.target as Node) && shut(), true);
}
export function open(e: FederatedPointerEvent, ...body: (HTMLElement | null)[]) {
  shut();
  card = h('div', { class: 'roof-card', role: 'dialog' }, h('button', { class: 'close', 'aria-label': '닫기', onclick: shut }, '×'), ...body);
  document.body.append(card);
  const r = card.getBoundingClientRect();
  card.style.left = `${Math.min(window.innerWidth - r.width - 12, Math.max(12, e.clientX + 14))}px`;
  card.style.top = `${Math.min(window.innerHeight - r.height - 12, Math.max(12, e.clientY - 20))}px`;
}

export const ago = (ms: number) => (ms < 60_000 ? '방금' : ms < 3600_000 ? `${Math.round(ms / 60_000)}분 전` : ms < 86400_000 ? `${Math.round(ms / 3600_000)}시간 전` : `${Math.round(ms / 86400_000)}일 전`);

/** The chats beyond the planters, from the seedling shelf. */
export function shelfCard(e: FederatedPointerEvent, chats: ChatView[], now: number) {
  open(
    e,
    h('h3', {}, '서류함'),
    h('p', { class: 'quiet' }, `책상에 다 놓지 못한 대화 ${chats.length}개`),
    h('ul', { class: 'roof-list' }, ...chats.map((c) => h('li', {}, h('button', { class: 'link rl-name', title: c.title, onclick: () => (shut(), roofActions.chat(c.id)) }, c.title), h('span', { class: 'quiet' }, `${folderName(c)} · ${ago(now - Date.parse(c.lastAt))}`)))),
  );
}

/** What a project window shows: changes in it are what redraws it. */
function projectSig(p: HiveView) {
  const v = p.run;
  return JSON.stringify([p.gate?.id, p.ask?.id, p.agents.map((a) => a.state), p.tasks.map((t) => t.state), v.messages.length, Math.round(p.budget * 100), v.mcpIssues, nowLine(v), v.ended]);
}

/** Opens the window of a project (a hive), or brings it forward. */
export function projectWin(p: HiveView) {
  roofWindow(`run:${p.id}`, p.name, projectSig(p), () => projectBody(p), { wide: true, onClose: () => dropStage(p.id) });
}

/** Draws open project windows again with the latest state; a finished one says so. */
export function refreshProjects(hives: HiveView[], done: RunView[]) {
  for (const key of openWindows()) {
    if (!key.startsWith('run:')) continue;
    const id = key.slice(4);
    const p = hives.find((x) => x.id === id);
    if (p) {
      updateWindow(key, p.name, projectSig(p), () => projectBody(p));
      continue;
    }
    const v = done.find((x) => x.id === id);
    updateWindow(key, v?.title ?? '프로젝트', `ended:${v?.ended ?? ''}`, () => [
      h('p', {}, v ? `이 프로젝트는 끝났습니다 (${({ done: '완료', canceled: '중지', error: '오류' } as Record<string, string>)[v.ended ?? ''] ?? v.ended}).` : '이 프로젝트는 더 이상 진행 중이 아닙니다.'),
      v ? h('div', { class: 'buttons' }, h('button', { onclick: () => roofActions.replay(v) }, '다시 보기'), v.ticket && v.result ? h('button', { onclick: () => roofActions.handoff(v) }, '결과 메모 보기') : null) : null,
    ]);
  }
}

function projectBody(p: HiveView): (HTMLElement | null)[] {
  const v = p.run;
  const done = p.tasks.filter((t) => t.state === 'done').length;
  // a button waits for its answer; the window redraws itself when the state changes
  const busy = (el: HTMLButtonElement, run: () => Promise<void>, after?: () => void) => {
    el.disabled = true;
    void run().then(after, () => (el.disabled = false));
  };
  // the approval: what will run, in full (the person approving must see all of it)
  let gate: HTMLElement | null = null;
  if (p.gate) {
    const g = p.gate;
    const note = h('input', { type: 'text', placeholder: '반려할 때 에이전트에게 남길 말 (선택)', 'data-keep': `note:${g.id}` }) as HTMLInputElement;
    const yes = h('button', { class: 'primary' }, '승인') as HTMLButtonElement;
    const always = h('button', { title: `${g.by}이(가) 이 프로젝트가 끝날 때까지 ${g.tool}을(를) 묻지 않고 씁니다. 작업 폴더 밖은 여전히 막힙니다.` }, `승인 · ${g.tool} 계속 허용`) as HTMLButtonElement;
    const no = h('button', {}, '반려') as HTMLButtonElement;
    yes.onclick = () => busy(yes, () => roofActions.decide(g.id, true, '', false));
    always.onclick = () => busy(always, () => roofActions.decide(g.id, true, '', true));
    no.onclick = () => busy(no, () => roofActions.decide(g.id, false, note.value.trim(), false));
    gate = h(
      'div',
      { class: 'roof-gate' },
      h('b', {}, `승인 요청 · ${g.by} · ${g.tool}${p.waiting > 1 ? ` · 기다리는 승인 ${p.waiting}개` : ''}`),
      h('span', { class: 'quiet rg-label', title: g.label }, g.label),
      h('pre', { class: 'roof-pre' }, g.body + (g.cut ? '\n…(잘림)' : '')),
      note,
      h('div', { class: 'buttons' }, yes, g.risk === 'high' ? null : always, no),
      g.risk === 'high' ? h('p', { class: 'quiet small' }, '위험도가 높은 도구(셸 명령)는 매번 승인합니다.') : null,
    );
  }
  // the lead's question
  let ask: HTMLElement | null = null;
  if (p.ask) {
    const q = p.ask;
    const text = h('input', { type: 'text', placeholder: '답', 'data-keep': `ask:${q.id}` }) as HTMLInputElement;
    const send = h('button', { class: 'primary' }, '답하기') as HTMLButtonElement;
    send.onclick = () => text.value.trim() && busy(send, () => roofActions.answer(q.id, text.value.trim()));
    ask = h(
      'div',
      { class: 'roof-gate ask' },
      h('b', {}, `질문 · ${v.agents.find((a) => a.role === q.role)?.name ?? q.role}`),
      h('span', {}, q.question),
      q.options.length ? h('div', { class: 'buttons' }, ...q.options.map((o) => h('button', { onclick: (ev: Event) => busy(ev.currentTarget as HTMLButtonElement, () => roofActions.answer(q.id, o)) }, o))) : null,
      h('div', { class: 'buttons' }, text, send),
    );
  }
  // a message from me to one of them, or all
  const to = h('select', { 'aria-label': '받는 에이전트', 'data-keep': 'to' }, h('option', { value: 'all' }, '모두'), ...p.agents.map((a) => h('option', { value: a.role }, a.name))) as HTMLSelectElement;
  const msg = h('input', { type: 'text', placeholder: '에이전트에게 메시지', 'data-keep': 'msg' }) as HTMLInputElement;
  const send = h('button', {}, '보내기') as HTMLButtonElement;
  send.onclick = () => msg.value.trim() && busy(send, () => roofActions.send(v.id, to.value, msg.value.trim()), () => ((msg.value = ''), (send.disabled = false)));
  const stop = h('button', { class: 'danger' }, '프로젝트 중지') as HTMLButtonElement;
  // the app's own confirm: the desktop web view shows no window.confirm (it just answers no)
  stop.onclick = async () => (await confirmAction('프로젝트 중지', `"${p.name}"을(를) 중지할까요? 에이전트가 모두 멈춥니다.`, '중지', true)) && busy(stop, () => roofActions.stop(v.id));
  // left, the hive itself (its bees keep flying across redraws); right, where it stands and what waits for me
  return [h('div', { class: 'rw-split' }, hiveStage(p), h('div', { class: 'rw-side' }, ...projectSide(p, v, done, gate, ask, to, msg, send, stop).filter((x): x is HTMLElement => !!x)))];
}

function projectSide(p: HiveView, v: RunView, done: number, gate: HTMLElement | null, ask: HTMLElement | null, to: HTMLElement, msg: HTMLElement, send: HTMLElement, stop: HTMLElement): (HTMLElement | null)[] {
  return [
    h('p', { class: 'quiet' }, `${p.template || '팀'}${v.guide ? ` · 지침 ${v.guide}` : ''} · Task ${done}/${p.tasks.length} · 예산 ${Math.round(p.budget * 100)}% · ${clock(v.startedAt)} 시작`),
    h('p', {}, nowLine(v)),
    v.mcpIssues?.length ? h('p', { class: 'task-blocked' }, `MCP 서버를 쓰지 못하는 에이전트가 있습니다: ${v.mcpIssues.join(', ')}. 통신 랙에서 로그인이나 연결을 확인하세요.`) : null,
    gate,
    ask,
    h('h4', {}, '에이전트'),
    h('ul', { class: 'roof-list' }, ...p.agents.map((a) => h('li', {}, h('span', { class: `dot tag-${a.colour}` }), `${a.name}${a.lead ? ' (리드)' : ''}`, h('span', { class: 'quiet' }, BEE_TEXT[a.state])))),
    p.tasks.length ? h('h4', {}, 'Task') : null,
    p.tasks.length ? h('ul', { class: 'roof-list' }, ...p.tasks.map((t) => h('li', {}, h('b', {}, t.code), h('span', { class: 'rl-name', title: t.title }, t.title), h('span', { class: `quiet task-${t.state}` }, `${v.agents.find((a) => a.role === t.role)?.name ?? t.role} · ${TASK_TEXT[t.state]}`)))) : null,
    h('div', { class: 'buttons roof-send' }, to, msg, send),
    h('div', { class: 'buttons' }, stop),
  ];
}

/** The tickets the cargo lift brought up, and their results waiting to go back. */
export function liftCard(e: FederatedPointerEvent, runs: RunView[]) {
  const state = (v: RunView) => (v.queued ? '대기' : !v.ended ? '진행 중' : v.ended !== 'done' ? (v.ended === 'canceled' ? '중지' : '오류') : v.posted ? '메모 올림' : v.result ? '결과 메모 대기' : '결과 없음');
  open(
    e,
    h('h3', {}, '화물 리프트'),
    h('p', { class: 'quiet' }, '티켓 창 위쪽의 "AI 사무실에 맡기기"로 티켓을 Claude 팀에 맡깁니다. 끝나면 결과를 내부 메모 초안으로 보여 드립니다.'),
    runs.length
      ? h(
          'ul',
          { class: 'roof-list' },
          ...runs.slice(0, 20).map((v) => {
            const ready = v.ended === 'done' && !!v.result;
            return h(
              'li',
              {},
              h('b', { class: 'rl-name', title: v.title }, v.title || v.ticket || '티켓'),
              h('span', { class: `quiet${ready && !v.posted ? ' task-blocked' : ''}` }, `${state(v)} · ${v.template || '팀'} · ${clock(v.startedAt)}`),
              ready ? h('button', { class: 'link', onclick: () => (shut(), roofActions.handoff(v)) }, v.posted ? '메모 다시 보기' : '결과 메모 보기') : null,
            );
          }),
        )
      : h('p', { class: 'quiet' }, '아직 올라온 티켓이 없습니다.'),
  );
}

/** The finished projects, from the honey store. */
export function storeCard(e: FederatedPointerEvent, done: RunView[]) {
  const why: Record<string, string> = { done: '완료', canceled: '중지', error: '오류' };
  open(
    e,
    h('h3', {}, '문서 보관함'),
    h('p', { class: 'quiet' }, `끝난 프로젝트 ${done.length}개`),
    h(
      'ul',
      { class: 'roof-list' },
      ...done.slice(0, 30).map((v) =>
        h(
          'li',
          {},
          h('b', { class: 'rl-name', title: v.title }, v.title || '이름 없는 프로젝트'),
          h('span', { class: `quiet ${v.ended === 'done' ? '' : 'task-blocked'}` }, `${why[v.ended ?? ''] ?? v.ended} · ${clock(v.startedAt)} · ${kTok(v.tokens)} 토큰${v.ticket ? (v.posted ? ' · 메모 올림' : ' · 티켓') : ''}`),
          h(
            'span',
            { class: 'rp-links' },
            h('button', { class: 'link', onclick: () => (shut(), roofActions.replay(v)) }, '다시 보기'),
            v.ticket && v.ended === 'done' && v.result ? h('button', { class: 'link', onclick: () => (shut(), roofActions.handoff(v)) }, v.posted ? '메모 다시 보기' : '결과 메모 보기') : null,
          ),
        ),
      ),
    ),
  );
}

// ---- drawing ------------------------------------------------------------------------

const W = 25; // the roof, in tiles
const D = 14;
const DECK = 0xe6e2d9;
const WOOD = 0xb98a5a;
const SOIL = 0x6b4a33;

/** Draws the roof (the rest area). Returns what moves on it, called every frame. */
export function drawRoof(s: Scene, floors: number, data: RoofData): (ms: number, T: number) => void {
  s.ground.removeChildren().forEach((c) => c.destroy(GONE));
  s.signs.removeChildren().forEach((c) => c.destroy(GONE));
  s.things.children.filter((c) => c.label === 'prop').forEach((c) => c.destroy(GONE));
  s.forgetFloor();
  refreshProjects(data.hives, data.done);
  s.lampLayer.removeChildren().forEach((c) => c.destroy(GONE));
  grid.rowDepths = [D];
  grid.rowGap = ROW_GAP;

  slab(s, floors);
  const add = (gx: number, gy: number, draw: (g: Graphics) => void, tap?: (e: FederatedPointerEvent) => void) => {
    const g = new Graphics();
    draw(g);
    g.label = 'prop';
    g.zIndex = (gx + gy) * 100;
    if (tap) {
      g.eventMode = 'static';
      g.cursor = 'pointer';
      g.on('pointertap', tap);
    }
    s.things.addChild(g);
    return g;
  };
  const moving: ((ms: number, T: number) => void)[] = [];

  // the back: stairs down, solar panels, a water tank and the cargo lift
  add(1.5, 1.5, (g) => {
    shadow(g, 0.3, 0.3, 2.6, 2.2);
    block(g, 0.3, 0.3, 2.6, 2.2, 54, 0xeef1f5);
    block(g, 0.2, 0.2, 2.8, 2.4, 5, 0xd5dbe5, 54);
    const a = iso(0.9, 2.5);
    const b = iso(1.9, 2.5);
    g.poly([a.x, a.y, b.x, b.y, b.x, b.y - 36, a.x, a.y - 36]).fill(0x8fa3c2); // the door
  }, () => s.onCore?.('stairs')); // down to the AI office
  for (let i = 0; i < 4; i++) add(5.6 + i * 2.1, 0.9, (g) => solar(g, 4.6 + i * 2.1, 0.3));
  add(14.2, 1.2, (g) => tank(g, 13.6, 0.5));
  add(23, 1.6, (g) => {
    shadow(g, 21.7, 0.3, 2.6, 2.4);
    block(g, 21.7, 0.3, 2.6, 2.4, 6, 0x9aa3b5); // the platform
    for (const [x, y] of [[21.7, 0.3], [24.1, 0.3], [21.7, 2.5], [24.1, 2.5]]) block(g, x, y, 0.2, 0.2, 60, 0x7d8799, 6);
    block(g, 21.7, 0.3, 2.6, 2.4, 4, 0xf0a54a, 62); // the top frame
  }, () => s.onCore?.('lift'));
  s.tag('계단', 1.6, 2.6, 66, false);
  s.tag('화물 리프트 · AI 사무실로', 23, 2.8, 78, false);
  s.tag(`태양광 · 오늘 ${kTok(data.today)} 토큰`, 8.6, 1.4, 40, false);

  // the parasol table: the morning Slack summary, or where to set it up
  const news = data.chats.find(isSlackChat);
  const fresh = !!news && news.ranDay === today(new Date(data.now)) && !news.busy && slackSeen() !== news.ranDay && openChatId() !== news.id;
  add(5.8, 2.6, (g) => parasol(g, 5.2, 2.0, !news || !news.lines.some((l) => l.who === 'bot') ? 'none' : fresh ? 'fresh' : 'read'), () => roofActions.slack());
  s.tag(!news ? '파라솔 · 아침 슬랙 요약 만들기' : news.gate ? '슬랙 요약 · 승인 대기' : news.busy ? '슬랙 요약 · 읽는 중' : fresh ? '슬랙 요약 · 오늘 도착' : news.routine ? `슬랙 요약 · 매일 ${news.routine.at}` : '슬랙 요약', 5.8, 2.6, 80, fresh || !!news?.gate || (!news && data.ready));

  // the rest area: benches on the deck, where the robots of quiet chats sit in the sun
  const benches = [
    { gx: 1.2, gy: 5.2 },
    { gx: 5.4, gy: 5.2 },
    { gx: 1.2, gy: 8.6 },
    { gx: 5.4, gy: 8.6 },
  ];
  for (const b of benches) add(b.gx + 1.3, b.gy + 0.25, (g) => bench(g, b.gx, b.gy, 'x', 2.6));
  add(4.7, 11.6, (g) => lounger(g, 3.4, 11.2));
  add(8.4, 11.6, (g) => lounger(g, 7.1, 11.2));
  const quiet = data.chats.filter((c) => c !== news && resting(c, data.now)).slice(-8);
  quiet.forEach((c, k) => {
    const b = benches[Math.floor(k / 2) % benches.length];
    const gx = b.gx + 0.7 + (k % 2) * 1.2;
    const gy = b.gy + 0.25;
    const g = add(gx, gy + 0.01, () => {}, () => roofActions.chat(c.id));
    const at = iso(gx, gy);
    g.position.set(at.x, at.y);
    g.zIndex = (gx + gy) * 100 + 50;
    robot(g, [0x3f9c63, 0x2f9a9a, 0xc79a2a, 0x5d6b7e, 0x8b6fc4, 0xd0674f][k % 6], { sit: true, dim: true });
    s.tag(`${c.title.length > 10 ? c.title.slice(0, 9) + '…' : c.title} · 쉬는 중`, gx, gy, 60, false);
  });
  if (!quiet.length) s.tag('휴게 데크', 4.9, 7.0, 10, false).alpha = 0.7;

  // a garden on the right: beds of greens and flowers, a bench by them
  for (const [gx, gy] of [[12.0, 5.0], [16.4, 5.0], [12.0, 8.6], [16.4, 8.6]]) add(gx + 1.6, gy + 0.7, (g) => planter(g, gx, gy, false));
  add(21.5, 6.6, (g) => bench(g, 21.2, 5.4, 'y', 2.6));
  add(22.4, 10.2, (g) => tree(g, 22.1, 9.9));
  add(11.0, 12.6, (g) => tree(g, 10.7, 12.3));
  add(7.5, 13.3, (g) => hedge(g, 5.2, 13.2, 'x', 4.4));
  add(0.4, 13, (g) => tree(g, 0.1, 12.6));
  add(24.4, 13.2, (g) => tree(g, 24.1, 12.8));
  add(19.6, 13.4, (g) => hedge(g, 17.4, 13.3, 'x', 4.0));

  s.plate('R 옥상 · 휴게 공간', 3.4, 0.1);
  const corners = [iso(-PAD, -PAD), iso(W + PAD, -PAD), iso(W + PAD, D + PAD), iso(-PAD, D + PAD)];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  s.bounds = { x: Math.min(...xs), y: Math.min(...ys) - 120, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) + 150 };
  s.refit();
  return (ms, T) => moving.forEach((m) => m(ms, T));
}

/** The roof slab with the floors below it, a low parapet behind and a rail in front. */
function slab(s: Scene, floors: number) {
  const g = new Graphics();
  const x0 = -PAD;
  const y0 = -PAD;
  const x1 = W + PAD;
  const y1 = D + PAD;
  const fl = iso(x0, y1);
  const fr = iso(x1, y1);
  const rr = iso(x1, y0);
  g.poly(floorPoly(x0 + 0.5, y0 + 0.5, x1 - x0, y1 - y0)).fill({ color: 0x1b2233, alpha: 0.08 });
  const WALLC = 0xf6f8fb;
  for (let k = floors; k >= 1; k--) {
    const top = 12 + (k - 1) * STOREY;
    g.poly([fl.x, fl.y + top, fr.x, fr.y + top, fr.x, fr.y + top + STOREY, fl.x, fl.y + top + STOREY]).fill(shade(WALLC, 0.16));
    g.poly([fr.x, fr.y + top, rr.x, rr.y + top, rr.x, rr.y + top + STOREY, fr.x, fr.y + top + STOREY]).fill(shade(WALLC, 0.3));
    for (const [p, q] of [[fl, fr], [fr, rr]] as const) {
      const at = (t: number, dy: number) => [p.x + (q.x - p.x) * t, p.y + (q.y - p.y) * t + top + dy];
      for (let t = 0.06; t < 0.9; t += 0.115) g.poly([...at(t, 8), ...at(t + 0.07, 8), ...at(t + 0.07, STOREY - 12), ...at(t, STOREY - 12)]).fill({ color: 0xcfe1f7, alpha: 0.75 });
    }
  }
  g.poly([fl.x, fl.y, fr.x, fr.y, fr.x, fr.y + 12, fl.x, fl.y + 12]).fill(shade(DECK, 0.14));
  g.poly([fr.x, fr.y, rr.x, rr.y, rr.x, rr.y + 12, fr.x, fr.y + 12]).fill(shade(DECK, 0.28));
  g.poly(floorPoly(x0, y0, x1 - x0, y1 - y0)).fill(DECK);
  // paving lines, and a wooden deck under the planters
  for (let i = 1; i < W; i += 2) {
    const a = iso(i, y0);
    const b = iso(i, y1);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1, color: 0x8a7a5a, alpha: 0.08 });
  }
  g.poly(floorPoly(0.2, 3.6, 9.6, 9.6)).fill(0xe3cfae);
  for (let y = 3.9; y < 13.2; y += 0.6) {
    const a = iso(0.2, y);
    const b = iso(9.8, y);
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1, color: 0x8a6a4a, alpha: 0.14 });
  }
  // a low parapet behind
  const P = 14;
  const back = iso(x0, y0);
  g.poly([back.x, back.y, rr.x, rr.y, rr.x, rr.y - P, back.x, back.y - P]).fill(0xeceff4);
  g.poly([back.x, back.y, fl.x, fl.y, fl.x, fl.y - P, back.x, back.y - P]).fill(shade(0xeceff4, 0.06));
  s.ground.addChild(g);
  // a rail along the front edges, in front of everything
  const rail = new Graphics();
  rail.label = 'prop';
  rail.zIndex = 1e5 * 9;
  for (const [a, b] of [[fl, fr], [fr, rr]] as const) {
    const n = 26;
    for (let i = 0; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n;
      const y = a.y + ((b.y - a.y) * i) / n;
      rail.moveTo(x, y).lineTo(x, y - 18).stroke({ width: 1.5, color: 0x9aa3b5, alpha: 0.7 });
    }
    rail.moveTo(a.x, a.y - 18).lineTo(b.x, b.y - 18).stroke({ width: 2.5, color: 0x8a93a6, alpha: 0.8 });
  }
  s.things.addChild(rail);
}

export function solar(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.8, 1.1);
  block(g, gx + 0.1, gy + 0.8, 0.1, 0.1, 10, 0x8a93a6);
  block(g, gx + 1.6, gy + 0.8, 0.1, 0.1, 10, 0x8a93a6);
  const a = iso(gx, gy);
  const b = iso(gx + 1.8, gy);
  const c = iso(gx + 1.8, gy + 1.0);
  const d = iso(gx, gy + 1.0);
  // tilted towards the sky: the back edge higher
  g.poly([a.x, a.y - 26, b.x, b.y - 26, c.x, c.y - 10, d.x, d.y - 10]).fill(0x34477f);
  for (let t = 1; t < 4; t++) {
    const p = { x: a.x + ((b.x - a.x) * t) / 4, y: a.y - 26 + ((b.y - a.y) * t) / 4 };
    const q = { x: d.x + ((c.x - d.x) * t) / 4, y: d.y - 10 + ((c.y - d.y) * t) / 4 };
    g.moveTo(p.x, p.y).lineTo(q.x, q.y).stroke({ width: 1, color: 0x7d93cc, alpha: 0.7 });
  }
  g.moveTo((a.x + d.x) / 2, (a.y + d.y) / 2 - 18).lineTo((b.x + c.x) / 2, (b.y + c.y) / 2 - 18).stroke({ width: 1, color: 0x7d93cc, alpha: 0.7 });
}

export function tank(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.3, 1.3);
  block(g, gx, gy, 1.3, 1.3, 6, 0x8a93a6);
  block(g, gx + 0.05, gy + 0.05, 1.2, 1.2, 40, 0xf4f6f9, 6);
  block(g, gx + 0.35, gy + 0.35, 0.5, 0.5, 4, 0xc3cad6, 46);
}

export function planter(g: Graphics, gx: number, gy: number, done: boolean) {
  shadow(g, gx, gy, 3.2, 1.4);
  block(g, gx, gy, 3.2, 1.4, 16, WOOD);
  block(g, gx + 0.1, gy + 0.1, 3.0, 1.2, 2, SOIL, 16);
  // rows of greens; a finished session's bed has been harvested
  for (let x = 0.35; x < 3.0; x += 0.55) {
    for (const y of [0.4, 0.95]) {
      const c = iso(gx + x, gy + y);
      const up = 18;
      if (done) {
        g.circle(c.x, c.y - up + 2, 2).fill(0x8a6a4a);
        continue;
      }
      g.poly([c.x - 7, c.y - up, c.x, c.y - up + 3, c.x, c.y - up - 12]).fill(0x5cb37a);
      g.poly([c.x + 7, c.y - up, c.x, c.y - up + 3, c.x, c.y - up - 12]).fill(0x3f9460);
      if ((x * 10) % 3 < 1) g.circle(c.x + 3, c.y - up - 6, 2.2).fill(0xe0704f);
    }
  }
}






/** The parasol table; paper: the morning Slack summary lying on it (fresh = not read yet, with a coffee). */
export function parasol(g: Graphics, gx: number, gy: number, paper: 'none' | 'fresh' | 'read' = 'none') {
  shadow(g, gx, gy, 1.2, 1.2);
  block(g, gx + 0.2, gy + 0.2, 0.8, 0.8, 4, 0xf4f6f9, 14);
  block(g, gx + 0.55, gy + 0.55, 0.1, 0.1, 14, 0x8a93a6);
  if (paper !== 'none') {
    // the folded newspaper: white sheets, a coloured masthead and text lines
    block(g, gx + 0.28, gy + 0.62, 0.46, 0.3, 1.5, 0xffffff, 18);
    const a = iso(gx + 0.3, gy + 0.64);
    const b = iso(gx + 0.72, gy + 0.64);
    const d = iso(gx + 0.3, gy + 0.9);
    const lift = 19.5;
    const at = (u: number, v: number) => [a.x + (b.x - a.x) * u + (d.x - a.x) * v, a.y + (b.y - a.y) * u + (d.y - a.y) * v - lift];
    g.poly([...at(0, 0), ...at(1, 0), ...at(1, 0.22), ...at(0, 0.22)]).fill(paper === 'fresh' ? 0x7b3f8c : 0xa6a0b4);
    for (const v of [0.4, 0.6, 0.8]) g.moveTo(...(at(0.08, v) as [number, number])).lineTo(...(at(0.92, v) as [number, number])).stroke({ width: 1, color: 0xc2c8d4 });
    if (paper === 'fresh') block(g, gx + 0.8, gy + 0.32, 0.14, 0.14, 5, 0xffffff, 18); // a coffee
  }
  const c = iso(gx + 0.6, gy + 0.6);
  g.moveTo(c.x, c.y - 18).lineTo(c.x, c.y - 62).stroke({ width: 2, color: 0x8a93a6 });
  g.poly([c.x - 46, c.y - 52, c.x, c.y - 74, c.x + 46, c.y - 52, c.x, c.y - 40]).fill(0xf08c3a);
  g.poly([c.x - 46, c.y - 52, c.x, c.y - 74, c.x, c.y - 40]).fill(tint(0xf08c3a, 0.25));
  for (const [dx, dy] of [[-34, 6], [34, 6]]) block(g, gx + 0.6 + dx / 64, gy + 0.6 + dy / 32, 0.35, 0.35, 10, 0x7f95c9);
}




/** Four hives at most: as many projects as may run at once by default. */







/** A sun lounger on the deck. */
function lounger(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 2.2, 0.8);
  block(g, gx + 0.1, gy + 0.1, 0.1, 0.1, 6, 0x8a93a6);
  block(g, gx + 1.9, gy + 0.6, 0.1, 0.1, 6, 0x8a93a6);
  block(g, gx, gy, 1.6, 0.8, 3, 0xf4f6f9, 6);
  block(g, gx + 1.6, gy, 0.6, 0.8, 10, 0xf4f6f9, 6); // the raised back
  block(g, gx + 0.2, gy + 0.1, 1.2, 0.6, 1, 0x7fb8e0, 9); // a towel
}
