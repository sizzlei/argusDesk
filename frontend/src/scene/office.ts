// The AI office: a floor of its own above the team's floors, where my
// Claude work happens. Each multi-agent project has one of four glass
// meeting rooms (the running limit; more wait on chairs in the corridor),
// its agents robots round the table and its Task sticky notes on the room's
// whiteboard. Each 1:1 chat is a desk where a robot sits and types while it
// answers. Approvals and questions go up on the notice board on the back
// wall. The office's rooms hold the settings: the plant room (settings), the
// comms rack (MCP servers), the library (skills), the binders (guidelines),
// the org chart (teams), the mail counter by the lift (tickets handed over)
// and the archive (finished projects). Only I see it.

import { Graphics, type FederatedPointerEvent } from 'pixi.js';
import type { Scene } from '../scene';
import type { HiveView, RunView } from '../roofmodel';
import { dayLabel, isJob, jobSeen } from '../roofjobs';
import { type ChatView, openChatId, today } from '../roofchat';
import { grid, ROW_GAP, PAD, iso } from './grid';
import { TAGS, shade, tint } from './palette';
import { block, shadow, floorPoly, tree, plant, cooler } from './props';
import { GONE, CALM } from './parts';
import { drawBuilding } from './building';
import { robot, ROBOT_H } from './robot';
import { h } from '../ui';
import { type RoofData, CHAT_TEXT, ago, liftCard, open, projectWin, refreshProjects, roofActions, shelfCard, shut, storeCard } from './roof';

export const OW = 25; // the office, in tiles
export const OD = 14;
const ROOMS = 4;
const DESKS = 6;
export const WOOD = 0xc79a6a;
const DESK = 0xe8dcc8;
const CARPET = 0xe4e9f0;
export const ROOM = { work: 0xeaf1fb, hot: 0xfbeedd, stuck: 0xf9e1df, empty: 0xeef0f3 };
const QUIET_MS = 86400_000; // a chat nobody has used for a day: its robot rests on the roof

/** A chat whose robot has gone up to rest: nothing running, nothing waiting, a day quiet. */
export const resting = (c: ChatView, now: number) => !c.busy && !c.gate && now - Date.parse(c.lastAt) > QUIET_MS;

/** What waits for me in the office: approvals and questions, from rooms and desks. */
export function waitingOf(data: RoofData) {
  const out: { what: string; where: string; open: () => void }[] = [];
  for (const p of data.hives) {
    if (p.gate) out.push({ what: `승인 · ${p.gate.tool}`, where: p.name, open: () => projectWin(p) });
    if (p.ask) out.push({ what: '질문', where: p.name, open: () => projectWin(p) });
  }
  for (const c of data.chats) if (c.gate) out.push({ what: `승인 · ${c.gate.tool}`, where: c.title, open: () => roofActions.chat(c.id) });
  return out;
}

/** The notice board's card: every approval and question waiting, each opening where it waits. */
function boardCard(e: FederatedPointerEvent, data: RoofData) {
  const list = waitingOf(data);
  open(
    e,
    h('h3', {}, '알림판'),
    h('p', { class: 'quiet' }, list.length ? `기다리는 승인·질문 ${list.length}개` : '기다리는 승인이나 질문이 없습니다.'),
    list.length ? h('ul', { class: 'roof-list' }, ...list.map((w) => h('li', {}, h('b', {}, w.what), h('span', { class: 'quiet rl-name', title: w.where }, w.where), h('button', { class: 'link', onclick: () => (shut(), w.open()) }, '열기')))) : null,
  );
}

