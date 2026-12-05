// The roof garden: my own Claude work, seen from above. Each 1:1 chat is a
// planter with a gardener; each multi-agent project is a beehive whose robot
// bees are its agents, with a robot dog at the door for the approvals. The
// garden's tools stand about the roof: the team board, the tool shed (the
// settings) and the antenna (MCP servers). Only I see it, and only once it
// is turned on.

import { Container, Graphics, type FederatedPointerEvent } from 'pixi.js';
import type { Scene } from '../scene';
import type { Look } from '../avatars';
import { type BeeState, type HiveView, type RunView, clock, kTok, nowLine } from '../roofmodel';
import { type ChatView, folderName, openChatId, today } from '../roofchat';
import { isSlackChat, slackSeen } from '../roofslack';
import { grid, ROW_GAP, PAD, STOREY, iso } from './grid';
import { INK, TAGS, shade, tint } from './palette';
import { label, block, shadow, floorPoly, tree, hedge, person } from './props';
import { GONE, CALM } from './parts';
import { confirmAction, h } from '../ui';
import { openWindows, roofWindow, updateWindow } from '../roofwin';
import { dropStage, hiveStage } from '../roofhive';

// ---- what the roof shows ------------------------------------------------------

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

const CHAT_TEXT: Record<GardenerState, string> = { think: '답 쓰는 중', tool: '작업 중', wait: '승인 대기', idle: '' };
const BEE_TEXT: Record<BeeState, string> = { think: '생각 중', tool: '작업 중', wait: '기다림', idle: '쉬는 중' };
const TASK_TEXT: Record<HiveView['tasks'][number]['state'], string> = { planned: '계획', running: '진행', done: '완료', blocked: '막힘' };

// ---- the card a click opens ------------------------------------------------------

let card: HTMLElement | null = null;
const shut = () => {
  card?.remove();
  card = null;
};
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => e.key === 'Escape' && shut());
  document.addEventListener('pointerdown', (e) => card && !card.contains(e.target as Node) && shut(), true);
}
function open(e: FederatedPointerEvent, ...body: (HTMLElement | null)[]) {
  shut();
  card = h('div', { class: 'roof-card', role: 'dialog' }, h('button', { class: 'close', 'aria-label': '닫기', onclick: shut }, '×'), ...body);
  document.body.append(card);
  const r = card.getBoundingClientRect();
  card.style.left = `${Math.min(window.innerWidth - r.width - 12, Math.max(12, e.clientX + 14))}px`;
  card.style.top = `${Math.min(window.innerHeight - r.height - 12, Math.max(12, e.clientY - 20))}px`;
}

const ago = (ms: number) => (ms < 60_000 ? '방금' : ms < 3600_000 ? `${Math.round(ms / 60_000)}분 전` : ms < 86400_000 ? `${Math.round(ms / 3600_000)}시간 전` : `${Math.round(ms / 86400_000)}일 전`);

/** The chats beyond the planters, from the seedling shelf. */
function shelfCard(e: FederatedPointerEvent, chats: ChatView[], now: number) {
  open(
    e,
    h('h3', {}, '모종 선반'),
    h('p', { class: 'quiet' }, `화분에 다 놓지 못한 대화 ${chats.length}개`),
    h('ul', { class: 'roof-list' }, ...chats.map((c) => h('li', {}, h('button', { class: 'link rl-name', title: c.title, onclick: () => (shut(), roofActions.chat(c.id)) }, c.title), h('span', { class: 'quiet' }, `${folderName(c)} · ${ago(now - Date.parse(c.lastAt))}`)))),
  );
}

/** What a project window shows: changes in it are what redraws it. */
function projectSig(p: HiveView) {
  const v = p.run;
  return JSON.stringify([p.gate?.id, p.ask?.id, p.agents.map((a) => a.state), p.tasks.map((t) => t.state), v.messages.length, Math.round(p.budget * 100), v.mcpIssues, nowLine(v), v.ended]);
}

/** Opens the window of a project (a hive), or brings it forward. */
function projectWin(p: HiveView) {
  roofWindow(`run:${p.id}`, p.name, projectSig(p), () => projectBody(p), { wide: true, onClose: () => dropStage(p.id) });
}

