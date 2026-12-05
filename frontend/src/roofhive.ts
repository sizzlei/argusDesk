// The left side of a project window: its hive up close. Each agent is a
// robot bee: thinking, it circles over the hive; at work, it sits on its
// task's flower; waiting for me, it sits at the door. When one writes to
// another it flies over with the first words in a bubble, and every
// message stays below as a conversation.

import type { HiveView } from './roofmodel';
import { TAGS } from './scene/palette';
import { h } from './ui';

const NS = 'http://www.w3.org/2000/svg';
const W = 420;
const H = 300;
const HX = W / 2;
const HY = 150;
const hex = (n: number) => `#${n.toString(16).padStart(6, '0')}`;
const svg = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: SVGElement[]) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  kids.forEach((k) => e.append(k));
  return e;
};
const FLOWER: Record<string, string> = { planned: '#b9c7a8', running: '#f2c14e', done: '#e0a85a', blocked: '#9a8f7c' };
const STATE: Record<string, string> = { think: '생각 중', tool: '작업 중', wait: '기다림', idle: '쉬는 중' };

type Bee = { role: string; g: SVGGElement; wings: SVGGElement; x: number; y: number; phase: number };
type Flight = { from: string; to: string; text: string; t: number };
type Stage = { el: HTMLElement; update: (p: HiveView) => void };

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

/** Forgets a closed project's hive. */
export function dropStage(id: string) {
  stages.delete(id);
}

function flowerAt(i: number, n: number) {
  // round the lower half and the sides, so the sky over the hive stays for the bees that think
  const a = Math.PI * (-0.12 + (1.24 * i) / Math.max(1, n - 1));
  return { x: HX + Math.cos(a) * 160, y: HY + 20 + Math.sin(a) * 95 };
}