/** Draws the AI office. Returns what moves on it, called every frame. */
export function drawOffice(s: Scene, floors: number, data: RoofData): (ms: number, T: number) => void {
  s.ground.removeChildren().forEach((c) => c.destroy(GONE));
  s.signs.removeChildren().forEach((c) => c.destroy(GONE));
  s.things.children.filter((c) => c.label === 'prop').forEach((c) => c.destroy(GONE));
  s.forgetFloor();
  refreshProjects(data.hives, data.done);
  s.lampLayer.removeChildren().forEach((c) => c.destroy(GONE));
  grid.rowDepths = [OD];
  grid.rowGap = ROW_GAP;
  drawBuilding(s, OW, OD, 1, 1, floors, 'AI 사무실', floors + 1);
  s.officeSpots.clear();
  const spot = <T extends Graphics>(name: string, g: T) => (s.officeSpots.set(name, g), g);

  const floor = new Graphics();
  floor.poly(floorPoly(0, 0, OW, OD)).fill(CARPET);
  floor.poly(floorPoly(0.9, 2.4, 9.4, 10.6)).fill(0xdbe3ee); // the open desks
  for (let x = 1.4; x < 10.2; x += 0.9) {
    const a = iso(x, 2.4);
    const b = iso(x, 13.0);
    floor.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 1, color: 0x8a9ab5, alpha: 0.1 });
  }
  s.ground.addChild(floor);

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
  /** A robot of its own, redrawn by `pose` each frame when it moves. */
  const bot = (gx: number, gy: number, tap?: () => void) => {
    const g = add(gx, gy, () => {}, tap ? () => tap() : undefined);
    const p = iso(gx, gy);
    g.position.set(p.x, p.y);
    g.zIndex = (gx + gy) * 100 + 50;
    return g;
  };
  const moving: ((ms: number, T: number) => void)[] = [];

  // ---- the back wall: the plant room, the comms rack, the notice board, the archive, the mail counter
  add(3.9, 0.0, (g) => plantRoom(g, 3.2, -0.62), () => roofActions.settings());
  s.tag('설비실 · 설정', 3.6, 0.2, 40, false);
  const rackG = spot('rack', add(5.9, 0.0, () => {}, () => roofActions.mcp()));
  s.tag('통신 랙 · MCP 서버', 5.9, 0.1, 86, false);
  moving.push((_ms, T) => commsRack(rackG, 5.3, -0.62, T));
  const waits = waitingOf(data);
  const boardG = spot('board', add(9.2, 0.0, () => {}, (e) => boardCard(e, data)));
  moving.push((_ms, T) => noticeBoard(boardG, 7.2, 11.2, -0.66, waits.length, T));
  s.tag(waits.length ? `알림판 · 승인·질문 ${waits.length}` : '알림판 · 기다리는 것 없음', 9.2, -0.66, 96, waits.length > 0);
  if (data.done.length) {
    add(12.5, 0.0, (g) => archive(g, 11.9, -0.62, data.done.length), (e) => storeCard(e, data.done));
    s.tag(`문서 보관함 · ${data.done.length}`, 12.4, 0.0, 66, false);
  } else add(12.5, 0.0, (g) => archive(g, 11.9, -0.62, 0));
  const due = data.lifted.filter((v) => v.ended === 'done' && v.result && !v.posted).length;
  spot('mail', add(20.8, 0.3, (g) => mailCounter(g, 19.6, -0.3, data.lifted), (e) => liftCard(e, data.lifted)));
  s.tag(due ? `우편실 · 올릴 결과 ${due}` : `우편실 · 맡긴 티켓${data.lifted.some((v) => !v.ended) ? ' · 진행 중' : ''}`, 20.8, 0.3, 46, due > 0);

  // ---- the left wall: the library, the binders, the org chart
  add(-0.3, 4.0, (g) => library(g, -0.62, 3.1), () => roofActions.skills());
  s.tag('자료실 · 스킬', -0.3, 4.0, 74, false);
  add(-0.3, 6.2, (g) => binders(g, -0.62, 5.6), () => roofActions.guides());
  s.tag('규정 바인더 · 지침', -0.3, 6.2, 56, false);
  add(-0.3, 8.6, (g) => orgChart(g, -0.66, 7.6, 9.6), () => roofActions.teams());
  s.tag('조직도 · 팀 관리', -0.3, 8.6, 82, false);

  // ---- the open desks: one 1:1 chat each, a robot at work while it answers
  const jobs = data.chats.filter(isJob); // repeated jobs: binders by the printer, not desks
  const desks = data.chats.filter((c) => !isJob(c));
  const shown = desks.slice(-DESKS);
  const filed = desks.slice(0, Math.max(0, desks.length - DESKS));
  const deskAt = (i: number) => ({ gx: 1.6 + (i % 2) * 4.4, gy: 3.0 + Math.floor(i / 2) * 3.2 });
  shown.forEach((c, i) => {
    const { gx, gy } = deskAt(i);
    const tap = () => roofActions.chat(c.id);
    const away = resting(c, data.now);
    const screen = add(gx + 1.2, gy + 0.5, () => {}, tap);
    if (i === 0) spot('desk', screen);
    const text = c.gate ? '승인 대기' : CHAT_TEXT[c.state] + (c.tool && c.state === 'tool' ? ` · ${c.tool}` : '');
    const name = (c.title.length > 14 ? c.title.slice(0, 13) + '…' : c.title) + (text ? ` · ${text}` : ` · ${ago(data.now - Date.parse(c.lastAt))}`);
    const sign = s.tag(name.length > 30 ? name.slice(0, 29) + '…' : name, gx + 1.1, gy + 0.2, 72, !!c.gate);
    // the chair, and its robot unless it is resting on the roof
    add(gx + 0.75, gy + 1.45, (g) => chair(g, gx + 0.55, gy + 1.25), tap);
    if (away) {
      sign.alpha = 0.7;
      s.tag('옥상에서 쉬는 중', gx + 0.8, gy + 1.5, 26, false).alpha = 0.8;
      moving.push(() => deskTop(screen, gx, gy, 'off', 0));
      return;
    }
    const r = bot(gx + 0.8, gy + 1.5, tap);
    const colour = [0x3f9c63, 0x2f9a9a, 0xc79a2a, 0x5d6b7e, 0x8b6fc4, 0xd0674f][i % 6];
    moving.push((_ms, T) => {
      deskTop(screen, gx, gy, c.busy ? 'work' : c.gate ? 'wait' : 'idle', T);
      r.clear();
      robot(r, colour, { sit: true, back: true, arm: c.state === 'wait' ? 0.8 + (CALM ? 0 : Math.sin(T * 4) * 0.2) : 0, type: c.busy && c.state !== 'wait' ? T + i : undefined, dim: !c.busy });
    });
  });
  if (shown.length < DESKS) {
    const { gx, gy } = deskAt(shown.length);
    const tap = data.ready ? () => roofActions.newChat() : undefined;
    const free = add(gx + 1.2, gy + 0.5, (g) => {
      g.alpha = 0.55;
      deskTop(g, gx, gy, 'off', 0);
    }, tap);
    if (!shown.length) spot('desk', free);
    s.tag(data.ready ? '＋ 새 대화' : `준비 중 · ${data.problem ?? '여는 중'}`, gx + 1.1, gy + 0.5, 40, data.ready);
  }
  if (filed.length) {
    add(-0.3, 10.7, (g) => filer(g, -0.62, 10.3), (e) => shelfCard(e, filed.reverse(), data.now));
    s.tag(`서류함 · 대화 ${filed.length}개 더`, -0.3, 10.7, 50, false);
  }

  // ---- the meeting rooms: one project each
  const roomAt = (i: number) => ({ rx: 12.9 + (i % 2) * 6.1, ry: 2.1 + Math.floor(i / 2) * 6.0 });
  const RW = 5.5;
  const RD = 5.5;
  data.hives.slice(0, ROOMS).forEach((p, i) => {
    const floor = meetingRoom(s, add, bot, moving, p, roomAt(i).rx, roomAt(i).ry, RW, RD, i);
    if (i === 0) spot('room', floor);
  });
  if (data.hives.length < ROOMS) {
    for (let i = data.hives.length; i < ROOMS; i++) {
      const { rx, ry } = roomAt(i);
      const first = i === data.hives.length;
      const tap = first && data.ready ? () => roofActions.create() : undefined;
      const floor = emptyRoom(add, rx, ry, RW, RD, tap);
      if (i === 0) spot('room', floor);
      if (first) s.tag(data.ready ? '＋ 새 프로젝트' : `준비 중 · ${data.problem ?? '여는 중'}`, rx + RW / 2, ry + RD / 2, 52, data.ready);
      else s.tag('빈 회의실', rx + RW / 2, ry + RD / 2, 40, false).alpha = 0.6;
    }
  }
  // projects waiting their turn: on chairs in the corridor, a folder on the lap
  data.queued.slice(0, 3).forEach((v, i) => {
    const gx = 11.3;
    const gy = 9.0 + i * 1.4;
    add(gx, gy, (g) => chair(g, gx - 0.2, gy - 0.2));
    const r = bot(gx, gy);
    robot(r, 0x8a93a6, { sit: true, dim: true });
    s.tag(`대기 ${i + 1} · ${(v.title || '프로젝트').slice(0, 12)}`, gx, gy, ROBOT_H.sit + 14, false);
  });
  if (data.queued.length > 3) s.tag(`대기 +${data.queued.length - 3}`, 11.3, 13.3, 20, false);

  // ---- the printer: it makes repeated jobs; each job is a binder on the shelf beside it
  const day = today(new Date(data.now));
  const fresh = (c: ChatView) => c.ranDay === day && !c.busy && c.lines.some((l) => l.who === 'bot') && jobSeen(c.id) !== day && openChatId() !== c.id;
  const printing = jobs.some((c) => c.busy);
  const anyFresh = jobs.some(fresh);
  const printerG = spot('printer', add(10.6, 4.0, () => {}, () => roofActions.newJob()));
  moving.push((_ms, T) => printer(printerG, 10.15, 3.6, anyFresh ? 'fresh' : jobs.some((c) => c.lines.some((l) => l.who === 'bot')) ? 'read' : 'none', printing, T));
  s.tag('프린터 · 반복 작업 만들기', 10.6, 4.0, 48, data.ready && !jobs.length);
  // the shelf of binders at the front of the desks: one per job, newest last.
  // A binder is pulled up while its job runs, and a tab on it says a new
  // result (green) or an approval (red) waits. The shelf opens the list.
  const SHELF = 16;
  const colours = [0x3b5bdb, 0x2f9a9a, 0xe9a23b, 0x8b6fc4, 0x3f9c63, 0xd0674f, 0x5d6b7e];
  const shelfW = Math.min(8.4, Math.max(3.2, Math.min(jobs.length, SHELF) * 0.5 + 0.6)); // it grows with the binders
  const shelf = add(2.2 + shelfW / 2, 12.0, (g) => {
    shadow(g, 2.2, 11.6, shelfW, 0.7);
    block(g, 2.2, 11.6, shelfW, 0.7, 16, 0xb98a5a);
  }, (e) => jobsCard(e, jobs));
  shelf.zIndex = (2.2 + 11.6) * 100; // under the binders on it
  spot('shelf', shelf);
  jobs.slice(0, SHELF).forEach((c, k) => {
    const gx = 2.4 + k * 0.5;
    const mark = c.gate ? 0xe5484d : fresh(c) ? 0x5ce08a : 0;
    add(gx + 0.15, 11.95, (g) => binder(g, gx, 11.7, colours[k % colours.length], c.busy ? 8 : 0, mark), () => roofActions.job(c.id));
  });
  const busyN = jobs.filter((c) => c.busy).length;
  const freshN = jobs.filter(fresh).length;
  const gateN = jobs.filter((c) => c.gate).length;
  const parts = [`서류철 · 반복 작업 ${jobs.length}`, gateN ? `승인 대기 ${gateN}` : '', freshN ? `새 결과 ${freshN}` : '', busyN ? `실행 중 ${busyN}` : ''].filter(Boolean);
  s.tag(jobs.length ? parts.join(' · ') : '서류철 · 비어 있음 (프린터에서 만들기)', 2.2 + shelfW / 2, 11.9, 78, gateN + freshN > 0).alpha = jobs.length ? 1 : 0.75;

  // ---- the front: plants, a water cooler and a tree
  add(0.5, 13.3, (g) => tree(g, 0.2, 13.0));
  add(10.6, 1.6, (g) => cooler(g, 10.4, 1.4));
  add(10.9, 13.4, (g) => plant(g, 10.7, 13.2));
  add(24.4, 13.6, (g) => plant(g, 24.2, 13.4));

  const corners = [iso(-PAD, -PAD), iso(OW + PAD, -PAD), iso(OW + PAD, OD + PAD), iso(-PAD, OD + PAD)];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  s.bounds = { x: Math.min(...xs), y: Math.min(...ys) - 120, w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) + 150 };
  s.refit();
  return (ms, T) => moving.forEach((m) => m(ms, T));
}