/** Draws open project windows again with the latest state; a finished one says so. */
function refreshProjects(hives: HiveView[], done: RunView[]) {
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
    v.mcpIssues?.length ? h('p', { class: 'task-blocked' }, `MCP 서버를 쓰지 못하는 에이전트가 있습니다: ${v.mcpIssues.join(', ')}. 안테나에서 로그인이나 연결을 확인하세요.`) : null,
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
function liftCard(e: FederatedPointerEvent, runs: RunView[]) {
  const state = (v: RunView) => (v.queued ? '대기' : !v.ended ? '진행 중' : v.ended !== 'done' ? (v.ended === 'canceled' ? '중지' : '오류') : v.posted ? '메모 올림' : v.result ? '결과 메모 대기' : '결과 없음');
  open(
    e,
    h('h3', {}, '화물 리프트'),
    h('p', { class: 'quiet' }, '티켓 창 위쪽의 "옥상에 맡기기"로 티켓을 Claude 팀에 맡깁니다. 끝나면 결과를 내부 메모 초안으로 보여 드립니다.'),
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
function storeCard(e: FederatedPointerEvent, done: RunView[]) {
  const why: Record<string, string> = { done: '완료', canceled: '중지', error: '오류' };
  open(
    e,
    h('h3', {}, '꿀 창고'),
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
const TURF = 0xd5e8c9;
const WOOD = 0xb98a5a;
const SOIL = 0x6b4a33;
const HIVE = 0xf1d38a;
const METAL = 0xb7bfcc;

/** Draws the roof garden. Returns what moves on it, called every frame. */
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

  // the back: stairs up, solar panels, a water tank and the cargo lift
  add(1.5, 1.5, (g) => {
    shadow(g, 0.3, 0.3, 2.6, 2.2);
    block(g, 0.3, 0.3, 2.6, 2.2, 54, 0xeef1f5);
    block(g, 0.2, 0.2, 2.8, 2.4, 5, 0xd5dbe5, 54);
    const a = iso(0.9, 2.5);
    const b = iso(1.9, 2.5);
    g.poly([a.x, a.y, b.x, b.y, b.x, b.y - 36, a.x, a.y - 36]).fill(0x8fa3c2); // the door
  }, () => s.onCore?.('stairs')); // down to the top floor
  for (let i = 0; i < 4; i++) add(5.6 + i * 2.1, 0.9, (g) => solar(g, 4.6 + i * 2.1, 0.3));
  add(14.2, 1.2, (g) => tank(g, 13.6, 0.5));
  add(23, 1.6, (g) => {
    shadow(g, 21.7, 0.3, 2.6, 2.4);
    block(g, 21.7, 0.3, 2.6, 2.4, 6, 0x9aa3b5); // the platform
    for (const [x, y] of [[21.7, 0.3], [24.1, 0.3], [21.7, 2.5], [24.1, 2.5]]) block(g, x, y, 0.2, 0.2, 60, 0x7d8799, 6);
    block(g, 21.7, 0.3, 2.6, 2.4, 4, 0xf0a54a, 62); // the top frame
    block(g, 22.3, 0.9, 0.9, 0.9, 24, 0xd9a866, 6); // a ticket box on its way up
  }, (e) => liftCard(e, data.lifted));
  // the garden's tools: the antenna (MCP servers) and the tool shed (settings) at the back
  const mast = add(16.0, 1.0, (g) => antenna(g, 15.8, 0.8), () => roofActions.mcp());
  mast.hitArea = mast.getLocalBounds().rectangle; // thin lines: the whole mast answers a click
  s.tag('안테나 · MCP 서버', 16.1, 1.1, 92, data.ready);
  add(18.6, 1.2, (g) => toolShed(g, 17.6, 0.4), () => roofActions.settings());
  s.tag('공구 창고 · 설정', 18.6, 1.4, 50, data.ready);
  s.tag('계단', 1.6, 2.6, 66, false);
  const due = data.lifted.filter((v) => v.ended === 'done' && v.result && !v.posted).length;
  s.tag(due ? `화물 리프트 · 올릴 결과 ${due}` : `화물 리프트 · 티켓 맡기기${data.lifted.some((v) => !v.ended) ? ' · 진행 중' : ''}`, 23, 2.8, 78, due > 0);
  s.tag(`태양광 · 오늘 ${kTok(data.today)} 토큰`, 8.6, 1.4, 40, false);

  // the left: one planter for each 1:1 chat, a gardener at work while it answers
  s.tag('1:1 대화', 3.0, 13.5, 2, true);
  const news = data.chats.find(isSlackChat); // the morning Slack summary
  const potted = data.chats.filter((c) => c !== news); // the Slack summary sits at the parasol table
  const beds = potted.slice(-BEDS); // the newest ones; the rest wait on the shelf
  const shelved = potted.slice(0, Math.max(0, potted.length - BEDS));
  const bedAt = (i: number) => ({ gx: 0.6 + (i % 2) * 4.7, gy: 4.0 + Math.floor(i / 2) * 3.1 });
  beds.forEach((c, i) => {
    const { gx, gy } = bedAt(i);
    const tap = () => roofActions.chat(c.id);
    const quiet = !c.busy && data.now - Date.parse(c.lastAt) > 86400_000; // nobody has tended it for a day
    add(gx + 1.6, gy + 0.7, (g) => planter(g, gx, gy, quiet), tap);
    const name = (c.title.length > 14 ? c.title.slice(0, 13) + '…' : c.title) + (c.busy || c.gate ? '' : ` · ${ago(data.now - Date.parse(c.lastAt))}`);
    const sign = s.tag(name, gx + 0.9, gy + 0.2, 40, false);
    if (quiet) sign.alpha = 0.7;
    // the gardener: at the bed's right end, working while it answers, resting on a stool between turns
    const spot = { gx: gx + 3.65, gy: gy + 0.8 };
    const at = iso(spot.gx, spot.gy);
    const look: Look = { body: [0x3f9c63, 0x2f9a9a, 0xc79a2a, 0x5d6b7e][i % 4], hair: 0x2b3550, style: 'cap' };
    const sits = c.state === 'idle';
    const who = add(spot.gx, spot.gy, (g) => {
      if (sits) block(g, -0.16, -0.16, 0.32, 0.32, 7, WOOD); // a stool
      person(g, look, false, sits ? 2 : 0, false); // seated, not tired
    }, tap);
    who.zIndex = (spot.gx + spot.gy) * 100 + 50;
    who.position.set(at.x, at.y);
    const kit = new Graphics();
    kit.label = 'prop';
    kit.position.set(at.x, at.y);
    kit.zIndex = who.zIndex + 1;
    s.things.addChild(kit);
    if (c.state === 'wait') {
      // the question mark in its bubble: drawn once, the bubble pulses under it
      const q = label('!', 12, 0xc7352f, '700');
      q.position.set(22 - q.width / 2, -58 - q.height / 2);
      kit.addChild(q);
    }
    const text = CHAT_TEXT[c.state] + (c.tool && c.state === 'tool' ? ` · ${c.tool}` : '');
    if (text) {
      const said = s.tag(text, spot.gx, spot.gy, 0, c.state === 'wait');
      said.position.set(at.x - said.width / 2, at.y - (sits ? 66 : 80));
    }
    moving.push((_ms, T) => gardener(kit, c.state, T + i * 1.7));
  });
  // the next free bed: where a new chat is started
  if (beds.length < BEDS) {
    const { gx, gy } = bedAt(beds.length);
    const tap = data.ready ? () => roofActions.newChat() : undefined;
    add(gx + 1.6, gy + 0.7, (g) => {
      shadow(g, gx, gy, 3.2, 1.4);
      block(g, gx, gy, 3.2, 1.4, 16, tint(WOOD, 0.35));
      block(g, gx + 0.1, gy + 0.1, 3.0, 1.2, 2, tint(SOIL, 0.25), 16);
    }, tap);
    s.tag(data.ready ? '＋ 새 대화' : `준비 중 · ${data.problem ?? '여는 중'}`, gx + 1.6, gy + 0.7, 40, data.ready);
  }
  if (shelved.length) {
    add(8.9, 12.9, (g) => seedlings(g, 8.4, 12.5), (e) => shelfCard(e, shelved.reverse(), data.now));
    s.tag(`모종 선반 · 대화 ${shelved.length}개 더`, 8.9, 12.9, 40, false);
  }

  // the right: a beehive for each project, its flowers its tasks (four slots: the running limit)
  s.tag('멀티 에이전트 프로젝트', 17.6, 12.9, 2, true);
  const slot = (i: number) => ({ hx: 11.8 + (i % 2) * 5.6, hy: 4.4 + Math.floor(i / 2) * 4.8 });
  data.hives.slice(0, HIVES).forEach((p, i) => {
    const { hx, hy } = slot(i);
    const tap = () => projectWin(p);
    add(hx, hy, (g) => {
      g.poly(floorPoly(hx - 2.0, hy - 1.8, 4.6, 4.4)).fill(TURF);
      g.poly(floorPoly(hx - 1.8, hy - 1.6, 4.2, 4.0)).fill(tint(TURF, 0.25));
    }).zIndex = -1;
    // the flowers round the hive: a bud, a flower open, a honey jar, a wilted one
    const spots = flowerSpots(hx, hy, p.tasks.length);
    p.tasks.forEach((t, k) => add(spots[k].gx, spots[k].gy, (g) => flower(g, spots[k].gx, spots[k].gy, t.state, TAGS[p.agents.find((a) => a.role === t.role)?.colour ?? 'gray']), tap));
    add(hx + 0.6, hy + 0.6, (g) => hive(g, hx, hy), tap);
    add(hx + 2.1, hy + 1.8, (g) => honey(g, hx + 1.9, hy + 1.6, p.budget), tap);
    const done = p.tasks.filter((t) => t.state === 'done').length;
    s.tag(`${p.name.length > 18 ? p.name.slice(0, 17) + '…' : p.name}${p.tasks.length ? ` · ${done}/${p.tasks.length}` : ''}`, hx + 0.6, hy + 0.6, 70, false);
    s.tag(`예산 ${Math.round(p.budget * 100)}%`, hx + 2.15, hy + 1.85, 44, false);
    // the robot dog at the door: lying down, or up and calling when an approval or a question waits
    const calling = !!p.gate || !!p.ask;
    const dogAt = iso(hx - 0.6, hy + 2.3);
    const dog = add(hx - 0.6, hy + 2.3, () => {}, tap);
    dog.position.set(dogAt.x, dogAt.y);
    dog.zIndex = (hx + hy + 1.7) * 100;
    if (calling) {
      const call = s.tag(p.gate ? '승인 대기' : '질문', hx - 0.6, hy + 2.3, 0, true);
      call.position.set(dogAt.x - call.width / 2, dogAt.y - 52);
    }
    moving.push((_ms, T) => robotDog(dog, calling, T));
    // the bees
    const beeLayer = new Container();
    beeLayer.label = 'prop';
    beeLayer.zIndex = 1e6;
    s.things.addChild(beeLayer);
    const top = iso(hx + 0.6, hy + 0.6);
    const door = iso(hx + 0.6, hy + 1.25);
    const bees = p.agents.map((a, k) => {
      const b = robotBee(a);
      b.eventMode = 'static';
      b.cursor = 'pointer';
      b.on('pointertap', tap);
      beeLayer.addChild(b);
      const f = a.task !== undefined ? spots[a.task] : null;
      const home = a.state === 'tool' && f ? iso(f.gx, f.gy) : a.state === 'wait' ? door : top;
      return { b, a, home, phase: k * 2.1 + i };
    });
    // now and then one bee carries a message to another: a dotted trail behind it
    const trail = new Graphics();
    beeLayer.addChild(trail);
    let flight = { from: 0, to: 1, t: 0, next: 2.5 + i * 1.5 };
    const placeOf = (k: number, T: number) => {
      const { a, home, phase } = bees[k];
      if (a.state === 'think') return { x: home.x + Math.cos(T * 0.8 + phase) * 30, y: home.y - 70 + Math.sin(T * 1.3 + phase) * 8 };
      if (a.state === 'tool') return { x: home.x, y: home.y - 44 + Math.sin(T * 5 + phase) * 1.2 };
      return { x: home.x + (k - 1) * 10, y: home.y - 18 };
    };
    moving.push((ms, T) => {
      flight.next -= ms / 1000;
      if (flight.next <= 0 && flight.t === 0 && bees.length > 1) {
        const from = Math.floor(Math.random() * bees.length);
        flight = { from, to: (from + 1 + Math.floor(Math.random() * (bees.length - 1))) % bees.length, t: 0.0001, next: 0 };
      }
      trail.clear();
      bees.forEach((x, k) => {
        let p = placeOf(k, T);
        if (k === flight.from && flight.t > 0) {
          // out to the other bee and back
          flight.t = Math.min(1, flight.t + ms / 2600);
          const q = placeOf(flight.to, T);
          const u = flight.t < 0.5 ? flight.t * 2 : 2 - flight.t * 2;
          const lift = Math.sin(u * Math.PI) * 40;
          const at = (v: number) => ({ x: p.x + (q.x - p.x) * v, y: p.y + (q.y - p.y) * v - Math.sin(v * Math.PI) * 40 });
          for (let v = 0; v < u; v += 0.06) {
            const d = at(v);
            trail.circle(d.x, d.y, 1.4).fill({ color: TAGS[x.a.colour], alpha: 0.7 * (1 - Math.abs(flight.t - 0.5)) });
          }
          p = { x: p.x + (q.x - p.x) * u, y: p.y + (q.y - p.y) * u - lift };
          if (flight.t >= 1) flight = { from: 0, to: 1, t: 0, next: 3 + Math.random() * 3 };
        }
        x.b.position.set(p.x, p.y);
        const wings = x.b.getChildByLabel('wings');
        const flying = x.a.state === 'think' || (k === flight.from && flight.t > 0);
        if (wings) wings.scale.y = CALM ? 1 : flying || x.a.state === 'tool' ? 0.45 + 0.55 * Math.abs(Math.sin(T * 38 + k)) : 0.35;
      });
    });
  });

  // the next free slot: where a new project is started (or why it cannot be)
  if (data.hives.length < HIVES) {
    const { hx, hy } = slot(data.hives.length);
    const tap = data.ready ? () => roofActions.create() : undefined;
    add(hx, hy, (g) => {
      g.poly(floorPoly(hx - 2.0, hy - 1.8, 4.6, 4.4)).fill({ color: TURF, alpha: 0.55 });
      hive(g, hx, hy, true);
    }, tap);
    s.tag(data.ready ? '＋ 새 프로젝트' : `준비 중 · ${data.problem ?? '여는 중'}`, hx + 0.6, hy + 0.6, 60, data.ready);
  }
  // projects waiting their turn: empty hives with no bees yet
  data.queued.slice(0, 3).forEach((v, i) => {
    const qx = 23.0;
    const qy = 4.6 + i * 2;
    add(qx, qy, (g) => hive(g, qx, qy, true));
    s.tag(`대기 ${i + 1} · ${(v.title || '프로젝트').slice(0, 12)}`, qx + 0.6, qy + 0.6, 52, false);
  });
  if (data.queued.length > 3) s.tag(`대기 +${data.queued.length - 3}`, 23.6, 10.4, 20, false);
  // the team board beside the hives: the teams a project starts from
  add(12.4, 13.0, (g) => board(g, 11.6, 12.8), () => roofActions.teams());
  s.tag('팀 게시판 · 팀 관리', 12.4, 13.0, 62, data.ready);
  // the guideline shelf at the front of the deck: rules a project or a chat follows
  add(4.4, 12.4, (g) => shelf(g, 3.8, 12.0), () => roofActions.guides());
  s.tag('지침 서가', 4.4, 12.3, 58, data.ready);
  // the seed cabinet beside it: my Claude Code skills
  add(14.9, 12.9, (g) => seedCabinet(g, 14.3, 12.5), () => roofActions.skills());
  s.tag('씨앗 보관함 · 스킬', 14.9, 12.9, 52, data.ready);
  // the honey store: finished projects
  if (data.done.length) {
    const tap = (e: FederatedPointerEvent) => storeCard(e, data.done);
    add(21.4, 12.0, (g) => shed(g, 20.6, 11.3), tap);
    s.tag(`꿀 창고 · ${data.done.length}`, 21.4, 12.0, 46, false);
  }

  // the front: a table under a parasol, hedges and trees along the rail
  // the parasol table: the morning Slack summary, or where to set it up
  const fresh = !!news && news.ranDay === today(new Date(data.now)) && !news.busy && slackSeen() !== news.ranDay && openChatId() !== news.id;
  add(5.8, 2.6, (g) => parasol(g, 5.2, 2.0, !news || !news.lines.some((l) => l.who === 'bot') ? 'none' : fresh ? 'fresh' : 'read'), () => roofActions.slack());
  s.tag(!news ? '파라솔 · 아침 슬랙 요약 만들기' : news.gate ? '슬랙 요약 · 승인 대기' : news.busy ? '슬랙 요약 · 읽는 중' : fresh ? '슬랙 요약 · 오늘 도착' : news.routine ? `슬랙 요약 · 매일 ${news.routine.at}` : '슬랙 요약', 5.8, 2.6, 80, fresh || !!news?.gate || (!news && data.ready));
  add(7.5, 13.3, (g) => hedge(g, 5.2, 13.2, 'x', 4.4));
  add(0.4, 13, (g) => tree(g, 0.1, 12.6));
  add(24.4, 13.2, (g) => tree(g, 24.1, 12.8));
  add(19.6, 13.4, (g) => hedge(g, 17.4, 13.3, 'x', 4.0));

  s.plate('R 옥상 정원', 3.4, 0.1);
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

function solar(g: Graphics, gx: number, gy: number) {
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

function tank(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.3, 1.3);
  block(g, gx, gy, 1.3, 1.3, 6, 0x8a93a6);
  block(g, gx + 0.05, gy + 0.05, 1.2, 1.2, 40, 0xf4f6f9, 6);
  block(g, gx + 0.35, gy + 0.35, 0.5, 0.5, 4, 0xc3cad6, 46);
}

function planter(g: Graphics, gx: number, gy: number, done: boolean) {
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

/** The tool in a gardener's hands, drawn again each frame. */
function gardener(g: Graphics, state: GardenerState, T: number) {
  g.clear();
  if (state === 'think') {
    // a watering can, tipped, and drops falling into the bed
    const tip = CALM ? 0.3 : 0.25 + Math.sin(T * 2) * 0.12;
    const x = 9;
    const y = -18;
    g.roundRect(x, y - 6, 10, 8, 2).fill(0x6fa0d8);
    g.moveTo(x + 10, y - 3).lineTo(x + 17, y - 7 - tip * 10).stroke({ width: 2, color: 0x6fa0d8 });
    for (let k = 0; k < 3; k++) {
      const u = (T * 1.4 + k / 3) % 1;
      g.circle(x + 18 + k, y - 6 - tip * 10 + u * 18, 1.3).fill({ color: 0x6fb1e6, alpha: 1 - u });
    }
  } else if (state === 'tool') {
    // a shovel going in and out
    const dig = CALM ? 0 : Math.max(0, Math.sin(T * 4)) * 6;
    g.moveTo(10, -30 + dig).lineTo(14, -6 + dig).stroke({ width: 2, color: 0x8a6a4a });
    g.poly([11, -4 + dig, 17, -6 + dig, 17, 2 + dig, 13, 3 + dig]).fill(0x9aa3b5);
  } else if (state === 'wait') {
    // a hand up and a question, pulsing
    g.rect(8, -46, 4, 16).fill(0xf3d2b3);
    const r = CALM ? 9 : 9 + Math.sin(T * 4) * 1.5;
    g.circle(22, -58, r).fill(0xffffff).stroke({ width: 1.5, color: 0xc7352f });
    g.moveTo(17, -49).lineTo(14, -44).lineTo(20, -50).fill(0xffffff);
  }
}

/** Where a project's flowers stand: round the hive, leaving its door free. */
function flowerSpots(hx: number, hy: number, n: number) {
  const out: { gx: number; gy: number }[] = [];
  for (let k = 0; k < n; k++) {
    const a = Math.PI * (0.55 + (1.45 * k) / Math.max(1, n - 1)); // from the front-left, round the back, to the right
    out.push({ gx: hx + 0.6 + Math.cos(a) * 1.75, gy: hy + 0.6 + Math.sin(a) * 1.75 });
  }
  return out;
}

export function flower(g: Graphics, gx: number, gy: number, state: HiveView['tasks'][number]['state'], colour: number) {
  const c = iso(gx, gy);
  g.ellipse(c.x, c.y, 8, 4).fill({ color: 0x1b2233, alpha: 0.1 });
  if (state === 'done') {
    // a jar of honey: the task is finished
    block(g, gx - 0.15, gy - 0.15, 0.3, 0.3, 16, 0xe9a23b);
    block(g, gx - 0.17, gy - 0.17, 0.34, 0.34, 4, 0xf4f6f9, 16);
    return;
  }
  if (state === 'blocked') {
    // wilted: the stem bends over and the petals have browned
    g.moveTo(c.x, c.y).quadraticCurveTo(c.x + 2, c.y - 22, c.x + 10, c.y - 16).stroke({ width: 2, color: 0x8a8f6a });
    for (const [dx, dy] of [[9, -13], [13, -15], [11, -11]]) g.circle(c.x + dx, c.y + dy, 3).fill(0xa8835a);
    return;
  }
  g.moveTo(c.x, c.y).lineTo(c.x, c.y - 30).stroke({ width: 2.4, color: 0x3f9460 });
  g.poly([c.x, c.y - 12, c.x - 9, c.y - 17, c.x, c.y - 16]).fill(0x5cb37a);
  g.poly([c.x, c.y - 18, c.x + 8, c.y - 22, c.x, c.y - 21]).fill(0x3f9460);
  if (state === 'planned') {
    g.ellipse(c.x, c.y - 35, 4.5, 6.5).fill(0x7cc48f); // a bud
    g.ellipse(c.x - 1.5, c.y - 37, 1.6, 3).fill(tint(colour, 0.35));
    return;
  }
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    g.ellipse(c.x + Math.cos(a) * 7.5, c.y - 37 + Math.sin(a) * 4.8, 5.5, 4).fill(tint(colour, 0.2));
  }
  g.circle(c.x, c.y - 37, 4).fill(0xf2c14e);
}

/** A beehive: a stand, two boxes and a lid. An empty one waits for its project. */
export function hive(g: Graphics, gx: number, gy: number, empty = false) {
  const body = empty ? 0xd9dde4 : HIVE;
  shadow(g, gx, gy, 1.2, 1.2);
  block(g, gx + 0.05, gy + 0.05, 1.1, 1.1, 6, 0x8a6a4a);
  block(g, gx + 0.1, gy + 0.1, 1.0, 1.0, 17, body, 6);
  block(g, gx + 0.1, gy + 0.1, 1.0, 1.0, 17, shade(body, 0.04), 24);
  block(g, gx, gy, 1.2, 1.2, 6, empty ? 0xc3cad6 : 0xe9edf2, 41); // the lid
  // the door, low on the front-left face
  const a = iso(gx + 0.35, gy + 1.1);
  const b = iso(gx + 0.85, gy + 1.1);
  g.poly([a.x, a.y - 8, b.x, b.y - 8, b.x, b.y - 12, a.x, a.y - 12]).fill(0x3a2a20);
  if (!empty) {
    // a little antenna with a light on the lid: these are robot bees
    const t = iso(gx + 0.6, gy + 0.6);
    g.moveTo(t.x, t.y - 47).lineTo(t.x, t.y - 60).stroke({ width: 1.5, color: METAL });
    g.circle(t.x, t.y - 61, 2.2).fill(0x3fd08a);
  }
}

/** The project's budget: a jar of honey that empties as it is spent. */
export function honey(g: Graphics, gx: number, gy: number, used: number) {
  shadow(g, gx, gy, 0.5, 0.5);
  const H = 30;
  block(g, gx, gy, 0.5, 0.5, H, 0xeef4f8);
  block(g, gx + 0.04, gy + 0.04, 0.42, 0.42, Math.max(2, (H - 4) * (1 - used)), 0xe9a23b, 1);
  block(g, gx - 0.03, gy - 0.03, 0.56, 0.56, 4, 0xc79a2a, H);
}

/** The parasol table; paper: the morning Slack summary lying on it (fresh = not read yet, with a coffee). */
function parasol(g: Graphics, gx: number, gy: number, paper: 'none' | 'fresh' | 'read' = 'none') {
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

/** A robot bee: a striped body in its role's colour, wings and a tag. The lead is bigger, with a lamp. */
export function robotBee(a: HiveView['agents'][number]) {
  const c = new Container();
  const colour = TAGS[a.colour];
  const shadowG = new Graphics().ellipse(0, 30, 7, 2.5).fill({ color: 0x1b2233, alpha: 0.12 });
  const wings = new Graphics();
  wings.label = 'wings';
  wings.ellipse(-5, -9, 6, 4).fill({ color: 0xdfeeff, alpha: 0.85 }).stroke({ width: 1, color: 0x9fb8d8 });
  wings.ellipse(5, -9, 6, 4).fill({ color: 0xdfeeff, alpha: 0.85 }).stroke({ width: 1, color: 0x9fb8d8 });
  wings.pivot.set(0, -4);
  wings.position.set(0, -4);
  const body = new Graphics();
  body.ellipse(0, 0, 9, 6).fill(0xf2c14e);
  body.rect(-3.5, -5.6, 2.6, 11.2).fill(colour);
  body.rect(2, -5.2, 2.6, 10.4).fill(colour);
  body.circle(-9, -1, 4.2).fill(0x3a4256); // the head
  body.circle(-10.2, -2, 1.3).fill(0xffffff); // its eye
  if (a.lead) {
    body.moveTo(-10, -5).lineTo(-12, -12).stroke({ width: 1.2, color: 0x3a4256 });
    body.circle(-12, -13, 2).fill(0xf08c3a);
  }
  const t = label(a.short, 10, INK, '600');
  const tagG = new Graphics().roundRect(0, 0, t.width + 8, 15, 7.5).fill(0xffffff).stroke({ width: 1, color: colour });
  const tag = new Container();
  tag.addChild(tagG, t);
  t.position.set(4, (15 - t.height) / 2);
  tag.position.set(-(t.width + 8) / 2, -30);
  c.addChild(shadowG, body, wings, tag);
  if (a.lead) c.scale.set(1.25);
  return c;
}

/** The robot dog at a hive's door. With an approval waiting it stands and its lamp blinks. */
export function robotDog(g: Graphics, calling: boolean, T: number) {
  g.clear();
  const steel = 0xc3cad6;
  const dark = shade(steel, 0.35);
  g.ellipse(0, 1, 14, 5).fill({ color: 0x1b2233, alpha: 0.14 });
  const up = calling ? 8 : 2; // standing, or lying down
  if (calling) for (const lx of [-9, -4, 4, 9]) g.rect(lx, -up, 2.6, up).fill(dark);
  g.roundRect(-12, -up - 10, 22, 10, 3).fill(steel);
  g.rect(-12, -up - 4, 22, 4).fill(shade(steel, 0.15));
  // the head, at the front, with a lamp on top
  const bob = calling && !CALM ? Math.sin(T * 9) * 1.5 : 0;
  g.roundRect(8, -up - 17 + bob, 11, 9, 2.5).fill(steel);
  g.rect(15, -up - 14 + bob, 4, 3).fill(0x3a4256); // its visor
  const on = !calling || CALM || Math.sin(T * 7) > 0;
  g.circle(13, -up - 19 + bob, 2.4).fill(calling ? (on ? 0xc7352f : 0x7a2a2a) : 0x3fd08a);
  g.moveTo(-12, -up - 8).lineTo(-17, -up - 13 - (calling && !CALM ? Math.abs(Math.sin(T * 12)) * 3 : 0)).stroke({ width: 2.4, color: steel }); // the tail
  if (calling) {
    // barking: two arcs before the head
    const k = CALM ? 1 : (T * 2) % 1;
    for (const r of [6, 11]) g.arc(20, -up - 13 + bob, r + k * 3, -0.5, 0.5).stroke({ width: 1.5, color: 0xc7352f, alpha: 1 - k * 0.6 });
  }
}

/** The seedling shelf: the folders that have no planter now. */
function seedlings(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.0, 0.6);
  block(g, gx, gy, 1.0, 0.6, 4, WOOD, 10);
  block(g, gx, gy, 1.0, 0.6, 4, WOOD, 24);
  for (const [x, up] of [[0.2, 14], [0.5, 14], [0.8, 14], [0.3, 28], [0.7, 28]]) {
    block(g, gx + x - 0.08, gy + 0.22, 0.16, 0.16, 6, 0xb7795a, up);
    const c = iso(gx + x, gy + 0.3);
    g.poly([c.x - 4, c.y - up - 8, c.x, c.y - up - 6, c.x, c.y - up - 15]).fill(0x5cb37a);
    g.poly([c.x + 4, c.y - up - 8, c.x, c.y - up - 6, c.x, c.y - up - 15]).fill(0x3f9460);
  }
}

/** Four hives at most: as many projects as may run at once by default. */
const HIVES = 4;
const BEDS = 6;

/** The honey store: a small shed where finished projects are kept. */
function shed(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.6, 1.4);
  block(g, gx, gy, 1.6, 1.4, 30, 0xe9d3a6);
  block(g, gx - 0.1, gy - 0.1, 1.8, 1.6, 5, 0xc79a2a, 30);
  const a = iso(gx + 0.5, gy + 1.4);
  const b = iso(gx + 1.1, gy + 1.4);
  g.poly([a.x, a.y, b.x, b.y, b.x, b.y - 20, a.x, a.y - 20]).fill(0x8a6a4a); // the door
  for (const x of [0.2, 1.25]) block(g, gx + x, gy + 1.45, 0.25, 0.25, 9, 0xe9a23b); // jars outside
}

/** A lattice mast with a dish and a blinking light: the MCP servers. */
function antenna(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 0.6, 0.6);
  block(g, gx, gy, 0.6, 0.6, 4, 0x9aa3b5);
  const c = iso(gx + 0.3, gy + 0.3);
  const top = c.y - 70;
  g.moveTo(c.x - 6, c.y - 4).lineTo(c.x, top).lineTo(c.x + 6, c.y - 4).stroke({ width: 2, color: 0x7d8799 });
  for (let y = c.y - 14; y > top + 8; y -= 12) {
    const w = ((y - top) / (c.y - top)) * 6;
    g.moveTo(c.x - w, y).lineTo(c.x + w, y - 6).stroke({ width: 1, color: 0x9aa3b5 });
  }
  g.ellipse(c.x + 9, top + 22, 8, 11).fill(0xeef1f5).stroke({ width: 1.5, color: 0x9aa3b5 }); // the dish
  g.moveTo(c.x + 9, top + 22).lineTo(c.x + 17, top + 18).stroke({ width: 1.5, color: 0x7d8799 });
  g.circle(c.x, top - 2, 3).fill(0xe0704f); // the light
}

/** A small shed with a tool rack on its side: the settings. */
function toolShed(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 2.0, 1.6);
  block(g, gx, gy, 2.0, 1.6, 34, 0x6f8fa8);
  block(g, gx - 0.1, gy - 0.1, 2.2, 1.8, 5, 0x4f6a80, 34); // the roof
  const a = iso(gx + 0.6, gy + 1.6);
  const b = iso(gx + 1.4, gy + 1.6);
  g.poly([a.x, a.y, b.x, b.y, b.x, b.y - 24, a.x, a.y - 24]).fill(0x3c5266); // the door
  // a wrench and a rake on the front wall
  const w = iso(gx + 2.0, gy + 0.5);
  g.moveTo(w.x + 4, w.y - 8).lineTo(w.x + 4, w.y - 26).stroke({ width: 2, color: 0xc9ced8 });
  g.circle(w.x + 4, w.y - 27, 3).stroke({ width: 2, color: 0xc9ced8 });
  g.moveTo(w.x + 12, w.y - 4).lineTo(w.x + 12, w.y - 30).stroke({ width: 2, color: WOOD });
  g.moveTo(w.x + 8, w.y - 30).lineTo(w.x + 16, w.y - 30).stroke({ width: 2, color: 0x9aa3b5 });
}

/** A cork board on two legs with notes pinned on it: the teams. */
function board(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.6, 0.3);
  const l = iso(gx, gy + 0.2);
  const r = iso(gx + 1.6, gy + 0.2);
  for (const p of [l, r]) g.moveTo(p.x, p.y).lineTo(p.x, p.y - 22).stroke({ width: 2, color: WOOD });
  g.poly([l.x - 2, l.y - 20, r.x + 2, r.y - 20, r.x + 2, r.y - 46, l.x - 2, l.y - 46]).fill(0xc79a5a).stroke({ width: 2, color: WOOD });
  const notes = [0xfff3b0, 0xd5e8c9, 0xcfe1f7, 0xf6c9d8];
  notes.forEach((c, k) => {
    const t = (k + 0.5) / notes.length;
    const x = l.x + (r.x - l.x) * t;
    const y = l.y + (r.y - l.y) * t - 34 + (k % 2) * 4;
    g.rect(x - 5, y - 6, 10, 9).fill(c);
    g.circle(x, y - 5, 1.2).fill(0xc7352f);
  });
}

/** A cabinet of small drawers with seed packets on top: the skills. */
function seedCabinet(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.2, 0.8);
  block(g, gx, gy, 1.2, 0.8, 30, 0xb98a5a);
  // the drawers on its front, three rows of two, each with a knob
  const f0 = iso(gx, gy + 0.8);
  const f1 = iso(gx + 1.2, gy + 0.8);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 2; c++) {
      const a = { x: f0.x + ((f1.x - f0.x) * (c * 0.5 + 0.06)), y: f0.y + ((f1.y - f0.y) * (c * 0.5 + 0.06)) - 6 - r * 8 };
      const b = { x: f0.x + ((f1.x - f0.x) * (c * 0.5 + 0.44)), y: f0.y + ((f1.y - f0.y) * (c * 0.5 + 0.44)) - 6 - r * 8 };
      g.poly([a.x, a.y, b.x, b.y, b.x, b.y - 6, a.x, a.y - 6]).fill(0xd6ad7c);
      g.circle((a.x + b.x) / 2, (a.y + b.y) / 2 - 3, 1).fill(0x6b4a33);
    }
  }
  // seed packets standing on top
  const top = iso(gx + 0.6, gy + 0.4);
  [0xe0704f, 0x5cb37a, 0xd9b02f].forEach((c, k) => {
    const x = top.x - 10 + k * 9;
    const y = top.y - 30 - (k % 2) * 2;
    g.rect(x, y - 10, 7, 10).fill(c).stroke({ width: 1, color: 0xffffff, alpha: 0.6 });
  });
}

/** A small bookshelf of binders: the guidelines. */
function shelf(g: Graphics, gx: number, gy: number) {
  shadow(g, gx, gy, 1.2, 0.6);
  block(g, gx, gy, 1.2, 0.6, 34, 0x8a6a4a);
  const f0 = iso(gx, gy + 0.6);
  const f1 = iso(gx + 1.2, gy + 0.6);
  const colours = [0x34477f, 0xe0704f, 0x3f9c63, 0xd9b02f, 0x8b63c9, 0x2f9a9a];
  for (const row of [0, 1]) {
    colours.forEach((c, k) => {
      const t = 0.08 + k * 0.14;
      const x = f0.x + (f1.x - f0.x) * t;
      const y = f0.y + (f1.y - f0.y) * t - 4 - row * 15;
      const tall = 10 + ((k + row) % 3) * 1.5;
      g.poly([x, y, x + 5, y + 2.5, x + 5, y + 2.5 - tall, x, y - tall]).fill(c);
    });
  }
}
