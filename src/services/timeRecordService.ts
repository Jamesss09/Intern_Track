/**
 * Time record use cases.
 *
 * The duration is always computed here, never accepted from the caller. If a
 * screen could pass its own `total_hours`, the on-screen total and the printed
 * total would eventually disagree. See vault note `Database` -> "The Time
 * Calculation Rule".
 */

import type { InternshipSummary, TimeRecord, TimeRecordFilter } from '@/types';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import {
  computeDayMinutes,
  daySpan,
  minutesToHours,
  timeToMinutes,
  TimeCalculationError,
  type DaySessions,
} from '@/utils/timeCalculator';
import { summarize } from '@/utils/progressCalculator';
import { assertRecordableDate } from '@/utils/dateRestriction';
import {
  endOfMonthIso,
  formatDateWithWeekday,
  formatTime12h,
  startOfMonthIso,
} from '@/utils/dateFormatter';
import { requestSync } from '@/services/syncScheduler';

export interface RecordInput extends DaySessions {
  internship_id: number;
  date: string;
  break_minutes: number;
  notes?: string | null;
}

/** Mirrors `time_records_notes_length` in the cloud schema. */
export const MAX_NOTES_LENGTH = 4000;

const normalizeNotes = (notes: string | null | undefined): string | null => {
  const trimmed = notes?.trim() || null;
  if (trimmed && trimmed.length > MAX_NOTES_LENGTH) {
    // Without this the row saves locally and every upload retries forever, with
    // only the generic sync banner to explain why.
    throw new Error('Keep the activity under 4,000 characters.');
  }
  return trimmed;
};

/**
 * A second active entry for the same placement, day, and start time.
 *
 * The database used to enforce this with a unique index. Build 10 removes that
 * index so a cloud duplicate can be restored before it is reviewed or merged,
 * which moves the rule here. The message is written for the student: it names
 * the time and day and points at the entry they already have.
 */
export class DuplicateRecordError extends Error {
  constructor(date: string, timeIn: string) {
    super(
      `You already logged a day starting at ${formatTime12h(timeIn)} on ` +
        `${formatDateWithWeekday(date)}. Open that entry to edit it instead.`,
    );
    this.name = 'DuplicateRecordError';
  }
}

/** Parse a `HH:MM` or numeric `H:MM` / `8:30` / `830` from a text input. */
export const parseTimeInput = (raw: string): string | null => {
  const trimmed = raw.trim();
  const match = /^(\d{1,2})[:.]?(\d{2})?$/.exec(trimmed);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = match[2] ? Number(match[2]) : 0;

  if (hours > 23 || minutes > 59) return null;

  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
};

/** Parse a break of `60`, `1h`, `1h30`, `1:30` into minutes. */
export const parseBreakInput = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);

  const match = /^(\d+)\s*(?:h|hr|hrs|hour|hours)?\s*(?:(\d+)\s*(?:m|min|mins|minute|minutes)?)?$/i.exec(
    trimmed,
  );
  if (!match) return null;

  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = match[2] ? Number(match[2]) : 0;
  if (minutes > 59) return null;

  return hours * 60 + minutes;
};

/**
 * Turn a day's four times into everything the row stores.
 *
 * The `time_in`/`time_out` span and both totals are all **derived here**, never
 * accepted from the caller. If a screen could pass its own `total_hours`, the
 * on-screen total, the printed total and the SQL aggregate would eventually
 * disagree — and the printed one is the number a college verifies. See vault
 * note `Database` -> "The Time Calculation Rule".
 *
 * `computeDayMinutes` runs first so a half-filled session or an over-long break
 * throws with its own message, before `daySpan` gets a chance to return a null
 * out that would hide the mistake one layer up.
 */
const resolveDurations = (input: DaySessions & { break_minutes: number }) => {
  const totalMinutes = computeDayMinutes(input, input.break_minutes);
  const span = daySpan(input);

  // Unreachable: `computeDayMinutes` rejects a day with no sessions, and
  // `daySpan` returns nulls only for exactly that case. Narrowed rather than
  // defaulted so a future change cannot write the literal "null" into the row.
  if (span.time_in === null || span.time_out === null) {
    throw new TimeCalculationError('Enter at least one session — AM or PM time in and time out');
  }

  return {
    time_in: span.time_in,
    time_out: span.time_out,
    total_minutes: totalMinutes,
    total_hours: minutesToHours(totalMinutes),
  };
};