type Add = (gx: number, gy: number, draw: (g: Graphics) => void, tap?: (e: FederatedPointerEvent) => void) => Graphics;
type Bot = (gx: number, gy: number, tap?: () => void) => Graphics;

/** Seats round the table: the far side, the near side, then the ends. */
export function seats(rx: number, ry: number) {
  const out: { gx: number; gy: number; back: boolean }[] = [];
  for (const x of [1.9, 2.8, 3.7]) out.push({ gx: rx + x, gy: ry + 2.0, back: false });
  for (const x of [1.9, 2.8, 3.7]) out.push({ gx: rx + x, gy: ry + 4.3, back: true });
  out.push({ gx: rx + 1.0, gy: ry + 3.1, back: false }, { gx: rx + 4.6, gy: ry + 3.1, back: true });
  return out;
}

/** A glass meeting room for one project. */
function meetingRoom(s: Scene, add: Add, bot: Bot, moving: ((ms: number, T: number) => void)[], p: HiveView, rx: number, ry: number, rw: number, rd: number, n: number) {
  const tap = () => projectWin(p);
  const stuck = p.tasks.some((t) => t.state === 'blocked');
  const calling = !!p.gate || !!p.ask;
  const tone = stuck ? ROOM.stuck : p.budget >= 0.8 ? ROOM.hot : ROOM.work;
  const floor = add(rx, ry, (g) => {
    g.poly(floorPoly(rx, ry, rw, rd)).fill(tone);
    g.poly(floorPoly(rx + 0.15, ry + 0.15, rw - 0.3, rd - 0.3)).fill(tint(tone, 0.35));
    glassBack(g, rx, ry, rw, rd);
  }, tap);
  floor.zIndex = (rx + ry) * 100 - 60;
  // the whiteboard on the back glass: the Task sticky notes in three columns
  const colour = (role: string) => TAGS[p.agents.find((a) => a.role === role)?.colour ?? 'gray'] ?? 0x8a8f99;
  add(rx + 2.2, ry + 0.2, (g) => taskBoard(g, rx + 0.5, rx + 3.9, ry + 0.18, p.tasks.map((t) => ({ state: t.state, colour: colour(t.role) }))), tap);
  // the table, and the coffee machine whose pot is the budget left
  add(rx + 2.8, ry + 3.1, (g) => {
    shadow(g, rx + 1.4, ry + 2.4, 2.8, 1.4);
    block(g, rx + 2.4, ry + 2.9, 0.6, 0.6, 10, shade(WOOD, 0.3));
    block(g, rx + 1.4, ry + 2.4, 2.8, 1.4, 4, WOOD, 10);
  }, tap);
  add(rx + rw - 0.5, ry + 0.6, (g) => coffee(g, rx + rw - 0.85, ry + 0.3, p.budget), tap);
  const done = p.tasks.filter((t) => t.state === 'done').length;
  // its name on the near glass, with what waits for me
  s.tag(`${p.name.length > 16 ? p.name.slice(0, 15) + '…' : p.name}${p.tasks.length ? ` · ${done}/${p.tasks.length}` : ''}${p.gate ? ' · 승인 대기' : p.ask ? ' · 질문' : ''}`, rx + rw / 2 + 0.6, ry + rd, 60, calling);
  s.tag(`예산 ${Math.round(p.budget * 100)}%`, rx + rw - 0.5, ry + 0.6, 50, p.budget >= 0.8);
  // the door, with its lamp: red and blinking while an approval or a question waits
  const lamp = add(rx + 0.9, ry + rd, () => {}, tap);
  moving.push((_ms, T) => doorLamp(lamp, rx + 0.4, rx + 1.4, ry + rd, calling, T));

  // the robots: seated round the table thinking or resting, at the board at work, at the door waiting
  const chairs = seats(rx, ry);
  const atBoard = (k: number) => ({ gx: rx + 0.9 + (k % 4) * 0.8, gy: ry + 0.9 });
  const robots = p.agents.slice(0, chairs.length).map((a, k) => {
    const seat = chairs[k];
    add(seat.gx, seat.gy, (g) => chair(g, seat.gx - 0.2, seat.gy - 0.2), tap);
    const where = a.state === 'tool' ? { ...atBoard(k), back: true } : a.state === 'wait' ? { gx: rx + 0.6 + k * 0.4, gy: ry + rd + 0.5, back: false } : seat;
    const r = bot(where.gx, where.gy, tap);
    const c = TAGS[a.colour] ?? 0x8a8f99;
    const sit = a.state === 'think' || a.state === 'idle';
    return { a, r, c, where, sit, k };
  });
  const dots = new Graphics();
  dots.label = 'prop';
  dots.zIndex = 1e6;
  s.things.addChild(dots);
  // now and then a paper plane goes from one robot to another: they talk
  let flight = { from: 0, to: 1, t: 0, next: 2 + n * 1.3 };
  moving.push((ms, T) => {
    dots.clear();
    for (const { a, r, c, where, sit, k } of robots) {
      r.clear();
      robot(r, c, { sit, back: where.back, lead: a.lead, type: a.state === 'tool' ? T + k : undefined, arm: a.state === 'tool' ? 0.4 + (CALM ? 0 : Math.abs(Math.sin(T * 2 + k)) * 0.4) : 0, dim: a.state === 'idle' });
      if (a.state === 'think' && !CALM) {
        // thinking: three dots over its head
        const at = iso(where.gx, where.gy);
        for (let d = 0; d < 3; d++) dots.circle(at.x - 6 + d * 6, at.y - ROBOT_H.sit - 6 - Math.max(0, Math.sin(T * 4 - d * 0.7)) * 4, 2).fill({ color: c, alpha: 0.8 });
      }
    }
    if (robots.length < 2 || CALM) return;
    flight.next -= ms / 1000;
    if (flight.t === 0 && flight.next <= 0) {
      const from = Math.floor(Math.random() * robots.length);
      flight = { from, to: (from + 1 + Math.floor(Math.random() * (robots.length - 1))) % robots.length, t: 0.0001, next: 0 };
    }
    if (flight.t > 0) {
      flight.t = Math.min(1, flight.t + ms / 1800);
      const A = iso(robots[flight.from].where.gx, robots[flight.from].where.gy);
      const B = iso(robots[flight.to].where.gx, robots[flight.to].where.gy);
      const at = (v: number) => ({ x: A.x + (B.x - A.x) * v, y: A.y - 40 + (B.y - A.y) * v - Math.sin(v * Math.PI) * 30 });
      for (let v = 0; v < flight.t; v += 0.08) {
        const d = at(v);
        dots.circle(d.x, d.y, 1.3).fill({ color: robots[flight.from].c, alpha: 0.5 });
      }
      const d = at(flight.t);
      const dir = B.x >= A.x ? 1 : -1;
      dots.poly([d.x + 7 * dir, d.y, d.x - 6 * dir, d.y - 4, d.x - 3 * dir, d.y, d.x - 6 * dir, d.y + 3]).fill(0xffffff).stroke({ width: 1, color: robots[flight.from].c });
      if (flight.t >= 1) flight = { from: 0, to: 1, t: 0, next: 2.5 + Math.random() * 3 };
    }
  });
  // the near glass, over everything inside
  add(rx + rw / 2, ry + rd, (g) => glassFront(g, rx, ry, rw, rd)).zIndex = (rx + rw + ry + rd) * 100 + 80;
  return floor;
}

