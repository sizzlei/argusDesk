// The roof garden's planters: which folders get one, and in what order.
// Kept apart from the drawing so it can be tested without a screen.

import type { RoofSession } from '../types';

/** A session counts as at work for this long after it last wrote anything. */
export const FRESH = 30 * 60_000;
/** Planters on the deck; the other folders wait on the seedling shelf. */
export const BEDS = 6;

/** One planter: a folder Claude Code works in, with its sessions (newest first). */
export interface Bed {
  place: string;
  folder: string;
  sessions: RoofSession[];
}

const RANK: Record<RoofSession['state'], number> = { wait: 0, tool: 1, think: 1, idle: 2 };

/**
 * The planters on the deck: one per folder. With more folders than planters,
 * those that need me come first (a question waiting), then those at work,
 * then resting ones, then those that stopped; the rest are counted on the shelf.
 */
export function bedsOf(sessions: RoofSession[], now: number): { beds: Bed[]; shelved: number } {
  const by = new Map<string, Bed>();
  for (const x of [...sessions].sort((a, b) => Date.parse(b.last) - Date.parse(a.last))) {
    const bed = by.get(x.place) ?? { place: x.place, folder: x.folder, sessions: [] };
    bed.sessions.push(x);
    by.set(x.place, bed);
  }
  const rank = (b: Bed) => Math.min(...b.sessions.map((x) => (now - Date.parse(x.last) < FRESH ? RANK[x.state] : 3)));
  const all = [...by.values()];
  for (const b of all) b.sessions.sort((x, y) => (now - Date.parse(x.last) < FRESH ? RANK[x.state] : 3) - (now - Date.parse(y.last) < FRESH ? RANK[y.state] : 3) || Date.parse(y.last) - Date.parse(x.last));
  all.sort((a, b) => rank(a) - rank(b) || Date.parse(b.sessions[0].last) - Date.parse(a.sessions[0].last));
  return { beds: all.slice(0, BEDS), shelved: Math.max(0, all.length - BEDS) };
}

/** Sessions that wait for me: a question asked, within the fresh window. */
export const waitingSessions = (sessions: RoofSession[], now: number) => sessions.filter((x) => x.state === 'wait' && now - Date.parse(x.last) < FRESH);