/**
 * Add a day.
 *
 * `assertRecordableDate` runs **before** the duration is computed and before the
 * database is opened. This is the authoritative enforcement of the current-day
 * rule: the screen already refuses to submit another date, and the form schema
 * already rejects it, but a check that lives only in the UI is a suggestion.
 * Anything reaching this function — a screen, a future caller, a stray
 * `setValue` — is checked here.
 */
export const createRecord = async (input: RecordInput): Promise<number> => {
  assertRecordableDate(input.date);

  const durations = resolveDurations(input);
  const notes = normalizeNotes(input.notes);

  const result = await withDatabaseTransaction(async (db) => {
    const internship = await queries.getInternshipByIdForSync(db, input.internship_id);
    if (!internship || internship.deleted_at) {
      throw new Error('That placement is no longer available.');
    }
    const duplicate = await queries.findActiveTimeRecordByStart(
      db,
      input.internship_id,
      input.date,
      durations.time_in,
    );
    if (duplicate) throw new DuplicateRecordError(input.date, durations.time_in);
    const id = await queries.insertTimeRecord(db, {
      internship_id: input.internship_id,
      date: input.date,
      ...durations,
      am_time_in: input.am_in,
      am_time_out: input.am_out,
      pm_time_in: input.pm_in,
      pm_time_out: input.pm_out,
      break_minutes: input.break_minutes,
      notes,
    });
    const created = await queries.getTimeRecordByIdForSync(db, id);
    if (!created) throw new Error('The record could not be prepared for synchronization.');
    await queries.markEntitySyncStatus(db, 'time_record', id, 'pending', null);
    await queries.enqueueSyncMutation(db, {
      userId: internship.user_id,
      entityType: 'time_record',
      entityLocalId: id,
      entityRemoteId: created.remote_id,
      expectedVersion: created.cloud_version,
    });
    return { id, userId: internship.user_id };
  });
  requestSync(result.userId);
  return result.id;
};

/**
 * Correct a day that is already recorded.
 *
 * The stored date is read first, both because the current-day rule needs it — an
 * update may keep the date it already has, but may not move to another — and
 * because a `UPDATE` matching zero rows reports success, so an unknown id would
 * otherwise fail silently and the user would watch their edit evaporate.
 */
export const updateRecord = async (id: number, input: Omit<RecordInput, 'internship_id'>) => {
  const db = await getDatabase();
  const existing = await queries.getTimeRecordById(db, id);
  if (!existing) throw new Error('That day is no longer in the log.');

  assertRecordableDate(input.date, existing.date);

  const durations = resolveDurations(input);
  const notes = normalizeNotes(input.notes);

  const userId = await withDatabaseTransaction(async (txn) => {
    const current = await queries.getTimeRecordByIdForSync(txn, id);
    if (!current || current.deleted_at) throw new Error('That day is no longer in the log.');
    const internship = await queries.getInternshipByIdForSync(txn, current.internship_id);
    if (!internship) throw new Error('That placement is no longer available.');
    const duplicate = await queries.findActiveTimeRecordByStart(
      txn,
      current.internship_id,
      input.date,
      durations.time_in,
      id,
    );
    if (duplicate) throw new DuplicateRecordError(input.date, durations.time_in);
    await queries.updateTimeRecord(txn, id, {
      date: input.date,
      ...durations,
      am_time_in: input.am_in,
      am_time_out: input.am_out,
      pm_time_in: input.pm_in,
      pm_time_out: input.pm_out,
      break_minutes: input.break_minutes,
      notes,
    });
    await queries.enqueueSyncMutation(txn, {
      userId: internship.user_id,
      entityType: 'time_record',
      entityLocalId: id,
      entityRemoteId: current.remote_id,
      expectedVersion: current.cloud_version,
    });
    return internship.user_id;
  });
  requestSync(userId);
};

export const getRecordById = async (id: number): Promise<TimeRecord | null> => {
  const db = await getDatabase();
  return queries.getTimeRecordById(db, id);
};