/** A free meeting room: glass, an empty table and chairs. */
function emptyRoom(add: Add, rx: number, ry: number, rw: number, rd: number, tap?: () => void) {
  const floor = add(rx, ry, (g) => {
    g.poly(floorPoly(rx, ry, rw, rd)).fill(ROOM.empty);
    glassBack(g, rx, ry, rw, rd);
  }, tap);
  floor.zIndex = (rx + ry) * 100 - 60;
  add(rx + 2.8, ry + 3.1, (g) => {
    shadow(g, rx + 1.4, ry + 2.4, 2.8, 1.4);
    block(g, rx + 2.4, ry + 2.9, 0.6, 0.6, 10, shade(WOOD, 0.3));
    block(g, rx + 1.4, ry + 2.4, 2.8, 1.4, 4, tint(WOOD, 0.2), 10);
  }, tap);
  for (const seat of seats(rx, ry).slice(0, 6)) add(seat.gx, seat.gy, (g) => chair(g, seat.gx - 0.2, seat.gy - 0.2), tap);
  add(rx + rw / 2, ry + rd, (g) => glassFront(g, rx, ry, rw, rd)).zIndex = (rx + rw + ry + rd) * 100 + 80;
  return floor;
}

// ---- drawing ------------------------------------------------------------------------

