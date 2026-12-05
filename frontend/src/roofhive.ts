// The left side of a project window: its meeting room up close, drawn the
// way the AI office is (the same glass room, whiteboard, table and robots),
// only bigger. Thinking, a robot sits at the table; at work, it stands at
// the whiteboard; waiting for me, at the door, under a red lamp. When one
// writes to another a paper plane flies over with the first words in a
// bubble, and every message stays below as a conversation.

import { Application, Container, Graphics } from 'pixi.js';
import type { HiveView } from './roofmodel';
import { chair, coffee, doorLamp, glassBack, glassFront, ROOM, seats, taskBoard, WOOD } from './scene/office';
import { robot, ROBOT_H } from './scene/robot';
import { iso } from './scene/grid';
import { INK, TAGS, shade, tint } from './scene/palette';
import { block, floorPoly, label, shadow } from './scene/props';
import { CALM, GONE } from './scene/parts';
import { h } from './ui';

const RX = -2.75; // the room, in tiles, round the origin
const RY = -2.75;
const RW = 5.5;
const RD = 5.5;

type Bot = { role: string; g: Graphics; x: number; y: number; phase: number };
type Flight = { from: string; to: string; text: string; t: number };
type Stage = { el: HTMLElement; update: (p: HiveView) => void; destroy: () => void };

const stages = new Map<string, Stage>();

/**
 * How a room's drawing surface is let go: its canvas goes, but not Pixi's
 * shared pools. `destroy(true)` also releases those (releaseGlobalResources),
 * which leaves the building's own renderer holding batches that were
 * destroyed under it: "null is not an object (evaluating 'textureBatch.clear')"
 * on the next frame (pixi.js 8.23, Batcher/GlobalResourceRegistry).
 */
const KEEP_SHARED = { removeView: true, releaseGlobalResources: false };

/** The meeting room of one project; the same one comes back for the same project, so its robots keep their places. */
export function hiveStage(p: HiveView): HTMLElement {
  let s = stages.get(p.id);
  if (!s) {
    s = makeStage(p);
    stages.set(p.id, s);
  }
  s.update(p);
  return s.el;
}

/** Lets a closed project's room go (its drawing surface too). */
export function dropStage(id: string) {
  stages.get(id)?.destroy();
  stages.delete(id);
}

function bubble(text: string, colour: number) {
  const c = new Container();
  const t = label(text, 12, INK, '600');
  const g = new Graphics()
    .roundRect(0, 0, t.width + 16, t.height + 10, 9)
    .fill(0xffffff)
    .stroke({ width: 1.5, color: colour });
  g.poly([t.width / 2 + 2, t.height + 10, t.width / 2 + 12, t.height + 10, t.width / 2 + 4, t.height + 17]).fill(0xffffff);
  t.position.set(8, 5);
  c.addChild(g, t);
  c.pivot.set((t.width + 16) / 2, t.height + 17);
  return c;
}

