import * as Network from 'expo-network';
import type {
  Internship,
  SyncConflict,
  SyncConflictResolution,
  SyncEntity,
  SyncQueueItem,
  TimeRecord,
  User,
} from '@/types';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { supabase } from '@/lib/supabase';
import { cacheCloudAvatar, readAvatarBytes } from '@/services/avatarService';
import { setSyncHandler } from '@/services/syncScheduler';
import { collapseExactDuplicateDays } from '@/services/timeRecordDedupe';
import { readBlobBytes } from '@/utils/blobBytes';

export type SyncStatus = 'offline' | 'syncing' | 'synced' | 'error';

export interface SyncSnapshot {
  status: SyncStatus;
  /** Everything still in the outbox: profile, placement, avatar, and days. */
  pending: number;
  /** Active days the cloud has not acknowledged yet. */
  pendingRecords: number;
  conflicts: number;
  error: string | null;
  lastSyncedAt: string | null;
  sessionExpired: boolean;
}

export interface SyncOptions {
  /**
   * Retry outbox items even when their backoff window has not elapsed.
   *
   * Backoff protects the server from a failing client, but a student tapping
   * "Sync now" is explicitly asking for that retry, so the manual and network
   * reconnect paths force one pass.
   */
  force?: boolean;
}

interface CloudProfile extends queries.CloudProfileCache {
  id: string;
}

type CloudInternship = queries.CloudInternshipCache & { user_id: string };
type CloudTimeRecord = queries.CloudTimeRecordCache & { user_id: string };
type CloudRow = CloudProfile | CloudInternship | CloudTimeRecord;
type PushResult = { version: number; updated_at: string };

const ENTITY_ORDER: Exclude<SyncEntity, 'avatar'>[] = [
  'profile',
  'internship',
  'time_record',
];
const PAGE_SIZE = 200;
const AVATAR_BUCKET = 'interntrack-avatars';

let snapshot: SyncSnapshot = {
  status: 'offline',
  pending: 0,
  pendingRecords: 0,
  conflicts: 0,
  error: null,
  lastSyncedAt: null,
  sessionExpired: false,
};
const listeners = new Set<(value: SyncSnapshot) => void>();
let activeUserId: number | null = null;
let generation = 0;
let running: Promise<void> | null = null;
let rerunRequested = false;
let rerunForceRequested = false;

const messageOf = (error: unknown, fallback = 'Synchronization failed.'): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'object' && error && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return fallback;
};

/**
 * Postgres reports a primary-key collision as `23505`.
 *
 * Every local day receives its Supabase UUID at insert time, so a retry after a
 * lost upload response is an insert of an id that already exists. That is not a
 * failure to report forever — it is proof the first attempt landed.
 */
const isDuplicateKeyError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: unknown }).code === '23505';

const publish = (next: Partial<SyncSnapshot>) => {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => listener(snapshot));
};

const isCurrent = (userId: number, expectedGeneration: number) =>
  activeUserId === userId && generation === expectedGeneration;

export const getSyncSnapshot = (): SyncSnapshot => snapshot;

export const subscribeSync = (listener: (value: SyncSnapshot) => void) => {
  listeners.add(listener);
  listener(snapshot);
  return () => listeners.delete(listener);
};

export const setActiveSyncUser = (userId: number | null): void => {
  if (activeUserId === userId) return;
  activeUserId = userId;
  generation += 1;
  rerunRequested = false;
  rerunForceRequested = false;
  snapshot = {
    status: 'offline',
    pending: 0,
    pendingRecords: 0,
    conflicts: 0,
    error: null,
    lastSyncedAt: null,
    sessionExpired: false,
  };
  listeners.forEach((listener) => listener(snapshot));
};

const avatarObjectPath = (authUserId: string) => `${authUserId}/avatar.jpg`;

const readLocalEntity = async (
  item: SyncQueueItem,
): Promise<User | Internship | TimeRecord | null> => {
  const db = await getDatabase();
  if (item.entity_type === 'profile' || item.entity_type === 'avatar') {
    return queries.getUserById(db, item.entity_local_id);
  }
  if (item.entity_type === 'internship') {
    return queries.getInternshipByIdForSync(db, item.entity_local_id);
  }
  return queries.getTimeRecordByIdForSync(db, item.entity_local_id);
};

const profilePayload = (user: User) => ({
  full_name: user.full_name,
  ...(user.username === undefined ? {} : { username: user.username }),
  student_id: user.student_id,
  course: user.course,
  year_level: user.year_level,
  block: user.block,
  avatar_path: user.avatar_path && user.auth_user_id
    ? avatarObjectPath(user.auth_user_id)
    : null,
});

const internshipPayload = (row: Internship, authUserId: string) => ({
  id: row.remote_id,
  user_id: authUserId,
  company_name: row.company_name,
  position: row.position,
  required_hours: row.required_hours,
  start_date: row.start_date,
  end_date: row.end_date,
  is_active: row.is_active === 1,
  deleted_at: row.deleted_at,
});