const GLASS = 0xbfd6ee;

/** A vertical panel along x at depth y, from height lo to hi on screen. */
function panelX(x0: number, x1: number, y: number, lo: number, hi: number) {
  const a = iso(x0, y);
  const b = iso(x1, y);
  return [a.x, a.y - lo, b.x, b.y - lo, b.x, b.y - hi, a.x, a.y - hi];
}

/** A vertical panel along y at x, from height lo to hi on screen. */
function panelY(x: number, y0: number, y1: number, lo: number, hi: number) {
  const a = iso(x, y0);
  const b = iso(x, y1);
  return [a.x, a.y - lo, b.x, b.y - lo, b.x, b.y - hi, a.x, a.y - hi];
}

export function glassBack(g: Graphics, rx: number, ry: number, rw: number, rd: number) {
  g.poly(panelX(rx, rx + rw, ry, 0, 46)).fill({ color: GLASS, alpha: 0.35 });
  g.poly(panelY(rx, ry, ry + rd, 0, 46)).fill({ color: GLASS, alpha: 0.3 });
  for (const [a, b] of [[iso(rx, ry + rd), iso(rx, ry)], [iso(rx, ry), iso(rx + rw, ry)]] as const) {
    g.moveTo(a.x, a.y - 46).lineTo(b.x, b.y - 46).stroke({ width: 2, color: 0x8a9ab5, alpha: 0.8 });
  }
  for (const [x, y] of [[rx, ry], [rx, ry + rd], [rx + rw, ry]]) {
    const p = iso(x, y);
    g.moveTo(p.x, p.y).lineTo(p.x, p.y - 46).stroke({ width: 2, color: 0x8a9ab5, alpha: 0.8 });
  }
}

/** The near glass: low and clear enough to see the room, with a gap for the door. */
export function glassFront(g: Graphics, rx: number, ry: number, rw: number, rd: number) {
  g.poly(panelX(rx + 1.5, rx + rw, ry + rd, 0, 46)).fill({ color: GLASS, alpha: 0.12 });
  g.poly(panelY(rx + rw, ry, ry + rd, 0, 46)).fill({ color: GLASS, alpha: 0.12 });
  const top = (x0: number, y0: number, x1: number, y1: number) => {
    const a = iso(x0, y0);
    const b = iso(x1, y1);
    g.moveTo(a.x, a.y - 46).lineTo(b.x, b.y - 46).stroke({ width: 2, color: 0x8a9ab5, alpha: 0.7 });
    g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 2, color: 0x8a9ab5, alpha: 0.5 });
  };
  top(rx + 1.5, ry + rd, rx + rw, ry + rd);
  top(rx + rw, ry, rx + rw, ry + rd);
  const top2 = iso(rx, ry + rd);
  const door = iso(rx + 1.5, ry + rd);
  g.moveTo(top2.x, top2.y - 46).lineTo(door.x, door.y - 46).stroke({ width: 2, color: 0x8a9ab5, alpha: 0.7 });
  for (const [x, y] of [[rx + 1.5, ry + rd], [rx + rw, ry + rd]]) {
    const p = iso(x, y);
    g.moveTo(p.x, p.y).lineTo(p.x, p.y - 46).stroke({ width: 2, color: 0x8a9ab5, alpha: 0.7 });
  }
}

/** The lamp over a meeting room's door. */
export function doorLamp(g: Graphics, x0: number, x1: number, y: number, calling: boolean, T: number) {
  g.clear();
  const m = iso((x0 + x1) / 2, y);
  const on = calling && (CALM || Math.sin(T * 6) > -0.2);
  g.circle(m.x, m.y - 52, 4.5).fill(calling ? (on ? 0xe5484d : 0x9b2c2f) : 0x5cb37a);
  if (on) g.circle(m.x, m.y - 52, 9).fill({ color: 0xe5484d, alpha: 0.25 });
}