function makeStage(first: HiveView): Stage {
  const canvasHost = h('div', { class: 'rh-canvas', role: 'img', 'aria-label': '회의실: 에이전트가 일하고 이야기하는 모습' });
  const log = h('ol', { class: 'rh-log', 'aria-live': 'polite' });
  const el = h('div', { class: 'rh' }, canvasHost, h('h4', {}, '회의실 대화'), log);

  let cur = first;
  let seen = -1; // messages already flown
  const flights: Flight[] = [];
  const botOf = new Map<string, Bot>();
  let app: Application | null = null;
  let dead = false;
  const world = new Container();
  const ground = new Graphics();
  const props = new Container(); // board, table, chairs and robots, nearer ones drawn over farther ones
  props.sortableChildren = true;
  const front = new Graphics(); // the near glass
  const lamp = new Graphics();
  const trail = new Graphics();
  const over = new Container(); // bubbles
  world.addChild(ground, props, front, lamp, trail, over);

  const colourOf = (r: string) => TAGS[cur.agents.find((a) => a.role === r)?.colour ?? 'gray'] ?? 0x8a8f99;
  const name = (r: string) => (r === 'user' ? '나' : r === 'all' ? '모두' : r === 'board' ? '보드' : cur.agents.find((a) => a.role === r)?.name ?? r);
  const chairs = seats(RX, RY);
  /** Where a robot belongs now, in tiles: its seat, the board, or the door. */
  const spot = (r: string) => {
    const i = cur.agents.findIndex((a) => a.role === r);
    const a = cur.agents[i];
    if (!a) return { gx: RX + 1.0, gy: RY + RD + 0.6, sit: false, back: false };
    if (a.state === 'tool') return { gx: RX + 0.9 + (i % 4) * 0.8, gy: RY + 0.95, sit: false, back: true };
    if (a.state === 'wait') return { gx: RX + 0.5 + i * 0.45, gy: RY + RD + 0.6, sit: false, back: false };
    const s = chairs[i % chairs.length];
    return { gx: s.gx, gy: s.gy, sit: true, back: s.back };
  };

  const drawStill = () => {
    const stuck = cur.tasks.some((t) => t.state === 'blocked');
    const tone = stuck ? ROOM.stuck : cur.budget >= 0.8 ? ROOM.hot : ROOM.work;
    ground.clear();
    ground.poly(floorPoly(RX - 0.6, RY - 0.6, RW + 1.6, RD + 1.8)).fill(0xe4e9f0); // the office floor round it
    ground.poly(floorPoly(RX, RY, RW, RD)).fill(tone);
    ground.poly(floorPoly(RX + 0.15, RY + 0.15, RW - 0.3, RD - 0.3)).fill(tint(tone, 0.35));
    glassBack(ground, RX, RY, RW, RD);
    props.children.filter((c) => c.label !== 'bot').forEach((c) => c.destroy(GONE));
    const put = (gx: number, gy: number, draw: (g: Graphics) => void) => {
      const g = new Graphics();
      draw(g);
      g.zIndex = (gx + gy) * 100;
      props.addChild(g);
    };
    put(RX + 2.2, RY + 0.2, (g) => taskBoard(g, RX + 0.5, RX + 3.9, RY + 0.18, cur.tasks.map((t) => ({ state: t.state, colour: colourOf(t.role) }))));
    put(RX + 2.8, RY + 3.1, (g) => {
      shadow(g, RX + 1.4, RY + 2.4, 2.8, 1.4);
      block(g, RX + 2.4, RY + 2.9, 0.6, 0.6, 10, shade(WOOD, 0.3));
      block(g, RX + 1.4, RY + 2.4, 2.8, 1.4, 4, WOOD, 10);
    });
    put(RX + RW - 0.5, RY + 0.6, (g) => coffee(g, RX + RW - 0.85, RY + 0.3, cur.budget));
    chairs.slice(0, Math.max(6, cur.agents.length)).forEach((c) => put(c.gx, c.gy, (g) => chair(g, c.gx - 0.2, c.gy - 0.2)));
    front.clear();
    glassFront(front, RX, RY, RW, RD);
    over.children.filter((c) => c.label === 'note').forEach((c) => c.destroy(GONE));
    const jar = label(`예산 ${Math.round(cur.budget * 100)}%`, 11, cur.budget >= 0.8 ? 0xb5651d : 0x5b6475, '600');
    jar.label = 'note';
    const j = iso(RX + RW - 0.55, RY + 0.55);
    jar.position.set(j.x - jar.width / 2, j.y + 4);
    over.addChild(jar);
    // the codes of the Task notes, under the board
    const b0 = iso(RX + 0.5, RY + 0.18);
    const b1 = iso(RX + 3.9, RY + 0.18);
    const done = cur.tasks.filter((t) => t.state === 'done').length;
    const cap = label(cur.tasks.length ? `할 일 · 하는 중 · 끝남   (${done}/${cur.tasks.length})` : '아직 Task가 없습니다', 10, 0x5b6475, '600');
    cap.label = 'note';
    cap.position.set((b0.x + b1.x) / 2 - cap.width / 2, (b0.y + b1.y) / 2 - 64); // over the board
    over.addChild(cap);
  };

  const drawBots = () => {
    for (const [r, b] of botOf) {
      if (cur.agents.some((a) => a.role === r)) continue;
      b.g.destroy(GONE);
      botOf.delete(r);
    }
    cur.agents.forEach((a, i) => {
      if (botOf.has(a.role)) return;
      const g = new Graphics();
      g.label = 'bot';
      props.addChild(g);
      const s = spot(a.role);
      const p = iso(s.gx, s.gy);
      botOf.set(a.role, { role: a.role, g, x: p.x, y: p.y, phase: i * 1.7 });
    });
  };

  const fit = () => {
    if (!app) return;
    const { width, height } = app.screen;
    world.scale.set(1);
    world.position.set(0, 0);
    const b = ground.getLocalBounds();
    const top = 70;
    const k = Math.min(width / (b.width + 20), height / (b.height + top + 10));
    world.scale.set(k);
    world.position.set(width / 2 - (b.x + b.width / 2) * k, (height - (b.height + top) * k) / 2 - (b.y - top) * k);
  };

  const drawLog = () => {
    const msgs = cur.run.messages.slice(-40);
    log.replaceChildren(
      ...msgs.map((m) => {
        const from = String(m.meta?.from ?? m.role ?? '');
        const to = String(m.meta?.to ?? '');
        const col = from === 'user' ? '#3b5bdb' : `#${colourOf(from).toString(16).padStart(6, '0')}`;
        return h('li', { class: from === 'user' ? 'me' : '' }, h('span', { class: 'rh-who', style: `color:${col}` }, `${name(from)} → ${name(to)}`), h('span', { class: 'rh-text' }, m.text ?? ''));
      }),
    );
    if (!msgs.length) log.replaceChildren(h('li', { class: 'quiet' }, '아직 주고받은 말이 없습니다.'));
    log.scrollTop = log.scrollHeight;
  };

  const update = (p: HiveView) => {
    cur = p;
    const n = p.run.messages.length;
    if (seen < 0) seen = n; // what was said before the window opened is only in the log
    for (const m of p.run.messages.slice(seen)) {
      const from = String(m.meta?.from ?? m.role ?? '');
      if (p.agents.some((a) => a.role === from)) flights.push({ from, to: String(m.meta?.to ?? ''), text: (m.text ?? '').split('\n')[0].slice(0, 30), t: 0 });
    }
    seen = n;
    if (flights.length > 6) flights.splice(0, flights.length - 6); // never fall far behind
    drawLog();
    if (app) {
      drawStill();
      drawBots();
    }
  };

  let say: Container | null = null;
  let call: Container | null = null;
  const tick = () => {
    if (!app) return;
    const T = performance.now() / 1000;
    const dt = Math.min(0.1, app.ticker.deltaMS / 1000);
    trail.clear();
    for (const b of botOf.values()) {
      const a = cur.agents.find((x) => x.role === b.role);
      if (!a) continue;
      const s = spot(b.role);
      const to = iso(s.gx, s.gy);
      b.x += (to.x - b.x) * Math.min(1, dt * 3);
      b.y += (to.y - b.y) * Math.min(1, dt * 3);
      const moving = Math.hypot(to.x - b.x, to.y - b.y) > 3;
      const sit = s.sit && !moving;
      b.g.position.set(b.x, b.y);
      b.g.zIndex = b.y * 3.2 + 50; // y on screen follows gx + gy
      b.g.clear();
      robot(b.g, colourOf(b.role), { sit, back: s.back && !moving, lead: a.lead, type: a.state === 'tool' ? T + b.phase : undefined, arm: a.state === 'tool' ? 0.4 + (CALM ? 0 : Math.abs(Math.sin(T * 2 + b.phase)) * 0.4) : a.state === 'wait' ? 0.9 : 0, dim: a.state === 'idle' });
      b.g.scale.set(1.15);
      if (a.state === 'think' && !CALM) {
        for (let d = 0; d < 3; d++) trail.circle(b.x - 7 + d * 7, b.y - ROBOT_H.sit * 1.15 - 8 - Math.max(0, Math.sin(T * 4 - d * 0.7)) * 5, 2.4).fill({ color: colourOf(b.role), alpha: 0.8 });
      }
    }
    // a paper plane from the one who writes to the one it writes to, its words over it
    const fl = flights[0];
    if (fl) {
      fl.t = Math.min(1, fl.t + dt / 2.4);
      const A = botOf.get(fl.from);
      const Bb = botOf.get(fl.to);
      if (A) {
        const B = Bb ? { x: Bb.x, y: Bb.y } : { x: A.x + 80, y: A.y - 120 };
        const at = (v: number) => ({ x: A.x + (B.x - A.x) * v, y: A.y - 44 + (B.y - A.y) * v - Math.sin(v * Math.PI) * 50 });
        for (let v = 0; v < fl.t; v += 0.05) {
          const d = at(v);
          trail.circle(d.x, d.y, 1.6).fill({ color: colourOf(fl.from), alpha: 0.5 });
        }
        const d = at(fl.t);
        const dir = B.x >= A.x ? 1 : -1;
        trail.poly([d.x + 10 * dir, d.y, d.x - 8 * dir, d.y - 6, d.x - 4 * dir, d.y, d.x - 8 * dir, d.y + 4]).fill(0xffffff).stroke({ width: 1.2, color: colourOf(fl.from) });
        if (!say) {
          say = bubble(fl.text || '…', colourOf(fl.from));
          over.addChild(say);
        }
        say.position.set(d.x, d.y - 12);
      }
      if (fl.t >= 1) {
        flights.shift();
        say?.destroy(GONE);
        say = null;
      }
    }
    // the lamp over the door, red and blinking while something waits for me
    const calling = !!cur.gate || !!cur.ask;
    doorLamp(lamp, RX + 0.4, RX + 1.4, RY + RD, calling, T);
    if (calling && !call) {
      call = bubble(cur.gate ? '승인 대기' : '질문', 0xc7352f);
      over.addChild(call);
    } else if (!calling && call) {
      call.destroy(GONE);
      call = null;
    }
    if (call) {
      const d = iso(RX + 0.9, RY + RD);
      call.position.set(d.x, d.y - 62);
    }
  };

  // the drawing surface comes up a moment later (it starts asynchronously)
  void (async () => {
    const a = new Application();
    await a.init({ backgroundAlpha: 0, antialias: true, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true, resizeTo: canvasHost });
    if (dead) return a.destroy(KEEP_SHARED, GONE);
    app = a;
    canvasHost.append(a.canvas);
    a.stage.addChild(world);
    drawStill();
    drawBots();
    fit();
    a.renderer.on('resize', fit);
    a.ticker.add(tick);
  })();
  update(first);
  return {
    el,
    update,
    destroy: () => {
      dead = true;
      app?.destroy(KEEP_SHARED, GONE);
      app = null;
    },
  };
}