const timeRecordPayload = (
  row: TimeRecord,
  internshipRemoteId: string,
  authUserId: string,
) => ({
  id: row.remote_id,
  user_id: authUserId,
  internship_id: internshipRemoteId,
  date: row.date,
  time_in: row.time_in,
  time_out: row.time_out,
  am_time_in: row.am_time_in,
  am_time_out: row.am_time_out,
  pm_time_in: row.pm_time_in,
  pm_time_out: row.pm_time_out,
  break_minutes: row.break_minutes,
  total_minutes: row.total_minutes,
  notes: row.notes,
  deleted_at: row.deleted_at,
});

const readRemoteEntity = async (
  entityType: Exclude<SyncEntity, 'avatar'>,
  remoteId: string,
): Promise<CloudRow | null> => {
  const table =
    entityType === 'profile'
      ? 'profiles'
      : entityType === 'internship'
        ? 'internships'
        : 'time_records';
  const { data, error } = await supabase.from(table).select('*').eq('id', remoteId).maybeSingle();
  if (error) throw error;
  return data as CloudRow | null;
};

const recordConflict = async (
  item: SyncQueueItem,
  local: User | Internship | TimeRecord,
  remote: CloudRow,
) => {
  await withDatabaseTransaction(async (db) => {
    const queued = await queries.getSyncQueueItem(
      db,
      item.user_id,
      item.entity_type,
      item.entity_local_id,
    );
    if (!queued) return;
    await queries.recordSyncConflict(db, {
      userId: item.user_id,
      entityType: item.entity_type,
      entityLocalId: item.entity_local_id,
      entityRemoteId: item.entity_remote_id,
      localPayload: JSON.stringify(local),
      remotePayload: JSON.stringify(remote),
      remoteVersion: Number(remote.version),
    });
    if (item.entity_type !== 'avatar') {
      await queries.markEntitySyncStatus(
        db,
        item.entity_type,
        item.entity_local_id,
        'conflict',
        'This item was changed on another device.',
      );
    }
    await queries.completeSyncMutation(db, queued.id, item.user_id);
  });
};

const finishSuccessfulPush = async (
  item: SyncQueueItem,
  localUpdatedAt: string,
  version: number,
  updatedAt: string,
) => {
  await withDatabaseTransaction(async (db) => {
    const queued = await queries.getSyncQueueItem(
      db,
      item.user_id,
      item.entity_type,
      item.entity_local_id,
    );
    if (!queued) return;

    const current =
      item.entity_type === 'profile'
        ? await queries.getUserById(db, item.entity_local_id)
        : item.entity_type === 'internship'
          ? await queries.getInternshipByIdForSync(db, item.entity_local_id)
          : await queries.getTimeRecordByIdForSync(db, item.entity_local_id);
    if (!current) {
      await queries.completeSyncMutation(db, queued.id, item.user_id);
      return;
    }

    if (current.local_updated_at !== localUpdatedAt || queued.updated_at !== item.updated_at) {
      await queries.updateEntityCloudMetadata(
        db,
        item.entity_type as Exclude<SyncEntity, 'avatar'>,
        item.entity_local_id,
        version,
        updatedAt,
        'pending',
      );
      await queries.enqueueSyncMutation(db, {
        userId: item.user_id,
        entityType: item.entity_type,
        entityLocalId: item.entity_local_id,
        entityRemoteId: item.entity_remote_id,
        operation: 'deleted_at' in current && current.deleted_at ? 'delete' : 'upsert',
        expectedVersion: version,
      });
      return;
    }

    await queries.updateEntityCloudMetadata(
      db,
      item.entity_type as Exclude<SyncEntity, 'avatar'>,
      item.entity_local_id,
      version,
      updatedAt,
    );
    await queries.completeSyncMutation(db, queued.id, item.user_id);
  });
};