/** The Task sticky notes on a room's whiteboard: to do, at work, done. A blocked one is red. */
export function taskBoard(g: Graphics, x0: number, x1: number, y: number, tasks: { state: string; colour: number }[]) {
  const a = iso(x0, y);
  const b = iso(x1, y);
  g.poly(panelX(x0, x1, y, 10, 44)).fill(0xffffff);
  g.poly(panelX(x0, x1, y, 10, 44)).stroke({ width: 1.5, color: 0xaab3c2 });
  const at = (u: number, up: number) => [a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u - up];
  for (const u of [1 / 3, 2 / 3]) g.moveTo(...(at(u, 12) as [number, number])).lineTo(...(at(u, 42) as [number, number])).stroke({ width: 1, color: 0xd5dbe5 });
  const cols: Record<string, number> = { planned: 0, running: 1, blocked: 1, done: 2 };
  const used = [0, 0, 0];
  for (const t of tasks) {
    const c = cols[t.state] ?? 0;
    const k = used[c]++;
    if (k >= 8) continue;
    const u = c / 3 + 0.03 + (k % 2) * 0.15;
    const up = 38 - Math.floor(k / 2) * 7;
    const fill = t.state === 'blocked' ? 0xe5484d : t.state === 'done' ? tint(t.colour, 0.55) : tint(t.colour, 0.25);
    g.poly([...at(u, up), ...at(u + 0.12, up), ...at(u + 0.12, up - 5.5), ...at(u, up - 5.5)]).fill(fill);
  }
}

/** The coffee machine: its pot is the budget left. */
export function coffee(g: Graphics, gx: number, gy: number, used: number) {
  shadow(g, gx, gy, 0.6, 0.5);
  block(g, gx, gy, 0.6, 0.5, 16, 0x8a93a6);
  block(g, gx, gy, 0.6, 0.5, 14, 0x3a4256, 16);
  const left = Math.max(0, Math.min(1, 1 - used));
  block(g, gx + 0.15, gy + 0.2, 0.3, 0.25, 12, 0xdfeaf6, 18);
  if (left > 0) block(g, gx + 0.16, gy + 0.21, 0.28, 0.23, 11 * left, used >= 0.8 ? 0xb5651d : 0x6b4a33, 18);
}

export function chair(g: Graphics, gx: number, gy: number) {
  block(g, gx + 0.17, gy + 0.17, 0.06, 0.06, 7, 0x5b6475);
  block(g, gx, gy, 0.4, 0.4, 3, 0x46506a, 7);
}

/** A desk with its monitor; the screen shows what the robot is doing. */
function deskTop(g: Graphics, gx: number, gy: number, state: 'work' | 'wait' | 'idle' | 'off', T: number) {
  g.clear();
  shadow(g, gx, gy, 2.2, 0.9);
  block(g, gx + 0.05, gy + 0.05, 0.08, 0.08, 14, 0x8a93a6);
  block(g, gx + 2.07, gy + 0.05, 0.08, 0.08, 14, 0x8a93a6);
  block(g, gx + 0.05, gy + 0.77, 0.08, 0.08, 14, 0x8a93a6);
  block(g, gx + 2.07, gy + 0.77, 0.08, 0.08, 14, 0x8a93a6);
  block(g, gx, gy, 2.2, 0.9, 3, DESK, 14);
  block(g, gx + 1.2, gy + 0.25, 0.1, 0.1, 6, 0x5b6475, 17); // the stand
  block(g, gx + 0.8, gy + 0.18, 0.9, 0.06, 24, 0x2b3550, 22); // the monitor
  const screen = state === 'off' ? 0x1b2233 : state === 'wait' ? 0xe5484d : state === 'work' ? 0x3d5bd9 : 0x34477f;
  const face = (u0: number, u1: number, lo: number, hi: number) => panelX(gx + 0.8 + u0 * 0.9, gx + 0.8 + u1 * 0.9, gy + 0.24, lo, hi);
  g.poly(face(0.05, 0.95, 24, 44)).fill(screen);
  if (state === 'work') {
    // lines of text scrolling up
    for (let k = 0; k < 4; k++) {
      const y = 26 + ((k * 4.5 + (CALM ? 0 : T * 7)) % 17);
      const w = 0.3 + ((k * 37) % 50) / 100;
      g.poly(face(0.12, 0.12 + w * 0.7, y, y + 1.4)).fill({ color: 0xdfe8ff, alpha: 0.85 });
    }
  } else if (state === 'wait') {
    g.poly(face(0.45, 0.55, 29, 40)).fill(0xffffff); // an exclamation mark
    g.poly(face(0.45, 0.55, 26, 28)).fill(0xffffff);
  }
  block(g, gx + 0.7, gy + 0.55, 0.6, 0.2, 1.5, 0xd5dbe5, 17); // the keyboard
  if (state === 'idle') block(g, gx + 1.8, gy + 0.5, 0.14, 0.14, 6, 0xffffff, 17); // a cup of coffee
}

/** The plant room's door and panel: the settings. */
function plantRoom(g: Graphics, gx: number, gy: number) {
  block(g, gx, gy, 1.4, 0.5, 44, 0xc9d1dd);
  const a = iso(gx + 0.15, gy + 0.5);
  const b = iso(gx + 1.25, gy + 0.5);
  g.poly([a.x, a.y - 6, b.x, b.y - 6, b.x, b.y - 38, a.x, a.y - 38]).fill(0xaeb8c8);
  for (let k = 0; k < 4; k++) {
    const u = 0.15 + k * 0.2;
    const p = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    g.rect(p.x, p.y - 30, 3, 8).fill(k % 2 ? 0x5cb37a : 0xe9a23b);
  }
  g.poly([a.x + 4, a.y - 16, a.x + 14, a.y - 18, a.x + 14, a.y - 24, a.x + 4, a.y - 22]).fill(0xf2c14e); // a warning label
}