function makeStage(first: HiveView): Stage {
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rh-scene', role: 'img', 'aria-label': '벌통: 에이전트가 일하고 이야기하는 모습' });
  root.append(svg('ellipse', { cx: HX, cy: HY + 30, rx: 190, ry: 120, fill: '#e6f1dc' }));
  const flowers = svg('g');
  // the hive: three boxes and a roof, the door in front
  const hive = svg(
    'g',
    {},
    svg('ellipse', { cx: HX, cy: HY + 46, rx: 46, ry: 10, fill: '#000', opacity: 0.08 }),
    svg('rect', { x: HX - 38, y: HY + 10, width: 76, height: 34, rx: 4, fill: '#f1d38a', stroke: '#c9a24f' }),
    svg('rect', { x: HX - 38, y: HY - 22, width: 76, height: 32, rx: 4, fill: '#f4dc9f', stroke: '#c9a24f' }),
    svg('rect', { x: HX - 38, y: HY - 52, width: 76, height: 30, rx: 4, fill: '#f1d38a', stroke: '#c9a24f' }),
    svg('path', { d: `M${HX - 46} ${HY - 50} L${HX} ${HY - 78} L${HX + 46} ${HY - 50} Z`, fill: '#b98a5a' }),
    svg('rect', { x: HX - 14, y: HY + 32, width: 28, height: 8, rx: 3, fill: '#6b4a33' }),
  );
  const trails = svg('g');
  const bees = svg('g');
  const bubbles = svg('g');
  root.append(flowers, hive, trails, bees, bubbles);
  const log = h('ol', { class: 'rh-log', 'aria-live': 'polite' });
  const el = h('div', { class: 'rh' }, root, h('h4', {}, '벌들의 대화'), log);

  let cur = first;
  const beeOf = new Map<string, Bee>();
  let seen = -1; // messages already flown
  const flights: Flight[] = [];
  let last = performance.now();

  const name = (r: string) => (r === 'user' ? '나' : r === 'all' ? '모두' : r === 'board' ? '보드' : cur.agents.find((a) => a.role === r)?.name ?? r);
  const colour = (r: string) => hex(TAGS[cur.agents.find((a) => a.role === r)?.colour ?? 'gray'] ?? 0x8a8f99);
  const home = (r: string, T: number) => {
    const i = cur.agents.findIndex((a) => a.role === r);
    const a = cur.agents[i];
    if (!a) return { x: HX, y: 30 };
    if (a.state === 'tool' && a.task !== undefined) {
      const f = flowerAt(a.task, cur.tasks.length);
      return { x: f.x, y: f.y - 16 + Math.sin(T * 5 + i) * 1.5 };
    }
    if (a.state === 'wait') return { x: HX - 20 + i * 14, y: HY + 26 };
    if (a.state === 'think') return { x: HX + Math.cos(T * 0.7 + i * 2.1) * 70, y: HY - 98 + Math.sin(T * 1.2 + i) * 10 };
    return { x: HX + 52 + (i % 2) * 14, y: HY - 30 + i * 16 }; // resting on the hive's side
  };
  const target = (r: string, T: number) => (r === 'all' || r === 'board' || r === 'user' || !beeOf.has(r) ? { x: HX, y: 18 } : home(r, T));

  const drawFlowers = () => {
    flowers.replaceChildren(
      ...cur.tasks.map((t, i) => {
        const f = flowerAt(i, cur.tasks.length);
        const g = svg('g', { class: 'rh-flower' });
        g.append(svg('line', { x1: f.x, y1: f.y, x2: f.x, y2: f.y + 22, stroke: '#5b9b5b', 'stroke-width': 2 }));
        const petals = t.state === 'planned' ? 0 : 5;
        for (let k = 0; k < petals; k++) {
          const a = (k / petals) * Math.PI * 2;
          g.append(svg('circle', { cx: f.x + Math.cos(a) * 7, cy: f.y + Math.sin(a) * 7, r: 5.5, fill: FLOWER[t.state] }));
        }
        g.append(svg('circle', { cx: f.x, cy: f.y, r: t.state === 'planned' ? 5 : 4.5, fill: t.state === 'planned' ? FLOWER.planned : '#7a5a2a' }));
        const label = svg('text', { x: f.x, y: f.y + 34, 'text-anchor': 'middle', class: 'rh-task' });
        label.textContent = `${t.code}`;
        const title = svg('title');
        title.textContent = `${t.code} ${t.title}`;
        g.append(label, title);
        return g;
      }),
    );
  };

  const drawBees = () => {
    for (const r of [...beeOf.keys()]) if (!cur.agents.some((a) => a.role === r)) beeOf.get(r)!.g.remove(), beeOf.delete(r);
    cur.agents.forEach((a, i) => {
      let b = beeOf.get(a.role);
      if (!b) {
        const wings = svg('g', {}, svg('ellipse', { cx: -4, cy: -8, rx: 6, ry: 4, fill: '#dfeefb', opacity: 0.9 }), svg('ellipse', { cx: 4, cy: -8, rx: 6, ry: 4, fill: '#dfeefb', opacity: 0.9 }));
        const body = svg('g', {}, svg('ellipse', { cx: 0, cy: 0, rx: 10, ry: 7, fill: '#f2c14e', stroke: '#6b5a2a' }), svg('rect', { x: -3, y: -7, width: 3, height: 14, fill: '#3a3a3a' }), svg('rect', { x: 3, y: -6, width: 3, height: 12, fill: '#3a3a3a' }), svg('circle', { cx: 9, cy: -1, r: 2, fill: '#3a3a3a' }));
        const tag = svg('text', { x: 0, y: 20, 'text-anchor': 'middle', class: 'rh-bee' });
        const g = svg('g', { class: 'rh-beeg' }, wings, body, tag);
        const p0 = home(a.role, 0);
        b = { role: a.role, g, wings, x: p0.x, y: p0.y, phase: i * 1.7 };
        beeOf.set(a.role, b);
        bees.append(g);
      }
      const tag = b.g.querySelector('text')!;
      tag.textContent = `${a.short || a.name}${a.lead ? '★' : ''}`;
      tag.setAttribute('fill', colour(a.role));
      const title = b.g.querySelector('title') ?? b.g.appendChild(svg('title'));
      title.textContent = `${a.name} · ${STATE[a.state]}`;
    });
  };

  const drawLog = () => {
    const msgs = cur.run.messages.slice(-40);
    log.replaceChildren(
      ...msgs.map((m) => {
        const from = String(m.meta?.from ?? m.role ?? '');
        const to = String(m.meta?.to ?? '');
        return h(
          'li',
          { class: from === 'user' ? 'me' : '' },
          h('span', { class: 'rh-who', style: `--c:${from === 'user' ? '#3b5bdb' : colour(from)}` }, `${name(from)} → ${name(to)}`),
          h('span', { class: 'rh-text' }, m.text ?? ''),
        );
      }),
    );
    if (!msgs.length) log.replaceChildren(h('li', { class: 'quiet' }, '아직 주고받은 말이 없습니다.'));
    log.scrollTop = log.scrollHeight;
  };

  const update = (p: HiveView) => {
    cur = p;
    drawFlowers();
    drawBees();
    const n = p.run.messages.length;
    if (seen < 0) seen = n; // what was said before the window opened is only in the log
    for (const m of p.run.messages.slice(seen)) {
      const from = String(m.meta?.from ?? m.role ?? '');
      if (beeOf.has(from)) flights.push({ from, to: String(m.meta?.to ?? ''), text: (m.text ?? '').split('\n')[0].slice(0, 34), t: 0 });
    }
    seen = n;
    drawLog();
  };

  // what moves: every frame while the window is open
  const tick = (now: number) => {
    if (stages.get(first.id)?.el !== el) return; // the window was closed
    if (!el.isConnected) {
      last = now;
      requestAnimationFrame(tick);
      return;
    }
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const T = now / 1000;
    const fl = flights[0];
    if (fl) fl.t = Math.min(1, fl.t + dt / 2.6);
    trails.replaceChildren();
    bubbles.replaceChildren();
    for (const b of beeOf.values()) {
      let to = home(b.role, T);
      if (fl && fl.from === b.role) {
        // out to the one it writes to, and back
        const there = target(fl.to, T);
        const u = fl.t < 0.5 ? fl.t * 2 : 2 - fl.t * 2;
        to = { x: to.x + (there.x - to.x) * u, y: to.y + (there.y - to.y) * u - Math.sin(u * Math.PI) * 30 };
        trails.append(svg('path', { d: `M${b.x.toFixed(1)} ${b.y.toFixed(1)} Q${((b.x + there.x) / 2).toFixed(1)} ${(Math.min(b.y, there.y) - 40).toFixed(1)} ${there.x.toFixed(1)} ${there.y.toFixed(1)}`, fill: 'none', stroke: colour(b.role), 'stroke-dasharray': '2 5', opacity: 0.6 }));
        const back = svg('g');
        const text = svg('text', { x: b.x, y: b.y - 22, 'text-anchor': 'middle', class: 'rh-say' });
        text.textContent = fl.text || '…';
        back.append(text);
        bubbles.append(back);
        const bb = text.getBBox();
        back.insertBefore(svg('rect', { x: bb.x - 6, y: bb.y - 3, width: bb.width + 12, height: bb.height + 6, rx: 8, fill: '#fff', stroke: colour(b.role) }), text);
      }
      b.x += (to.x - b.x) * Math.min(1, dt * 4);
      b.y += (to.y - b.y) * Math.min(1, dt * 4);
      b.g.setAttribute('transform', `translate(${b.x.toFixed(1)} ${b.y.toFixed(1)})`);
      const a = cur.agents.find((x) => x.role === b.role);
      const flying = a?.state === 'think' || (fl && fl.from === b.role);
      b.wings.setAttribute('transform', `scale(1 ${flying || a?.state === 'tool' ? (0.4 + 0.6 * Math.abs(Math.sin(T * 30 + b.phase))).toFixed(2) : 0.5})`);
    }
    if (fl && fl.t >= 1) flights.shift();
    if (flights.length > 6) flights.splice(0, flights.length - 6); // never fall far behind
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  update(first);
  return { el, update };
}
