// The robots of the AI office: Claude agents and the gardeners of the
// chats, drawn as flat-shaded blocks like the people of the other floors.
// Its colour is its role's; the lead wears a yellow lamp on its antenna.

import { Graphics } from 'pixi.js';
import { iso } from './grid';
import { shade, tint } from './palette';
import { block } from './props';

export type RobotPose = {
  sit?: boolean; // on a chair: shorter, no legs
  lead?: boolean; // the lead's yellow lamp
  arm?: number; // 0..1: the right arm going up (a hand raised: something waits for me)
  type?: number; // typing: the hands go up and down with this phase (NaN or undefined = still)
  dim?: boolean; // idle: eyes half shut
  back?: boolean; // seen from behind (at a desk, facing its screen): no face
};

const METAL = 0x5b6475;
const FACE = 0xe9edf2;

/** A robot standing (or sitting) on the origin, which is where its feet are. */
export function robot(g: Graphics, colour: number, o: RobotPose = {}) {
  const base = o.sit ? 6 : 10;
  g.ellipse(0, 1, 10, 5).fill({ color: 0x1b2233, alpha: 0.14 });
  if (o.sit) {
    block(g, -0.14, 0.02, 0.28, 0.26, 4, shade(colour, 0.3), 4); // the lap
  } else {
    block(g, -0.12, -0.05, 0.09, 0.09, base, METAL);
    block(g, 0.04, -0.05, 0.09, 0.09, base, METAL);
  }
  block(g, -0.16, -0.14, 0.32, 0.28, 15, colour, base); // the body
  const chest = iso(-0.02, 0.14);
  g.circle(chest.x, chest.y - base - 8, 2.2).fill(tint(colour, 0.6)); // a lamp on its chest
  // the arms: hanging, raised, or on a keyboard
  const left = iso(-0.16, 0.06);
  const right = iso(0.16, 0.0);
  const arm = o.arm ?? 0;
  if (arm > 0) {
    const up = 10 + arm * 16;
    g.moveTo(right.x + 1, right.y - base - 12).lineTo(right.x + 5, right.y - base - 12 - up).stroke({ width: 3, color: shade(colour, 0.2), cap: 'round' });
    g.circle(right.x + 5, right.y - base - 14 - up, 2.6).fill(METAL);
  } else if (o.type !== undefined && !Number.isNaN(o.type)) {
    const k = Math.sin(o.type * 9) * 1.6;
    g.moveTo(left.x + 2, left.y - base - 10).lineTo(left.x + 6, left.y - base - 5 + k).stroke({ width: 3, color: shade(colour, 0.2), cap: 'round' });
    g.moveTo(right.x - 1, right.y - base - 10).lineTo(right.x - 5, right.y - base - 4 - k).stroke({ width: 3, color: shade(colour, 0.2), cap: 'round' });
  } else {
    g.moveTo(left.x, left.y - base - 12).lineTo(left.x - 1, left.y - base - 2).stroke({ width: 3, color: shade(colour, 0.2), cap: 'round' });
    g.moveTo(right.x + 1, right.y - base - 12).lineTo(right.x + 2, right.y - base - 2).stroke({ width: 3, color: shade(colour, 0.2), cap: 'round' });
  }
  // the head: a light box with a dark visor and two lit eyes
  const hb = base + 16;
  block(g, -0.15, -0.13, 0.3, 0.26, 12, FACE, hb);
  const e = iso(-0.15, 0.13);
  const c = iso(0.15, 0.13);
  const v = (t: number, up: number) => [e.x + (c.x - e.x) * t, e.y + (c.y - e.y) * t - hb - up];
  if (o.back) {
    // the back of the head: a vent
    for (const up of [4, 6.5, 9]) g.moveTo(...(v(0.25, up) as [number, number])).lineTo(...(v(0.75, up) as [number, number])).stroke({ width: 1, color: 0xaab3c2 });
  } else {
    g.poly([...v(0.08, 3), ...v(0.92, 3), ...v(0.92, 9.5), ...v(0.08, 9.5)]).fill(0x2b3550);
    const eye = o.dim ? 1 : 2.2;
    for (const t of [0.3, 0.68]) {
      const [x, y] = v(t, 6.2);
      g.ellipse(x, y, 1.8, eye / 1.6).fill(0x7fe3ff);
    }
  }
  // the antenna
  const top = iso(0, 0);
  g.moveTo(top.x, top.y - hb - 12).lineTo(top.x, top.y - hb - 19).stroke({ width: 1.5, color: METAL });
  g.circle(top.x, top.y - hb - 20.5, o.lead ? 3 : 2.2).fill(o.lead ? 0xf2c14e : tint(colour, 0.3));
}

/** How tall a robot stands above its feet, on screen (for a tag or a bubble over it). */
export const ROBOT_H = { stand: 50, sit: 46 };