/** The comms rack: one blinking lamp per slot, the MCP servers. */
function commsRack(g: Graphics, gx: number, gy: number, T: number) {
  g.clear();
  block(g, gx, gy, 1.2, 0.7, 62, 0x3a4256);
  const a = iso(gx, gy + 0.7);
  const b = iso(gx + 1.2, gy + 0.7);
  for (let r = 0; r < 6; r++) {
    for (let k = 0; k < 4; k++) {
      const u = 0.15 + k * 0.2;
      const on = CALM || Math.sin(T * (2 + k) + r * 1.7) > -0.3;
      g.circle(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u - 10 - r * 8, 1.6).fill(on ? (r === 5 && k === 3 ? 0xe9a23b : 0x5ce08a) : 0x2b3550);
    }
  }
  // cables up into the ceiling
  const t = iso(gx + 0.6, gy + 0.35);
  g.moveTo(t.x - 4, t.y - 62).bezierCurveTo(t.x - 6, t.y - 80, t.x + 8, t.y - 84, t.x + 6, t.y - 96).stroke({ width: 2, color: 0x5b6475 });
}

/** The notice board on the back wall: a card per approval or question, and a beacon on top. */
function noticeBoard(g: Graphics, x0: number, x1: number, y: number, n: number, T: number) {
  g.clear();
  g.poly(panelX(x0, x1, y, 16, 72)).fill(0xffffff);
  g.poly(panelX(x0, x1, y, 16, 72)).stroke({ width: 3, color: 0x9aa3b5 });
  const a = iso(x0, y);
  const b = iso(x1, y);
  const at = (u: number, up: number) => [a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u - up];
  // the title strip
  g.poly([...at(0, 72), ...at(1, 72), ...at(1, 64), ...at(0, 64)]).fill(n ? 0xe5484d : 0x8a93a6);
  for (let k = 0; k < Math.min(n, 8); k++) {
    const u = 0.06 + (k % 4) * 0.23;
    const up = 58 - Math.floor(k / 4) * 20;
    g.poly([...at(u, up), ...at(u + 0.18, up), ...at(u + 0.18, up - 15), ...at(u, up - 15)]).fill(0xfff4dc);
    const [mx, my] = at(u + 0.09, up - 1);
    g.circle(mx, my, 2.4).fill(0xe5484d); // a magnet
  }
  if (!n) {
    const [cx, cy] = at(0.5, 40);
    g.circle(cx, cy, 7).stroke({ width: 2, color: 0x5cb37a });
    g.moveTo(cx - 3.5, cy).lineTo(cx - 1, cy + 3).lineTo(cx + 4, cy - 3).stroke({ width: 2, color: 0x5cb37a });
  }
  // the beacon
  const [bx, by] = at(0.5, 80);
  g.rect(bx - 5, by - 2, 10, 4).fill(0x5b6475);
  const on = n > 0 && (CALM || Math.sin(T * 5) > 0);
  g.ellipse(bx, by - 7, 5, 6).fill(n ? (on ? 0xe5484d : 0xa83236) : 0xc3cad6);
  if (on) g.circle(bx, by - 7, 14).fill({ color: 0xe5484d, alpha: 0.2 });
}

/** The archive: drawers of finished projects. */
function archive(g: Graphics, gx: number, gy: number, n: number) {
  block(g, gx, gy, 1.1, 0.6, 46, 0xb7bfcc);
  const a = iso(gx, gy + 0.6);
  const b = iso(gx + 1.1, gy + 0.6);
  for (let k = 0; k < 4; k++) {
    const up = 8 + k * 10;
    g.poly([a.x + 2, a.y - up, b.x - 2, b.y - up, b.x - 2, b.y - up - 8, a.x + 2, a.y - up - 8]).fill(k < Math.min(4, Math.ceil(n / 3)) ? 0xd5dbe5 : 0xc3cad6);
    g.rect((a.x + b.x) / 2 - 3, (a.y + b.y) / 2 - up - 5, 6, 2).fill(0x5b6475);
  }
}

/** The mail counter by the lift: tickets handed over, and results to send back. */
function mailCounter(g: Graphics, gx: number, gy: number, runs: RunView[]) {
  shadow(g, gx, gy, 2.4, 0.8);
  block(g, gx, gy, 2.4, 0.8, 18, WOOD);
  block(g, gx - 0.05, gy - 0.05, 2.5, 0.9, 3, tint(WOOD, 0.3), 18);
  const live = runs.filter((v) => !v.ended).length;
  const due = runs.filter((v) => v.ended === 'done' && v.result && !v.posted).length;
  for (let k = 0; k < Math.min(3, live); k++) block(g, gx + 0.2 + k * 0.45, gy + 0.2, 0.36, 0.36, 12, 0xd9a866, 21); // tickets at work
  for (let k = 0; k < Math.min(3, due); k++) block(g, gx + 1.6, gy + 0.2, 0.5, 0.36, 3, 0xffffff, 21 + k * 3); // envelopes to send
}

function library(g: Graphics, gx: number, gy: number) {
  block(g, gx, gy, 0.5, 1.8, 58, 0x9a7356);
  const a = iso(gx + 0.5, gy);
  const b = iso(gx + 0.5, gy + 1.8);
  const books = [0x3b5bdb, 0xe9a23b, 0x2f9a9a, 0xc7352f, 0x5cb37a, 0x8b6fc4];
  for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 9; k++) {
      const u = 0.06 + k * 0.1;
      const p = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
      g.rect(p.x, p.y - 10 - r * 12, 3.4, 9).fill(books[(k + r * 2) % books.length]);
    }
  }
}

