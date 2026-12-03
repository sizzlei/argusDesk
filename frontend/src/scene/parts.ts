// The moving parts of the scene: boxes on their way and the conveyor.

import { Container, Graphics, Text } from 'pixi.js';
import type { Box } from '../types';

export interface Sprite {
  root: Container;
  body: Container; // lifts when hovered or selected
  g: Graphics;
  num: Text;
  badge: Container | null;
  box: Box;
  at?: string; // the room it stands in: its zone, or the intake room's unassigned half
  tx: number; // target position
  ty: number;
  depth: number;
  hover: boolean;
  leaving: boolean;
  // movement: a box travels in legs (a hop, a ride on the belt, a hop) instead of sliding
  legs: Leg[];
  exit: '' | 'truck' | 'fly'; // how a leaving box goes
  gone: number; // ms since it started leaving
  wait?: number; // ms it still stands in line before it goes (boxes leave the dock one by one)
  go?: () => void; // what it does when its turn comes
  squash: number; // ms left of the landing squash
  phase: number; // offsets idle motion so boxes do not move in step
  held?: { x: number; y: number }; // being dragged: where the pointer holds it, in world space
  beacon?: Container; // the light that turns on an urgent box: drawn once; its beam turns by scale
  chain?: Container; // its linked tickets: a chain and how many, or "차단" while one blocks it
}

/** One stretch of a box's way: through the air in an arc, or flat along the belt. */
export interface Leg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  z0: number; // depth at each end, for boxes riding the belt
  z1: number;
  arc: number; // height of the hop; 0 = flat
  air: boolean; // in the air: drawn above the walls
  dur: number;
  t: number;
}

export interface BeltTile {
  g: Graphics;
  drawn?: boolean; // the slats are drawn once and slid along; a short end tile is redrawn
  gx: number;
  gy: number;
  w: number; // length along its direction, in tiles
  axis: 'x' | 'y';
  dir: 1 | -1;
}

/** The conveyor: lane A runs along the first row, turns, and lane B runs back along the second. */
export interface Belt {
  a: number; // gy of lane A
  b: number; // gy of lane B
  end: number; // gx of the turn
  entry: number; // where a new box comes onto lane A
}
export const BELT_SPEED = 7; // tiles a second
export const BELT_UP = 7; // the belt's surface above the floor, on screen

// People who would rather not see motion get the changes without the show.
export const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const SQUASH = 260;

/**
 * How a drawn thing is thrown away. Pixi keeps a Graphics' shapes (and the
 * GPU's copy of them) when destroy is given options without `context`, and a
 * Text's style without `style`: every redraw of the floor left them behind.
 * Nothing here shares a context or a style, so both go with their owner.
 */
export const GONE = { children: true, context: true, style: true } as const;
