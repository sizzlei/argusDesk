// The left side of a project window: its hive up close, drawn the way the
// roof is (the same hive, flowers, honey jar, robot bees and robot dog),
// only bigger. Thinking, a bee circles over the hive; at work, it sits on its
// task's flower; waiting for me, at the door. When one writes to another it
// flies over with the first words in a bubble, and every message stays
// below as a conversation.

import { Application, Container, Graphics } from 'pixi.js';
import type { HiveView } from './roofmodel';
import { flower, hive, honey, robotBee, robotDog } from './scene/roof';
import { iso } from './scene/grid';
import { INK, TAGS, tint } from './scene/palette';
import { floorPoly, hedge, label } from './scene/props';
import { CALM, GONE } from './scene/parts';
import { h } from './ui';

const TURF = 0xd5e8c9;
const R = 2.3; // how far the flowers stand from the hive, in tiles

type Bee = { role: string; c: Container; x: number; y: number; phase: number };
type Flight = { from: string; to: string; text: string; t: number };
type Stage = { el: HTMLElement; update: (p: HiveView) => void; destroy: () => void };

const stages = new Map<string, Stage>();

/** The hive of one project; the same one comes back for the same project, so its bees keep flying. */
export function hiveStage(p: HiveView): HTMLElement {
  let s = stages.get(p.id);
  if (!s) {
    s = makeStage(p);
    stages.set(p.id, s);
  }
  s.update(p);
  return s.el;
}

/** Lets a closed project's hive go (its drawing surface too). */
export function dropStage(id: string) {
  stages.get(id)?.destroy();
  stages.delete(id);
}