export const deleteRecord = async (id: number): Promise<void> => {
  const userId = await withDatabaseTransaction(async (db) => {
    const record = await queries.getTimeRecordByIdForSync(db, id);
    if (!record || record.deleted_at) return null;
    const internship = await queries.getInternshipByIdForSync(db, record.internship_id);
    if (!internship) throw new Error('That placement is no longer available.');
    const deletedAt = new Date().toISOString();
    await queries.deleteTimeRecord(db, id, deletedAt);
    await queries.enqueueSyncMutation(db, {
      userId: internship.user_id,
      entityType: 'time_record',
      entityLocalId: id,
      entityRemoteId: record.remote_id,
      operation: 'delete',
      expectedVersion: record.cloud_version,
    });
    return internship.user_id;
  });
  if (userId) requestSync(userId);
};

export const listByInternship = async (internshipId: number): Promise<TimeRecord[]> => {
  const db = await getDatabase();
  return queries.listTimeRecords(db, internshipId);
};

/**
 * The filtered records listing behind the Records tab's filter sheet.
 *
 * An empty filter is the same query as `listByInternship`, so there is no
 * separate "unfiltered" code path for the screen to get wrong.
 */
export const listFiltered = async (
  internshipId: number,
  filter: TimeRecordFilter,
): Promise<TimeRecord[]> => {
  const db = await getDatabase();
  return queries.filterTimeRecords(db, internshipId, filter);
};

export interface DailyTotal {
  date: string;
  total_minutes: number;
  total_hours: number;
}

export const getDailyTotals = async (internshipId: number): Promise<DailyTotal[]> => {
  const db = await getDatabase();
  const rows = await queries.getDailyTotals(db, internshipId);
  return rows.map((row) => ({
    date: row.date,
    total_minutes: row.total_minutes,
    total_hours: minutesToHours(row.total_minutes),
  }));
};

/** What the placement has logged, per month, so the export screen can offer the right one. */
export interface MonthSummary {
  /** `YYYY-MM`. */
  month: string;
  total_minutes: number;
  total_hours: number;
  day_count: number;
}

/**
 * The months that have records, oldest first.
 *
 * Backed by a `GROUP BY` over `substr(date, 1, 7)`, so it is a single query
 * rather than N — the export screen calls it on every month change.
 */
export const listMonthsWithRecords = async (internshipId: number): Promise<MonthSummary[]> => {
  const db = await getDatabase();
  const rows = await queries.listMonthsWithRecords(db, internshipId);

  return rows.map((row) => ({
    month: row.month,
    total_minutes: row.total_minutes,
    total_hours: minutesToHours(row.total_minutes),
    day_count: row.day_count,
  }));
};

/**
 * One month's attendance records and their total, in a single call.
 *
 * The TMC export takes **this** and nothing else, so the document is built from
 * one query with one set of bounds. A month with no records is a legitimate
 * answer — a student back-filling a placement is allowed to print a blank
 * sheet — so this does not throw; it returns an empty list and a zero total, and
 * the screen is what decides whether that is worth warning about.
 */
export const getMonthAttendance = async (
  internshipId: number,
  monthIso: string,
): Promise<{ records: TimeRecord[]; total_minutes: number; total_hours: number; day_count: number }> => {
  const db = await getDatabase();
  const from = startOfMonthIso(monthIso);
  const to = endOfMonthIso(monthIso);

  const records = await queries.listMonthRecords(db, internshipId, from, to);
  const totals = await queries.getMonthTotals(db, internshipId, from, to);

  return {
    records,
    total_minutes: totals?.total_minutes ?? 0,
    total_hours: minutesToHours(totals?.total_minutes ?? 0),
    day_count: totals?.day_count ?? 0,
  };
};

/** True when a stored `HH:MM` is usable, for validating a partial form. */
export const isValidTime = (value: string | null | undefined): value is string =>
  typeof value === 'string' && timeToMinutes(value) !== null;

/**
 * The single source of truth for "how far along am I".
 *
 * Sums integer minutes and converts once, so 33 days of 8 h 50 min land on
 * exactly 291.00 rather than 290.99999999999994.
 */
export const getSummary = async (internshipId: number, requiredHours: number): Promise<InternshipSummary> => {
  const db = await getDatabase();
  const totals = await queries.getHoursTotals(db, internshipId);

  return summarize(requiredHours, totals?.total_minutes ?? 0, totals?.day_count ?? 0);
};

export { TimeCalculationError };
