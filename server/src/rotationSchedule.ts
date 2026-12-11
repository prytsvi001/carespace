// server/src/rotationSchedule.ts
// Shared rotation schedule — must stay in sync with ShiftCalendar.tsx.
// Used by both statistics.ts (hours calculation) and duty.ts (who's on
// support shift today).
export const ROTATION_BLOCKS = [
  { morning: 'Nicky Brown', night: 'Julia Manson' },
  { morning: 'Jonathan Lewis', night: 'Victoria Davis' },
  { morning: 'Julia Manson', night: 'Nicky Brown' },
  { morning: 'Victoria Davis', night: 'Jonathan Lewis' },
] as const;

// Internal-only CalendarEvent.leaveType marker (never user-selectable, never
// returned by GET /api/calendar) — stamped by PATCH /api/calendar/:id/reschedule
// on a rotation agent's native day when their SHIFT is dragged to another day
// or deleted.
// Tells statsHelpers.ts's rotation fallback that this day was vacated, so it
// stops crediting a shift nobody works anymore on top of the one now counted
// (as an "extra shift") on the day it moved to.
export const SHIFT_REASSIGNED = 'SHIFT_REASSIGNED';

// Last working day (inclusive, YYYY-MM-DD) of agents who left the company.
// The rotation pattern itself stays untouched so past days keep their
// pairs; after this day their rotation slot simply credits nobody (the
// covering agent's manual calendar SHIFT counts as an extra shift), and they
// drop out of statistics for ranges that start after it.
export const AGENT_LAST_DAY: Record<string, string> = {
  'Jonathan Lewis': '2026-11-30',
};

export function agentActiveOn(agentName: string, dateKey: string): boolean {
  const last = AGENT_LAST_DAY[agentName];
  return !last || dateKey <= last;
}

export function getRotationPair(date: Date): { morning: string; night: string } | null {
  const ROTATION_START_UTC = Date.UTC(2026, 5, 1); // 2026-06-01
  const dayUTC = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const daysSinceStart = Math.round((dayUTC - ROTATION_START_UTC) / (24 * 60 * 60 * 1000));
  if (daysSinceStart < 0) return null;
  const block = Math.floor(daysSinceStart / 4) % ROTATION_BLOCKS.length;
  return ROTATION_BLOCKS[block];
}