/** Where task i of n stands: round the hive's sides and front, its door left free. */
function spot(i: number, n: number) {
  // as on the roof: from the front-left, round the back, to the right
  const a = n === 1 ? 0 : Math.PI * (0.62 + (1.4 * i) / (n - 1));
  return { gx: 0.6 + Math.cos(a) * R, gy: 0.6 + Math.sin(a) * R };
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
  const canvasHost = h('div', { class: 'rh-canvas', role: 'img', 'aria-label': '벌통: 에이전트가 일하고 이야기하는 모습' });
  const log = h('ol', { class: 'rh-log', 'aria-live': 'polite' });
  const el = h('div', { class: 'rh' }, canvasHost, h('h4', {}, '벌들의 대화'), log);

  let cur = first;
  let seen = -1; // messages already flown
  const flights: Flight[] = [];
  const beeOf = new Map<string, Bee>();
  let app: Application | null = null;
  let dead = false;
  const world = new Container();
  const ground = new Graphics();
  const props = new Container(); // flowers, hive, honey jar and dog, nearer ones drawn over farther ones
  props.sortableChildren = true;
  const dog = new Graphics();
  const beeLayer = new Container();
  const trail = new Graphics();
  const over = new Container(); // bubbles and the dog's call
  world.addChild(ground, props, trail, beeLayer, over);
  const DOG = { gx: 0.9, gy: 2.5 }; // in front, by the door
  const JAR = { gx: 2.5, gy: 1.7 };

  const colourOf = (r: string) => TAGS[cur.agents.find((a) => a.role === r)?.colour ?? 'gray'] ?? 0x8a8f99;
  const name = (r: string) => (r === 'user' ? '나' : r === 'all' ? '모두' : r === 'board' ? '보드' : cur.agents.find((a) => a.role === r)?.name ?? r);
  const top = iso(0.6, 0.6);
  const door = iso(0.6, 1.35);
  const home = (r: string, T: number) => {
    const i = cur.agents.findIndex((a) => a.role === r);
    const a = cur.agents[i];
    if (!a) return { x: top.x, y: top.y - 120 };
    if (a.state === 'tool' && a.task !== undefined) {
      const f = iso(spot(a.task, cur.tasks.length).gx, spot(a.task, cur.tasks.length).gy);
      return { x: f.x, y: f.y - 52 + Math.sin(T * 5 + i) * 1.2 };
    }
    if (a.state === 'wait') return { x: door.x - 30 + i * 16, y: door.y - 22 };
    if (a.state === 'think') return { x: top.x + Math.cos(T * 0.7 + i * 2.1) * 46, y: top.y - 96 + Math.sin(T * 1.3 + i) * 9 };
    return { x: top.x - 18 + i * 14, y: top.y - 58 }; // resting on the lid
  };
  const target = (r: string, T: number) => (beeOf.has(r) ? home(r, T) : { x: top.x, y: top.y - 140 });

  const drawStill = () => {
    ground.clear();
    ground.poly(floorPoly(-2.6, -2.6, 6.4, 6.4)).fill(TURF);
    ground.poly(floorPoly(-2.3, -2.3, 5.8, 5.8)).fill(tint(TURF, 0.25));
    for (let k = 0; k < 40; k++) {
      // tufts of grass, the same each time
      const gx = -2.2 + ((k * 37) % 56) / 10;
      const gy = -2.2 + ((k * 53) % 56) / 10;
      const c = iso(gx, gy);
      ground.poly([c.x - 3, c.y, c.x, c.y - 6, c.x + 3, c.y]).fill(0x9cc98a);
    }
    hedge(ground, -2.6, -2.9, 'x', 6.4);
    hedge(ground, -2.9, -2.6, 'y', 6.4);
    props.children.filter((c) => c !== dog).forEach((c) => c.destroy(GONE));
    const put = (gx: number, gy: number, draw: (g: Graphics) => void) => {
      const g = new Graphics();
      draw(g);
      g.zIndex = (gx + gy) * 100;
      props.addChild(g);
    };
    cur.tasks.forEach((t, i) => {
      const s = spot(i, cur.tasks.length);
      put(s.gx, s.gy, (g) => flower(g, s.gx, s.gy, t.state, TAGS[cur.agents.find((a) => a.role === t.role)?.colour ?? 'gray']));
    });
    put(0.6, 0.6, (g) => hive(g, 0, 0));
    put(JAR.gx + 0.25, JAR.gy + 0.25, (g) => honey(g, JAR.gx, JAR.gy, cur.budget));
    dog.zIndex = (DOG.gx + DOG.gy) * 100;
    if (!dog.parent) props.addChild(dog);
    over.children.filter((c) => c.label === 'task').forEach((c) => c.destroy(GONE));
    cur.tasks.forEach((t, i) => {
      const s = spot(i, cur.tasks.length);
      const c = iso(s.gx, s.gy);
      const tag = label(t.code, 10, 0x5b6475, '700');
      tag.label = 'task';
      tag.position.set(c.x - tag.width / 2, c.y + 4);
      over.addChild(tag);
    });
    over.children.filter((c) => c.label === 'jar').forEach((c) => c.destroy(GONE));
    const jar = label(`예산 ${Math.round(cur.budget * 100)}%`, 10, 0x8a6a2a, '600');
    jar.label = 'jar';
    const j = iso(JAR.gx + 0.25, JAR.gy + 0.25);
    jar.position.set(j.x - jar.width / 2, j.y + 4);
    over.addChild(jar);
  };

  const drawBees = () => {
    for (const [r, b] of beeOf) {
      if (cur.agents.some((a) => a.role === r)) continue;
      b.c.destroy(GONE);
      beeOf.delete(r);
    }
    cur.agents.forEach((a, i) => {
      const old = beeOf.get(a.role);
      const c = robotBee(a);
      c.scale.set((a.lead ? 1.25 : 1) * 1.15);
      if (old) {
        c.position.copyFrom(old.c.position);
        old.c.destroy(GONE);
        old.c = c;
      } else {
        const p0 = home(a.role, 0);
        beeOf.set(a.role, { role: a.role, c, x: p0.x, y: p0.y, phase: i * 1.7 });
      }
      beeLayer.addChild(c);
    });
  };

  const fit = () => {
    if (!app) return;
    const { width, height } = app.screen;
    world.scale.set(1);
    world.position.set(0, 0);
    // the lawn fills the view, with room above it for the bees that fly
    const b = ground.getLocalBounds();
    const top = 110;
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
      drawBees();
    }
  };

  let say: Container | null = null;
  let call: Container | null = null;
  const tick = () => {
    if (!app) return;
    const T = performance.now() / 1000;
    const dt = Math.min(0.1, app.ticker.deltaMS / 1000);
    const fl = flights[0];
    if (fl) fl.t = Math.min(1, fl.t + dt / 2.8);
    trail.clear();
    say?.destroy(GONE);
    say = null;
    for (const b of beeOf.values()) {
      let to = home(b.role, T);
      if (fl && fl.from === b.role) {
        // out to the one it writes to, and back, its words over it
        const there = target(fl.to, T);
        const u = fl.t < 0.5 ? fl.t * 2 : 2 - fl.t * 2;
        const at = (v: number) => ({ x: to.x + (there.x - to.x) * v, y: to.y + (there.y - to.y) * v - Math.sin(v * Math.PI) * 50 });
        for (let v = 0; v < u; v += 0.05) {
          const d = at(v);
          trail.circle(d.x, d.y, 1.8).fill({ color: colourOf(b.role), alpha: 0.55 });
        }
        to = at(u);
        if (!say) {
          say = bubble(fl.text || '…', colourOf(b.role));
          over.addChild(say);
        }
      }
      b.x += (to.x - b.x) * Math.min(1, dt * (fl && fl.from === b.role ? 12 : 4));
      b.y += (to.y - b.y) * Math.min(1, dt * (fl && fl.from === b.role ? 12 : 4));
      b.c.position.set(b.x, b.y);
      if (say && fl && fl.from === b.role) say.position.set(b.x, b.y - 36);
      const a = cur.agents.find((x) => x.role === b.role);
      const wings = b.c.getChildByLabel('wings');
      const flying = a?.state === 'think' || (fl && fl.from === b.role);
      if (wings) wings.scale.y = CALM ? 1 : flying || a?.state === 'tool' ? 0.45 + 0.55 * Math.abs(Math.sin(T * 38 + b.phase)) : 0.35;
    }
    if (fl && fl.t >= 1) flights.shift();
    // the robot dog at the door, up and barking while something waits for me
    const calling = !!cur.gate || !!cur.ask;
    robotDog(dog, calling, T);
    if (calling && !call) {
      call = bubble(cur.gate ? '승인 대기' : '질문', 0xc7352f);
      over.addChild(call);
    } else if (!calling && call) {
      call.destroy(GONE);
      call = null;
    }
    if (call) {
      // under the dog, out of the way of the bees waiting at the door
      const d = iso(DOG.gx, DOG.gy);
      call.position.set(d.x + 6, d.y + 52);
    }
  };

  // the drawing surface comes up a moment later (it starts asynchronously)
  void (async () => {
    const a = new Application();
    await a.init({ backgroundAlpha: 0, antialias: true, resolution: Math.min(2, window.devicePixelRatio || 1), autoDensity: true, resizeTo: canvasHost });
    if (dead) return a.destroy(true, GONE);
    app = a;
    canvasHost.append(a.canvas);
    const d = iso(DOG.gx, DOG.gy);
    dog.position.set(d.x, d.y);
    a.stage.addChild(world);
    drawStill();
    drawBees();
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
      app?.destroy(true, GONE);
      app = null;
    },
  };
}
