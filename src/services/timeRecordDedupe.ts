/**
 * Collapse the exact copies that a re-log leaves behind.
 *
 * A student who reinstalls before a cloud restore completes sees an empty
 * Records tab, logs the same day again, and the second copy uploads next to the
 * first. The two rows describe the same work with the same times and notes, so
 * keeping both double-counts the hours on the dashboard and in the printed TMC.
 *
 * The rule is deliberately narrow: **every** field that describes the day must
 * match. Two sessions that start at the same minute but carry different notes,
 * breaks, or end times may be a correction or a split shift, and silently
 * deleting either would lose a fact the student entered. Those stay visible and
 * the student chooses. Only the oldest byte-identical copy survives; the others
 * are soft-deleted and their deletion is queued for the cloud, so the cleanup
 * reaches Supabase instead of being undone by the next pull.
 *
 * Runs once per app session, after a complete pull. Existing rows with a queued
 * edit are excluded by the query, so a save that is still in flight is never
 * turned into a tombstone.
 */

import { withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import type { TimeRecord } from '@/types';

/**
 * The identity of a day for duplicate purposes.
 *
 * Null session times are normal — a half-day has no PM session — so they are
 * folded into a sentinel that a real `HH:MM` cannot produce. The separator is a
 * NUL because no field can contain one.
 */
const duplicateKey = (row: TimeRecord): string =>
  [
    row.internship_id,
    row.date,
    row.time_in,
    row.time_out,
    row.am_time_in ?? '',
    row.am_time_out ?? '',
    row.pm_time_in ?? '',
    row.pm_time_out ?? '',
    row.break_minutes,
    row.notes ?? '',
  ].join('\u0000');

/**
 * Soft-delete every exact duplicate after the oldest copy.
 *
 * Returns how many rows were collapsed. Zero is the normal answer and does not
 * mean anything failed.
 */
export const collapseExactDuplicateDays = async (userId: number): Promise<number> =>
  withDatabaseTransaction(async (db) => {
    const rows = await queries.listSyncedTimeRecordsForDedupe(db, userId);

    const groups = new Map<string, TimeRecord[]>();
    for (const row of rows) {
      const key = duplicateKey(row);
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }

    const deletedAt = new Date().toISOString();
    let collapsed = 0;

    for (const group of groups.values()) {
      if (group.length < 2) continue;

      // The query already orders oldest-first; sorting here keeps the rule
      // local so a future ORDER BY change cannot silently pick a newer copy.
      const [, ...duplicates] = [...group].sort(
        (a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id,
      );

      for (const row of duplicates) {
        await queries.deleteTimeRecord(db, row.id, deletedAt);
        await queries.enqueueSyncMutation(db, {
          userId,
          entityType: 'time_record',
          entityLocalId: row.id,
          entityRemoteId: row.remote_id,
          operation: 'delete',
          expectedVersion: row.cloud_version,
        });
        collapsed += 1;
      }
    }

    return collapsed;
  });