const pushAvatar = async (item: SyncQueueItem, user: User) => {
  if (!user.auth_user_id) throw new Error('The local profile is not linked to Supabase Auth.');
  const path = avatarObjectPath(user.auth_user_id);
  if (item.operation === 'delete' || !user.avatar_path) {
    const { error } = await supabase.storage.from(AVATAR_BUCKET).remove([path]);
    if (error) throw error;
  } else {
    const bytes = await readAvatarBytes(user.avatar_path);
    const { error } = await supabase.storage.from(AVATAR_BUCKET).upload(path, bytes, {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (error) throw error;
  }

  await withDatabaseTransaction(async (db) => {
    const current = await queries.getSyncQueueItem(
      db,
      item.user_id,
      'avatar',
      item.entity_local_id,
    );
    if (current?.updated_at === item.updated_at) {
      await queries.completeSyncMutation(db, current.id, item.user_id);
    }
  });
};

/**
 * Finish a first upload that landed but whose response never arrived.
 *
 * The row already exists with the UUID this device generated, so the retry's
 * insert is rejected with `23505`. If the cloud content still matches the local
 * row, the first attempt simply succeeded and the current version is adopted.
 * If they differ, the caller records a conflict instead: a backup restored on a
 * second device must never overwrite a newer correction in the cloud.
 */
const adoptExistingVersionedRow = async (
  table: 'internships' | 'time_records',
  remoteId: string,
  authUserId: string,
  changes: Record<string, unknown>,
): Promise<PushResult | null> => {
  const existing = await supabase
    .from(table)
    .select('*')
    .eq('id', remoteId)
    .eq('user_id', authUserId)
    .maybeSingle();
  if (existing.error) throw existing.error;

  const remote = existing.data as Record<string, unknown> | null;
  const version = Number(remote?.version);
  const updatedAt = remote?.updated_at;
  if (!remote || !Number.isFinite(version) || typeof updatedAt !== 'string') return null;

  const sameContent = Object.entries(changes).every(
    ([field, value]) => remote[field] === value,
  );
  if (!sameContent) return null;

  return { version, updated_at: updatedAt };
};

const pushVersionedItem = async (
  item: SyncQueueItem,
  local: User | Internship | TimeRecord,
  authUserId: string,
) => {
  if (item.entity_type === 'avatar') throw new Error('Avatar uploads are not versioned rows.');
  const entityType = item.entity_type;
  let result: PushResult | null = null;

  if (entityType === 'profile') {
    const response = await supabase
      .from('profiles')
      .update(profilePayload(local as User))
      .eq('id', authUserId)
      .eq('version', item.expected_version)
      .select('version, updated_at')
      .maybeSingle();
    if (response.error) throw response.error;
    result = response.data as PushResult | null;
  } else if (entityType === 'internship') {
    const row = local as Internship;
    const payload = internshipPayload(row, authUserId);
    if (item.expected_version === 0) {
      const response = await supabase
        .from('internships')
        .insert(payload)
        .select('version, updated_at')
        .single();
      if (response.error) {
        if (!isDuplicateKeyError(response.error)) throw response.error;
        const { id: _id, user_id: _userId, ...changes } = payload;
        result = await adoptExistingVersionedRow(
          'internships',
          row.remote_id,
          authUserId,
          changes,
        );
        if (!result && row.is_active === 1 && !row.deleted_at) {
          // A reinstall can create a new local placement before the cloud one
          // is pulled. The UUID insert then collides with the single-active
          // index rather than the primary key. Archive the stale active row and
          // retry, so the days logged under the new placement can follow it.
          const active = await supabase
            .from('internships')
            .select('id, version')
            .eq('user_id', authUserId)
            .eq('is_active', true)
            .is('deleted_at', null)
            .maybeSingle();
          if (active.error) throw active.error;
          if (active.data && active.data.id !== row.remote_id) {
            const archived = await supabase
              .from('internships')
              .update({ is_active: false })
              .eq('id', active.data.id)
              .eq('user_id', authUserId)
              .eq('version', active.data.version)
              .select('version')
              .maybeSingle();
            if (archived.error) throw archived.error;
            if (archived.data) {
              const retried = await supabase
                .from('internships')
                .insert(payload)
                .select('version, updated_at')
                .single();
              if (retried.error) throw retried.error;
              result = retried.data as PushResult;
            }
          }
        }
      } else {
        result = response.data as PushResult;
      }
    } else {
      const { id: _id, user_id: _userId, ...changes } = payload;
      const response = await supabase
        .from('internships')
        .update(changes)
        .eq('id', row.remote_id)
        .eq('user_id', authUserId)
        .eq('version', item.expected_version)
        .select('version, updated_at')
        .maybeSingle();
      if (response.error) throw response.error;
      result = response.data as PushResult | null;
    }
  } else {
    const row = local as TimeRecord;
    const db = await getDatabase();
    const internship = await queries.getInternshipByIdForSync(db, row.internship_id);
    if (!internship) throw new Error('The record has no local placement.');
    const payload = timeRecordPayload(row, internship.remote_id, authUserId);
    if (item.expected_version === 0) {
      const response = await supabase
        .from('time_records')
        .insert(payload)
        .select('version, updated_at')
        .single();
      if (response.error) {
        if (!isDuplicateKeyError(response.error)) throw response.error;
        const { id: _id, user_id: _userId, internship_id: _internshipId, ...changes } =
          payload;
        result = await adoptExistingVersionedRow(
          'time_records',
          row.remote_id,
          authUserId,
          changes,
        );
        if (!result && !row.deleted_at) {
          // The same day may already exist under a different UUID on another
          // device. Surface both versions for review instead of retrying a
          // unique-constraint violation until the outbox gives up.
          const conflicting = await supabase
            .from('time_records')
            .select('*')
            .eq('user_id', authUserId)
            .eq('internship_id', internship.remote_id)
            .eq('date', row.date)
            .eq('time_in', row.time_in)
            .is('deleted_at', null)
            .maybeSingle();
          if (conflicting.error) throw conflicting.error;
          if (conflicting.data) {
            await recordConflict(item, local, conflicting.data as CloudRow);
            return;
          }
        }
      } else {
        result = response.data as PushResult;
      }
    } else {
      const {
        id: _id,
        user_id: _userId,
        internship_id: _internshipId,
        ...changes
      } = payload;
      const response = await supabase
        .from('time_records')
        .update(changes)
        .eq('id', row.remote_id)
        .eq('user_id', authUserId)
        .eq('version', item.expected_version)
        .select('version, updated_at')
        .maybeSingle();
      if (response.error) throw response.error;
      result = response.data as PushResult | null;
    }
  }

  if (!result) {
    const remoteId = entityType === 'profile'
      ? authUserId
      : (local as Internship | TimeRecord).remote_id;
    const remote = await readRemoteEntity(entityType, remoteId);
    if (!remote) throw new Error('The cloud item no longer exists.');
    await recordConflict(item, local, remote);
    return;
  }

  await finishSuccessfulPush(
    item,
    local.local_updated_at,
    Number(result.version),
    String(result.updated_at),
  );
};

const retryAt = (attemptCount: number) => {
  const delaySeconds = Math.min(3600, 5 * 2 ** Math.min(attemptCount, 9));
  return new Date(Date.now() + delaySeconds * 1000).toISOString();
};

interface PushOutcome {
  /** The first failure, kept so the caller can report an honest status. */
  error: unknown | null;
  /** Mutations the cloud acknowledged in this pass. */
  uploaded: number;
}

/**
 * Send every ready mutation, and stop only when the user changes underneath us.
 *
 * The old loop rethrew on the first failure. One undeliverable avatar therefore
 * ended the pass before `pull` ran, so a download-only bug looked like a total
 * sync failure and kept every saved day off the device. Failures are recorded
 * and retried by the outbox on their own schedule; the first one is returned so
 * the caller can still report an honest status.
 *
 * `uploaded` counts acknowledgements so a caller whose pull half failed can
 * still tell open screens that local rows changed — otherwise a day labeled
 * "Not backed up" stays stale until the app is reopened.
 */
const push = async (
  user: User,
  expectedGeneration: number,
  ignoreBackoff = false,
): Promise<PushOutcome> => {
  const db = await getDatabase();
  const items = await queries.listReadySyncMutations(
    db,
    user.id,
    new Date().toISOString(),
    50,
    ignoreBackoff,
  );
  let firstError: unknown = null;
  let uploaded = 0;
  const failedInternshipIds = new Set<number>();

  for (const item of items) {
    if (!isCurrent(user.id, expectedGeneration)) return { error: firstError, uploaded };
    try {
      const local = await readLocalEntity(item);
      if (!local) {
        await queries.completeSyncMutation(db, item.id, user.id);
        continue;
      }
      if (item.entity_type === 'time_record' && item.operation !== 'delete') {
        const parentId = (local as TimeRecord).internship_id;
        const parentStillQueued =
          failedInternshipIds.has(parentId) ||
          Boolean(await queries.getSyncQueueItem(db, user.id, 'internship', parentId));
        if (parentStillQueued) {
          // The day cannot land before its placement. Skipping it preserves its
          // retry budget instead of recording a foreign-key failure it cannot fix.
          continue;
        }
      }
      if (item.entity_type === 'avatar') {
        await pushAvatar(item, local as User);
      } else {
        await pushVersionedItem(item, local, user.auth_user_id!);
      }
      uploaded += 1;
    } catch (error) {
      firstError ??= error;
      if (item.entity_type === 'internship') failedInternshipIds.add(item.entity_local_id);
      await queries.failSyncMutation(
        db,
        item.id,
        user.id,
        messageOf(error),
        retryAt(item.attempt_count),
      );
    }
  }

  return { error: firstError, uploaded };
};

const initializeLegacyBaseline = async (user: User): Promise<User> => {
  if (user.cloud_version > 0 || !user.auth_user_id) return user;
  const remote = await readRemoteEntity('profile', user.auth_user_id);
  if (!remote) throw new Error('Your cloud profile could not be loaded.');
  await queries.updateEntityCloudMetadata(
    await getDatabase(),
    'profile',
    user.id,
    Number(remote.version),
    String(remote.updated_at),
    'local',
  );
  return (await queries.getUserById(await getDatabase(), user.id)) ?? user;
};

const ensureInitialOutbox = async (input: User): Promise<User> => {
  const user = await initializeLegacyBaseline(input);
  await withDatabaseTransaction(async (db) => {
    const profileQueued = await queries.getSyncQueueItem(db, user.id, 'profile', user.id);
    if (user.sync_status !== 'synced' && user.sync_status !== 'conflict' && !profileQueued) {
      await queries.markEntitySyncStatus(db, 'profile', user.id, 'pending', null);
      await queries.enqueueSyncMutation(db, {
        userId: user.id,
        entityType: 'profile',
        entityLocalId: user.id,
        entityRemoteId: user.auth_user_id,
        expectedVersion: user.cloud_version,
      });
      if (user.avatar_path) {
        await queries.enqueueSyncMutation(db, {
          userId: user.id,
          entityType: 'avatar',
          entityLocalId: user.id,
          entityRemoteId: user.auth_user_id,
          expectedVersion: user.cloud_version,
        });
      }
    }

    for (const row of await queries.listInternshipsForSync(db, user.id)) {
      if (row.sync_status === 'synced' || row.sync_status === 'conflict') continue;
      if (await queries.getSyncQueueItem(db, user.id, 'internship', row.id)) continue;
      await queries.markEntitySyncStatus(db, 'internship', row.id, 'pending', null);
      await queries.enqueueSyncMutation(db, {
        userId: user.id,
        entityType: 'internship',
        entityLocalId: row.id,
        entityRemoteId: row.remote_id,
        operation: row.deleted_at ? 'delete' : 'upsert',
        expectedVersion: row.cloud_version,
      });
    }

    for (const row of await queries.listTimeRecordsForSync(db, user.id)) {
      if (row.sync_status === 'synced' || row.sync_status === 'conflict') continue;
      if (await queries.getSyncQueueItem(db, user.id, 'time_record', row.id)) continue;
      await queries.markEntitySyncStatus(db, 'time_record', row.id, 'pending', null);
      await queries.enqueueSyncMutation(db, {
        userId: user.id,
        entityType: 'time_record',
        entityLocalId: row.id,
        entityRemoteId: row.remote_id,
        operation: row.deleted_at ? 'delete' : 'upsert',
        expectedVersion: row.cloud_version,
      });
    }
  });
  return (await queries.getUserById(await getDatabase(), user.id)) ?? user;
};

const cursorFilter = (updatedAt: string, id: string) =>
  `updated_at.gt.${updatedAt},and(updated_at.eq.${updatedAt},id.gt.${id})`;

const fetchChangedRows = async (
  entityType: Exclude<SyncEntity, 'avatar'>,
  authUserId: string,
  upperBound: string,
  cursorUpdatedAt: string | null,
  cursorId: string | null,
): Promise<CloudRow[]> => {
  const table =
    entityType === 'profile'
      ? 'profiles'
      : entityType === 'internship'
        ? 'internships'
        : 'time_records';
  let request = supabase
    .from(table)
    .select('*')
    .lte('updated_at', upperBound)
    .order('updated_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(PAGE_SIZE);
  request = entityType === 'profile'
    ? request.eq('id', authUserId)
    : request.eq('user_id', authUserId);
  if (cursorUpdatedAt && cursorId) {
    request = request.or(cursorFilter(cursorUpdatedAt, cursorId));
  } else if (cursorUpdatedAt) {
    request = request.gt('updated_at', cursorUpdatedAt);
  }
  const { data, error } = await request;
  if (error) throw error;
  return (data ?? []) as CloudRow[];
};

const applyProfilePull = async (user: User, row: CloudProfile) => {
  const db = await getDatabase();
  const profileQueue = await queries.getSyncQueueItem(db, user.id, 'profile', user.id);
  const avatarQueue = await queries.getSyncQueueItem(db, user.id, 'avatar', user.id);
  if (profileQueue || avatarQueue || user.sync_status === 'conflict') return;

  let bytes: ArrayBuffer | null = null;
  if (row.avatar_path) {
    const downloaded = await supabase.storage.from(AVATAR_BUCKET).download(row.avatar_path);
    if (downloaded.error) throw downloaded.error;
    bytes = await readBlobBytes(downloaded.data);
  }

  await withDatabaseTransaction(async (txn) => {
    const latest = await queries.getUserById(txn, user.id);
    if (!latest || latest.sync_status === 'conflict') return;
    if (await queries.getSyncQueueItem(txn, user.id, 'profile', user.id)) return;
    if (await queries.getSyncQueueItem(txn, user.id, 'avatar', user.id)) return;
    const avatarPath = cacheCloudAvatar(user.id, row.avatar_path ? bytes : null);
    await queries.applyCloudProfile(txn, user.id, row, avatarPath);
  });
};

const applyRows = async (
  user: User,
  entityType: Exclude<SyncEntity, 'avatar'>,
  rows: CloudRow[],
) => {
  if (entityType === 'profile') {
    for (const row of rows as CloudProfile[]) await applyProfilePull(user, row);
    return;
  }

  await withDatabaseTransaction(async (db) => {
    if (entityType === 'internship') {
      const ordered = [...(rows as CloudInternship[])].sort(
        (a, b) => Number(a.is_active) - Number(b.is_active),
      );
      for (const row of ordered) {
        const local = await queries.getInternshipByRemoteId(db, row.id);
        if (local?.sync_status === 'conflict') continue;
        if (local && await queries.getSyncQueueItem(db, user.id, 'internship', local.id)) continue;
        await queries.applyCloudInternship(db, user.id, row);
      }
      return;
    }

    for (const row of rows as CloudTimeRecord[]) {
      const local = await queries.getTimeRecordByRemoteId(db, row.id);
      if (local?.sync_status === 'conflict') continue;
      if (local && await queries.getSyncQueueItem(db, user.id, 'time_record', local.id)) continue;
      await queries.applyCloudTimeRecord(db, row);
    }
  });
};

const pullEntity = async (
  user: User,
  entityType: Exclude<SyncEntity, 'avatar'>,
  upperBound: string,
  expectedGeneration: number,
) => {
  const db = await getDatabase();
  let state = await queries.getSyncState(db, user.id, entityType);
  await queries.markSyncStarted(db, user.id, entityType, new Date().toISOString());

  try {
    while (isCurrent(user.id, expectedGeneration)) {
      const rows = await fetchChangedRows(
        entityType,
        user.auth_user_id!,
        upperBound,
        state?.pull_cursor_updated_at ?? null,
        state?.pull_cursor_id ?? null,
      );
      if (!rows.length) {
        await queries.completeSyncPull(
          db,
          user.id,
          entityType,
          null,
          null,
          new Date().toISOString(),
        );
        return;
      }

      await applyRows(user, entityType, rows);
      const last = rows[rows.length - 1];
      await queries.completeSyncPull(
        db,
        user.id,
        entityType,
        String(last.updated_at),
        String(last.id),
        new Date().toISOString(),
      );
      state = await queries.getSyncState(db, user.id, entityType);
      if (rows.length < PAGE_SIZE) return;
    }
  } catch (error) {
    await queries.failSyncPull(db, user.id, entityType, messageOf(error));
    throw error;
  }
};

interface PullOutcome {
  error: unknown | null;
  /** True when the time-record entity finished, so the days on screen are current. */
  recordsRestored: boolean;
}

/**
 * Read every entity, and keep going when one of them fails.
 *
 * The entities are ordered because a time record cannot be filed without the
 * placement it belongs to. Profile is independent: an unreadable avatar must not
 * hold attendance hostage. When the internship pull fails, the record pull is
 * deliberately skipped rather than allowed to advance its cursor past rows it
 * would silently drop for a missing parent.
 */
const pull = async (
  user: User,
  expectedGeneration: number,
): Promise<PullOutcome> => {
  const serverTime = await supabase.rpc('sync_server_time');
  if (serverTime.error || !serverTime.data) {
    throw serverTime.error ?? new Error('Could not read the cloud synchronization clock.');
  }
  const upperBound = String(serverTime.data);

  let error: unknown = null;
  let internshipFailed = false;
  let recordsRestored = false;

  for (const entityType of ENTITY_ORDER) {
    if (!isCurrent(user.id, expectedGeneration)) break;

    if (entityType === 'time_record' && internshipFailed) {
      error ??= new Error('Your placement could not be restored, so saved days will retry.');
      break;
    }

    try {
      await pullEntity(user, entityType, upperBound, expectedGeneration);
      if (entityType === 'time_record') recordsRestored = true;
    } catch (entityError) {
      error ??= entityError;
      if (entityType === 'internship') internshipFailed = true;
    }
  }

  return { error, recordsRestored };
};

const refreshCounts = async (userId: number) => {
  const db = await getDatabase();
  return {
    pending: await queries.countPendingSyncMutations(db, userId),
    pendingRecords: await queries.countUnsyncedTimeRecords(db, userId),
    conflicts: (await queries.listOpenSyncConflicts(db, userId)).length,
  };
};

const performSync = async (
  userId: number,
  expectedGeneration: number,
  options: SyncOptions = {},
) => {
  if (!isCurrent(userId, expectedGeneration)) return;
  const db = await getDatabase();
  const local = await queries.getUserById(db, userId);
  if (!local?.auth_user_id) return;

  const counts = await refreshCounts(userId);
  const network = await Network.getNetworkStateAsync();
  if (!isCurrent(userId, expectedGeneration)) return;
  if (network.isConnected === false || network.isInternetReachable === false) {
    publish({ status: 'offline', ...counts, error: null, sessionExpired: false });
    return;
  }

  // Reading the saved session is local; `getUser()` is a network round-trip.
  // Only validate with the server when the session is missing or about to
  // expire, so a flaky mobile connection cannot block every upload.
  const saved = await supabase.auth.getSession();
  if (!isCurrent(userId, expectedGeneration)) return;
  let authUserId = saved.data.session?.user?.id ?? null;
  let authError: unknown = saved.error;
  const expiresAt = saved.data.session?.expires_at ?? 0;
  if (!authError && (!authUserId || expiresAt * 1000 - Date.now() < 60_000)) {
    const auth = await supabase.auth.getUser();
    if (!isCurrent(userId, expectedGeneration)) return;
    authUserId = auth.data.user?.id ?? null;
    authError = auth.error;
  }

  if (authError || authUserId !== local.auth_user_id) {
    const status =
      typeof authError === 'object' && authError !== null && 'status' in authError
        ? Number((authError as { status?: number }).status)
        : 0;
    const sessionExpired = !authError || status === 400 || status === 401 || status === 403;
    publish({
      status: 'error',
      ...counts,
      sessionExpired,
      error: sessionExpired
        ? 'Your session has expired. Sign in again to resume synchronization.'
        : messageOf(authError),
    });
    return;
  }

  publish({ status: 'syncing', ...counts, error: null, sessionExpired: false });
  let uploaded = 0;
  try {
    const user = await ensureInitialOutbox(local);
    const pushed = await push(user, expectedGeneration, options.force);
    uploaded = pushed.uploaded;
    const pushError = pushed.error;
    if (!isCurrent(userId, expectedGeneration)) return;

    const pulled = await pull(user, expectedGeneration);
    if (!isCurrent(userId, expectedGeneration)) return;

    let dedupeError: unknown = null;
    let cleanupError: unknown = null;
    if (pulled.recordsRestored) {
      try {
        const collapsed = await collapseExactDuplicateDays(userId);
        if (collapsed > 0 && isCurrent(userId, expectedGeneration)) {
          // These tombstones were queued after the push pass that just ran.
          const cleanup = await push(user, expectedGeneration, options.force);
          cleanupError = cleanup.error;
          uploaded += cleanup.uploaded;
        }
      } catch (error) {
        dedupeError = error;
      }
    }
    if (!isCurrent(userId, expectedGeneration)) return;

    const counts = await refreshCounts(userId);
    const pendingError = counts.pending > 0
      ? (await queries.getPendingSyncError(db, userId)) ?? 'Some changes are waiting to upload.'
      : null;
    const error = pushError ?? pulled.error ?? dedupeError ?? cleanupError ?? pendingError;
    publish({
      status: error ? 'error' : 'synced',
      ...counts,
      error: typeof error === 'string' ? error : error ? messageOf(error) : null,
      // Open screens reload on this value. It advances when a day is restored
      // *or* when this pass uploaded one, because a successful push followed by
      // a failed pull still cleared the local "Not backed up" label.
      lastSyncedAt: pulled.recordsRestored || uploaded > 0
        ? new Date().toISOString()
        : snapshot.lastSyncedAt,
      sessionExpired: false,
    });
  } catch (error) {
    if (!isCurrent(userId, expectedGeneration)) return;
    publish({
      status: 'error',
      ...(await refreshCounts(userId)),
      error: messageOf(error),
      lastSyncedAt: uploaded > 0 ? new Date().toISOString() : snapshot.lastSyncedAt,
      sessionExpired: false,
    });
  }
};

export const syncNow = (userId: number, options: SyncOptions = {}): Promise<void> => {
  if (activeUserId !== userId) return Promise.resolve();
  rerunRequested = true;
  if (options.force) rerunForceRequested = true;
  if (!running) {
    const expectedGeneration = generation;
    running = (async () => {
      while (rerunRequested && isCurrent(userId, expectedGeneration)) {
        rerunRequested = false;
        const force = rerunForceRequested;
        rerunForceRequested = false;
        try {
          await performSync(userId, expectedGeneration, { force });
        } catch (error) {
          if (isCurrent(userId, expectedGeneration)) {
            const counts = await refreshCounts(userId).catch(() => ({
              pending: snapshot.pending,
              pendingRecords: snapshot.pendingRecords,
              conflicts: snapshot.conflicts,
            }));
            publish({
              status: 'error',
              ...counts,
              error: messageOf(error),
              sessionExpired: false,
            });
          }
        }
      }
    })().finally(() => {
      running = null;
    });
  }
  return running;
};

/**
 * Runs one pass for a headless background task.
 *
 * The React app normally owns `activeUserId`. In a background launch no
 * provider has mounted, so this claims the slot, runs, and releases it. When
 * the foreground already owns the same profile, it simply joins that pass.
 * A different profile is ignored rather than hijacking the screen's sync.
 */
export const syncInBackground = async (userId: number): Promise<void> => {
  if (activeUserId !== null && activeUserId !== userId) return;
  const ownsActiveUser = activeUserId === null;
  if (ownsActiveUser) setActiveSyncUser(userId);
  try {
    // A background wake is a rare, OS-granted retry window. Bypass outbox
    // backoff here; the foreground retry loop still respects it.
    await syncNow(userId, { force: true });
  } finally {
    if (ownsActiveUser) setActiveSyncUser(null);
  }
};

export type RecordBackupState = 'synced' | 'conflict' | 'pending';

export interface RecordBackupResult {
  state: RecordBackupState;
  /** The last upload error, when one is known. Null while simply still pending. */
  error: string | null;
}

/**
 * Waits for one specific record's upload to reach a terminal state.
 *
 * The caller has already saved locally; this exists so the success sheet can say
 * "backed up" only when the cloud actually acknowledged the row. `syncNow` is
 * started here as well as by the mutation, because joining the pass is harmless
 * and it makes the wait deterministic for an edited record whose original
 * mutation may already have completed.
 *
 * The timeout is deliberate: an offline or slow device must not hold the form
 * hostage. Returning `pending` is a truthful result, not an error, and the
 * background retry plus Settings' Sync now can finish the job later.
 */
export const waitForTimeRecordBackup = async (
  userId: number,
  recordId: number,
  timeoutMs = 6_000,
): Promise<RecordBackupResult> => {
  if (activeUserId !== userId) {
    return { state: 'pending', error: 'Sign in again to back up this change.' };
  }

  const network = await Network.getNetworkStateAsync().catch(() => null);
  if (network && (network.isConnected === false || network.isInternetReachable === false)) {
    return { state: 'pending', error: null };
  }

  void syncNow(userId);
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const db = await getDatabase();
    const record = await queries.getTimeRecordByIdForSync(db, recordId);
    if (!record) return { state: 'pending', error: null };
    if (record.sync_status === 'synced') return { state: 'synced', error: null };
    if (record.sync_status === 'conflict') return { state: 'conflict', error: null };

    const queued = await queries.getSyncQueueItem(db, userId, 'time_record', recordId);
    if (queued?.last_error) {
      return { state: 'pending', error: queued.last_error };
    }

    if (Date.now() >= deadline) {
      return { state: 'pending', error: snapshot.error };
    }

    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};

export const listConflicts = async (userId: number): Promise<SyncConflict[]> =>
  queries.listOpenSyncConflicts(await getDatabase(), userId);

const applyConflictRemote = async (
  user: User,
  conflict: SyncConflict,
  remote: CloudRow,
) => {
  if (conflict.entity_type === 'profile') {
    const row = remote as CloudProfile;
    let bytes: ArrayBuffer | null = null;
    if (row.avatar_path) {
      const downloaded = await supabase.storage.from(AVATAR_BUCKET).download(row.avatar_path);
      if (downloaded.error) throw downloaded.error;
      bytes = await readBlobBytes(downloaded.data);
    }
    await withDatabaseTransaction(async (db) => {
      const avatarPath = cacheCloudAvatar(user.id, row.avatar_path ? bytes : null);
      await queries.applyCloudProfile(db, user.id, row, avatarPath);
      await queries.resolveSyncConflict(
        db,
        conflict.id,
        user.id,
        'keep_remote',
        new Date().toISOString(),
      );
    });
    return;
  }

  await withDatabaseTransaction(async (db) => {
    if (conflict.entity_type === 'internship') {
      await queries.applyCloudInternship(db, user.id, remote as CloudInternship);
    } else {
      await queries.applyCloudTimeRecord(db, remote as CloudTimeRecord);
    }
    await queries.resolveSyncConflict(
      db,
      conflict.id,
      user.id,
      'keep_remote',
      new Date().toISOString(),
    );
  });
};

const keepConflictLocal = async (user: User, conflict: SyncConflict, remote: CloudRow) => {
  await withDatabaseTransaction(async (db) => {
    const local =
      conflict.entity_type === 'profile'
        ? await queries.getUserById(db, conflict.entity_local_id)
        : conflict.entity_type === 'internship'
          ? await queries.getInternshipByIdForSync(db, conflict.entity_local_id)
          : await queries.getTimeRecordByIdForSync(db, conflict.entity_local_id);
    if (!local) throw new Error('The local version is no longer available.');

    await queries.updateEntityCloudMetadata(
      db,
      conflict.entity_type as Exclude<SyncEntity, 'avatar'>,
      conflict.entity_local_id,
      Number(remote.version),
      String(remote.updated_at),
      'pending',
    );
    await queries.enqueueSyncMutation(db, {
      userId: user.id,
      entityType: conflict.entity_type,
      entityLocalId: conflict.entity_local_id,
      entityRemoteId: conflict.entity_remote_id,
      operation: 'deleted_at' in local && local.deleted_at ? 'delete' : 'upsert',
      expectedVersion: Number(remote.version),
    });
    await queries.resolveSyncConflict(
      db,
      conflict.id,
      user.id,
      'keep_local',
      new Date().toISOString(),
    );
  });
};

export const resolveConflict = async (
  userId: number,
  conflictId: number,
  resolution: SyncConflictResolution,
): Promise<void> => {
  const db = await getDatabase();
  const user = await queries.getUserById(db, userId);
  if (!user?.auth_user_id) throw new Error('This profile is not connected to Supabase Auth.');
  const conflict = await queries.getOpenSyncConflict(db, conflictId, userId);
  if (!conflict) return;
  if (conflict.entity_type === 'avatar') {
    throw new Error('Avatar conflicts cannot be resolved as database rows.');
  }
  const remote = JSON.parse(conflict.remote_payload) as CloudRow;

  if (resolution === 'keep_remote') {
    await applyConflictRemote(user, conflict, remote);
  } else {
    await keepConflictLocal(user, conflict, remote);
  }
  await syncNow(userId);
};

export const markOffline = async (userId: number) => {
  if (activeUserId !== userId) return;
  publish({
    status: 'offline',
    ...(await refreshCounts(userId)),
    error: null,
    sessionExpired: false,
  });
};

setSyncHandler(syncNow);