function binders(g: Graphics, gx: number, gy: number) {
  block(g, gx, gy, 0.45, 1.2, 30, 0xd5dbe5);
  const a = iso(gx + 0.45, gy);
  const b = iso(gx + 0.45, gy + 1.2);
  for (let k = 0; k < 6; k++) {
    const u = 0.08 + k * 0.15;
    const p = { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    g.rect(p.x, p.y - 26, 5, 20).fill([0x34477f, 0x3b5bdb, 0x2f9a9a][k % 3]);
    g.rect(p.x + 1, p.y - 20, 3, 4).fill(0xffffff);
  }
}

/** The org chart on the left wall: the teams. */
function orgChart(g: Graphics, x: number, y0: number, y1: number) {
  g.poly(panelY(x, y0, y1, 18, 62)).fill(0xffffff);
  g.poly(panelY(x, y0, y1, 18, 62)).stroke({ width: 2, color: 0x9aa3b5 });
  const a = iso(x, y0);
  const b = iso(x, y1);
  const at = (u: number, up: number): [number, number] => [a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u - up];
  const box = (u: number, up: number, c: number) => {
    const [px, py] = at(u - 0.08, up);
    const [qx, qy] = at(u + 0.08, up);
    g.poly([px, py, qx, qy, qx, qy - 7, px, py - 7]).fill(c);
  };
  box(0.5, 50, 0x8b6fc4);
  g.moveTo(...at(0.5, 43)).lineTo(...at(0.5, 39)).stroke({ width: 1, color: 0x8a93a6 });
  g.moveTo(...at(0.2, 39)).lineTo(...at(0.8, 39)).stroke({ width: 1, color: 0x8a93a6 });
  for (const [u, c] of [[0.2, 0x22a3b5], [0.5, 0x34b37a], [0.8, 0xe9a23b]] as const) {
    g.moveTo(...at(u, 39)).lineTo(...at(u, 34)).stroke({ width: 1, color: 0x8a93a6 });
    box(u, 34, c);
  }
}

function filer(g: Graphics, gx: number, gy: number) {
  block(g, gx, gy, 0.5, 0.8, 34, 0xaab3c2);
  const a = iso(gx + 0.5, gy);
  const b = iso(gx + 0.5, gy + 0.8);
  for (let k = 0; k < 3; k++) {
    const up = 6 + k * 10;
    g.poly([a.x + 1, a.y - up, b.x - 1, b.y - up, b.x - 1, b.y - up - 8, a.x + 1, a.y - up - 8]).fill(0xc3cad6);
  }
}

/** The printer: the morning Slack summary lies in its tray (fresh = not read yet, its lamp blinking); printing, a sheet slides out. */
function printer(g: Graphics, gx: number, gy: number, paper: 'none' | 'fresh' | 'read', busy: boolean, T: number) {
  g.clear();
  shadow(g, gx, gy, 1.0, 0.8);
  block(g, gx + 0.05, gy + 0.05, 0.9, 0.7, 12, 0x8a93a6); // the stand
  block(g, gx, gy, 1.0, 0.8, 16, 0xeef1f5, 12); // the body
  block(g, gx + 0.1, gy + 0.08, 0.8, 0.45, 3, 0x5b6475, 28); // the lid
  const a = iso(gx, gy + 0.8);
  const b = iso(gx + 1.0, gy + 0.8);
  // the output slot on the front, and its lamp
  g.poly([a.x + 6, a.y - 18, b.x - 14, b.y - 18, b.x - 14, b.y - 21, a.x + 6, a.y - 21]).fill(0x2b3550);
  const blink = paper === 'fresh' && (CALM || Math.sin(T * 4) > 0);
  g.circle(b.x - 8, b.y - 24, 2.2).fill(busy ? 0x3b82f6 : blink ? 0x5ce08a : 0x9aa3b5);
  // a sheet: sliding out while it prints, lying in the tray once printed
  const out = busy ? (CALM ? 0.5 : (T * 0.4) % 1) : paper === 'none' ? 0 : 1;
  if (out > 0) {
    const len = 0.45 * out;
    block(g, gx + 0.2, gy + 0.8, 0.6, len, 1, 0xffffff, 17);
    if (paper !== 'none' && !busy) {
      const m0 = iso(gx + 0.2, gy + 0.8 + len * 0.3);
      const m1 = iso(gx + 0.8, gy + 0.8 + len * 0.3);
      g.moveTo(m0.x, m0.y - 18.2).lineTo(m1.x, m1.y - 18.2).stroke({ width: 2, color: paper === 'fresh' ? 0x7b3f8c : 0xa6a0b4 });
      for (const v of [0.55, 0.75]) {
        const l0 = iso(gx + 0.25, gy + 0.8 + len * v);
        const l1 = iso(gx + 0.75, gy + 0.8 + len * v);
        g.moveTo(l0.x, l0.y - 18.2).lineTo(l1.x, l1.y - 18.2).stroke({ width: 1, color: 0xc2c8d4 });
      }
    }
  }
}

/** A binder standing on the shelf, its spine to the room; a coloured tab when a result or an approval waits. */
function binder(g: Graphics, gx: number, gy: number, colour: number, up: number, mark: number) {
  block(g, gx, gy, 0.3, 0.5, 28, colour, 16 + up);
  const a = iso(gx, gy + 0.5);
  const b = iso(gx + 0.3, gy + 0.5);
  g.poly([a.x + 1, a.y - 16 - up - 9, b.x - 1, b.y - 16 - up - 9, b.x - 1, b.y - 16 - up - 20, a.x + 1, a.y - 16 - up - 20]).fill({ color: 0xffffff, alpha: 0.85 }); // the label
  if (mark) block(g, gx + 0.08, gy + 0.15, 0.14, 0.14, 7, mark, 44 + up);
}

/** Every binder: the repeated jobs, when they run and how they stand. */
function jobsCard(e: FederatedPointerEvent, jobs: ChatView[]) {
  open(e, h('h3', {}, '서류철 · 반복 작업'), jobs.length ? null : h('p', { class: 'quiet' }, '프린터를 눌러 반복 작업을 만드세요.'), h('ul', { class: 'roof-list' }, ...jobs.map((c) => h('li', {}, h('button', { class: 'link rl-name', title: c.title, onclick: () => (shut(), roofActions.job(c.id)) }, c.title), h('span', { class: `quiet${c.gate ? ' task-blocked' : ''}` }, c.gate ? '승인 대기' : c.busy ? '실행 중' : c.routine ? `${dayLabel(c.routine.days)} ${c.routine.at}` : '꺼짐')))));
}

/** The office's floor name, as on its floor button. */
export const officeLabel = (floors: number) => `${floors + 1}F AI 사무실`;
