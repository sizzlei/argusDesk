// The databases a ticket works on (the settings' target_field), and what
// follows from them: open requests on the same database, and deployments
// on the same day that touch the same database.

import { deployWhen } from './deploy';
import type { Box, Snapshot } from './types';

/** Whether a box is still to be worked on: not finished and not sent back. */
export function isOpen(snap: Snapshot | null, b: Box) {
  const kind = snap?.spaces.find((s) => s.id === b.space)?.zones.find((z) => z.id === b.zone)?.kind;
  return kind !== 'done' && kind !== 'returned';
}

/** The databases two boxes both work on (names compared without case). */
export function shared(a: Box, b: Box): string[] {
  if (!a.targets?.length || !b.targets?.length) return [];
  const theirs = new Set(b.targets.map((t) => t.toLowerCase()));
  return a.targets.filter((t) => theirs.has(t.toLowerCase()));
}

export interface Link {
  box: Box;
  dbs: string[]; // what they have in common
}

/** The other open requests on any of this box's databases, the oldest first. */
export function related(snap: Snapshot | null, box: Box): Link[] {
  if (!snap || !box.targets?.length) return [];
  return snap.boxes
    .filter((b) => b.key !== box.key && isOpen(snap, b))
    .map((b) => ({ box: b, dbs: shared(box, b) }))
    .filter((l) => l.dbs.length)
    .sort((x, y) => x.box.created.localeCompare(y.box.created));
}

/**
 * The open deployments that go out on the same day as this box's and touch
 * one of its databases. Empty when the box has no date or is not open.
 */
export function sameDayClashes(snap: Snapshot | null, box: Box): Link[] {
  const day = deployWhen(box)?.day;
  if (!snap || !day || !isOpen(snap, box)) return [];
  return related(snap, box).filter((l) => deployWhen(l.box)?.day === day);
}

/** Every open box whose deployment day shares a database with another's: key → the others. */
export function clashMap(snap: Snapshot | null): Map<string, Link[]> {
  const out = new Map<string, Link[]>();
  for (const b of snap?.boxes ?? []) {
    const c = sameDayClashes(snap, b);
    if (c.length) out.set(b.key, c);
  }
  return out;
}

/** A short line naming the clashes: "order_db · REQ-12, REQ-15". */
export function clashText(links: Link[]): string {
  const dbs = [...new Set(links.flatMap((l) => l.dbs))];
  return `${dbs.join(', ')} · ${links.map((l) => l.box.key).join(', ')}`;
}
