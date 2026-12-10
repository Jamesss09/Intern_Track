/**
 * Internship (OJT placement) use cases.
 *
 * A user has at most one *active* placement at a time, so creating a new one
 * archives the previous inside the same transaction.
 */

import type { Internship, NewInternship } from '@/types';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { round2 } from '@/utils/timeCalculator';
import { requestSync } from '@/services/syncScheduler';

export interface CreateInternshipInput {
  user_id: number;
  company_name: string;
  position: string;
  required_hours: number;
  start_date: string;
  end_date?: string | null;
}

const assertPlacementFields = (
  fields: Pick<CreateInternshipInput, 'company_name' | 'position' | 'required_hours' | 'start_date' | 'end_date'>,
): void => {
  if (fields.company_name.trim().length < 1 || fields.company_name.trim().length > 200) {
    throw new Error('Keep the company name between 1 and 200 characters.');
  }
  if (fields.position.trim().length < 1 || fields.position.trim().length > 120) {
    throw new Error('Keep your position between 1 and 120 characters.');
  }
  if (!(fields.required_hours > 0) || fields.required_hours > 10000) {
    throw new Error('Required hours must be between 1 and 10,000.');
  }
  if (fields.end_date && fields.end_date < fields.start_date) {
    throw new Error('The end date cannot be before the start date.');
  }
};

export const createInternship = async (input: CreateInternshipInput): Promise<number> => {
  assertPlacementFields(input);

  const row: NewInternship = {
    user_id: input.user_id,
    company_name: input.company_name.trim(),
    position: input.position.trim(),
    required_hours: round2(input.required_hours),
    start_date: input.start_date,
    end_date: input.end_date || null,
  };

  const id = await withDatabaseTransaction(async (db) => {
    const archived = (await queries.listInternshipsForSync(db, input.user_id))
      .filter((item) => item.is_active === 1 && !item.deleted_at);
    await queries.archiveOtherInternships(db, input.user_id);
    for (const item of archived) {
      await queries.enqueueSyncMutation(db, {
        userId: input.user_id,
        entityType: 'internship',
        entityLocalId: item.id,
        entityRemoteId: item.remote_id,
        expectedVersion: item.cloud_version,
      });
    }

    const createdId = await queries.insertInternship(db, row);
    const created = await queries.getInternshipByIdForSync(db, createdId);
    if (!created) throw new Error('The placement could not be prepared for synchronization.');
    await queries.markEntitySyncStatus(db, 'internship', created.id, 'pending', null);
    await queries.enqueueSyncMutation(db, {
      userId: input.user_id,
      entityType: 'internship',
      entityLocalId: created.id,
      entityRemoteId: created.remote_id,
      expectedVersion: created.cloud_version,
    });
    return createdId;
  });
  requestSync(input.user_id);
  return id;
};

export const getActiveInternship = async (userId: number): Promise<Internship | null> => {
  const db = await getDatabase();
  return queries.getActiveInternship(db, userId);
};

export const listInternships = async (userId: number): Promise<Internship[]> => {
  const db = await getDatabase();
  return queries.listInternships(db, userId);
};

export const updateInternship = async (
  id: number,
  fields: Omit<CreateInternshipInput, 'user_id'>,
): Promise<void> => {
  assertPlacementFields(fields);

  const userId = await withDatabaseTransaction(async (db) => {
    const existing = await queries.getInternshipByIdForSync(db, id);
    if (!existing || existing.deleted_at) throw new Error('That placement is no longer available.');
    await queries.updateInternship(db, id, {
      company_name: fields.company_name.trim(),
      position: fields.position.trim(),
      required_hours: round2(fields.required_hours),
      start_date: fields.start_date,
      end_date: fields.end_date || null,
    });
    await queries.enqueueSyncMutation(db, {
      userId: existing.user_id,
      entityType: 'internship',
      entityLocalId: existing.id,
      entityRemoteId: existing.remote_id,
      expectedVersion: existing.cloud_version,
    });
    return existing.user_id;
  });
  requestSync(userId);
};

/** Mark the placement finished without deleting its history. */
export const closeInternship = async (id: number, endDate: string): Promise<void> => {
  const userId = await withDatabaseTransaction(async (db) => {
    const existing = await queries.getInternshipByIdForSync(db, id);
    if (!existing || existing.deleted_at) throw new Error('That placement is no longer available.');
    await db.runAsync(
      `UPDATE internships
          SET is_active = 0,
              end_date = ?,
              local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
              sync_status = 'pending',
              sync_error = NULL
        WHERE id = ?`,
      endDate,
      id,
    );
    await queries.enqueueSyncMutation(db, {
      userId: existing.user_id,
      entityType: 'internship',
      entityLocalId: existing.id,
      entityRemoteId: existing.remote_id,
      expectedVersion: existing.cloud_version,
    });
    return existing.user_id;
  });
  requestSync(userId);
};

/** Tombstones the placement and its records so deletion reaches other devices. */
export const deleteInternship = async (id: number): Promise<void> => {
  const userId = await withDatabaseTransaction(async (db) => {
    const existing = await queries.getInternshipByIdForSync(db, id);
    if (!existing || existing.deleted_at) return null;
    const deletedAt = new Date().toISOString();
    const records = await queries.listTimeRecordsByInternshipForSync(db, id);
    for (const record of records.filter((item) => !item.deleted_at)) {
      await queries.deleteTimeRecord(db, record.id, deletedAt);
      await queries.enqueueSyncMutation(db, {
        userId: existing.user_id,
        entityType: 'time_record',
        entityLocalId: record.id,
        entityRemoteId: record.remote_id,
        operation: 'delete',
        expectedVersion: record.cloud_version,
      });
    }
    await queries.deleteInternship(db, id, deletedAt);
    await queries.enqueueSyncMutation(db, {
      userId: existing.user_id,
      entityType: 'internship',
      entityLocalId: id,
      entityRemoteId: existing.remote_id,
      operation: 'delete',
      expectedVersion: existing.cloud_version,
    });
    return existing.user_id;
  });
  if (userId) requestSync(userId);
};
