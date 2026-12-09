import * as Network from 'expo-network';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { supabase } from '@/lib/supabase';
import { createTestDatabase } from '@/test/sqliteTestDatabase';
import { getSyncSnapshot, setActiveSyncUser, syncInBackground, syncNow, waitForTimeRecordBackup } from './syncService';

jest.mock('expo-network', () => ({ getNetworkStateAsync: jest.fn() }));
jest.mock('@/database/database', () => ({
  getDatabase: jest.fn(),
  withDatabaseTransaction: jest.fn(),
}));
jest.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getUser: jest.fn(), getSession: jest.fn() },
    rpc: jest.fn(),
    from: jest.fn(),
    storage: { from: jest.fn() },
  },
}));
jest.mock('@/services/avatarService', () => ({
  cacheCloudAvatar: jest.fn(),
  readAvatarBytes: jest.fn(),
}));

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const INTERNSHIP_REMOTE_ID = '22222222-2222-4222-8222-222222222222';
const OLD_INTERNSHIP_REMOTE_ID = '66666666-6666-4666-8666-666666666666';
const RECORD_REMOTE_ID = '33333333-3333-4333-8333-333333333333';
const SERVER_TIME = '2026-11-30T12:00:00.000Z';

let testDb: ReturnType<typeof createTestDatabase>;
let insertedPayloads: unknown[];
let updatedPayloads: unknown[];
let updateResult: { version: number; updated_at: string } | null;
let remoteRecord: Record<string, unknown> | null;
let remoteInternship: Record<string, unknown> | null;
let pullRows: Record<string, unknown[]>;
let insertError: { code: string; message: string } | null;
let insertErrorByTable: Record<string, { code: string; message: string } | null>;
let duplicateInsertOnce: Record<string, { code: string; message: string } | null>;
let activeCloudInternship: Record<string, unknown> | null;
let conflictingCloudRecord: Record<string, unknown> | null;

const builderFor = (table: string) => {
  let mode: 'read' | 'insert' | 'update' = 'read';
  const filters: [string, unknown][] = [];
  const builder: Record<string, jest.Mock | ((...args: unknown[]) => PromiseLike<unknown>)> = {};
  const chain = () => builder;
  for (const method of ['select', 'lte', 'gt', 'or', 'order', 'limit', 'is']) {
    builder[method] = jest.fn(chain);
  }
  builder.eq = jest.fn((column: string, value: unknown) => {
    filters.push([column, value]);
    return builder;
  });
  builder.insert = jest.fn((payload: unknown) => {
    mode = 'insert';
    insertedPayloads.push(payload);
    return builder;
  });
  builder.update = jest.fn((payload: unknown) => {
    mode = 'update';
    updatedPayloads.push(payload);
    return builder;
  });
  builder.single = jest.fn(async () => {
    const once = duplicateInsertOnce[table];
    if (mode === 'insert' && once) {
      duplicateInsertOnce[table] = null;
      return { data: null, error: once };
    }
    const error = insertErrorByTable[table] ?? insertError;
    return {
      data: error ? null : { version: 1, updated_at: SERVER_TIME },
      error,
    };
  });
  builder.maybeSingle = jest.fn(async () => {
    if (mode === 'update') return { data: updateResult, error: null };
    const idFilter = filters.find(([column]) => column === 'id')?.[1];
    if (table === 'time_records') {
      if (idFilter) {
        return {
          data: remoteRecord && remoteRecord.id === idFilter ? remoteRecord : null,
          error: null,
        };
      }
      const dateFilter = filters.find(([column]) => column === 'date')?.[1];
      if (dateFilter) return { data: conflictingCloudRecord, error: null };
      return { data: remoteRecord, error: null };
    }
    if (table === 'internships') {
      const activeQuery = filters.some(([column, value]) => column === 'is_active' && value === true);
      if (activeQuery) return { data: activeCloudInternship, error: null };
      if (idFilter) {
        return {
          data: remoteInternship && remoteInternship.id === idFilter ? remoteInternship : null,
          error: null,
        };
      }
      return { data: remoteInternship, error: null };
    }
    return { data: null, error: null };
  });
  builder.then = (onFulfilled: unknown, onRejected: unknown) =>
    Promise.resolve({
      data: mode === 'read' ? (pullRows[table] ?? []) : [],
      error: null,
    }).then(
      onFulfilled as (value: unknown) => unknown,
      onRejected as (reason: unknown) => unknown,
    );
  return builder;
};

const seedAccount = (recordVersion: number) => {
  testDb.native.prepare(
    `INSERT INTO users (
       full_name, email, password_hash, auth_user_id, cloud_version,
       server_updated_at, local_updated_at, sync_status
     ) VALUES ('Sync Student', 'sync@example.com', '', ?, 1, ?, ?, 'synced')`,
  ).run(AUTH_ID, SERVER_TIME, SERVER_TIME);
  testDb.native.prepare(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, is_active,
       remote_id, cloud_version, server_updated_at, local_updated_at, sync_status
     ) VALUES (1, 'Acme', 'Intern', 400, '2026-11-01', 1, ?, 1, ?, ?, 'synced')`,
  ).run(INTERNSHIP_REMOTE_ID, SERVER_TIME, SERVER_TIME);
  testDb.native.prepare(
    `INSERT INTO time_records (
       internship_id, date, time_in, time_out, am_time_in, am_time_out,
       break_minutes, total_minutes, total_hours, notes, remote_id,
       cloud_version, server_updated_at, local_updated_at, sync_status
     ) VALUES (1, '2026-11-30', '08:00', '12:00', '08:00', '12:00',
               0, 240, 4, 'Local work', ?, ?, ?, ?, 'pending')`,
  ).run(RECORD_REMOTE_ID, recordVersion, SERVER_TIME, SERVER_TIME);
};

/** One row as it would come back from `public.time_records`. */
const cloudRecord = (overrides: Record<string, unknown> = {}) => ({
  id: RECORD_REMOTE_ID,
  user_id: AUTH_ID,
  internship_id: INTERNSHIP_REMOTE_ID,
  date: '2026-12-06',
  time_in: '08:00',
  time_out: '12:00',
  am_time_in: '08:00',
  am_time_out: '12:00',
  pm_time_in: null,
  pm_time_out: null,
  break_minutes: 0,
  total_minutes: 240,
  notes: null,
  version: 1,
  created_at: '2026-12-06T00:00:00.000Z',
  updated_at: '2026-12-06T00:00:00.000Z',
  deleted_at: null,
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  setActiveSyncUser(null);
  testDb = createTestDatabase();
  insertedPayloads = [];
  updatedPayloads = [];
  updateResult = { version: 3, updated_at: SERVER_TIME };
  remoteRecord = null;
  remoteInternship = null;
  pullRows = {};
  insertError = null;
  insertErrorByTable = {};
  duplicateInsertOnce = {};
  activeCloudInternship = null;
  conflictingCloudRecord = null;
  jest.mocked(getDatabase).mockResolvedValue(testDb.db);
  jest.mocked(withDatabaseTransaction).mockImplementation((task) => testDb.transaction(task));
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
    isConnected: true,
    isInternetReachable: true,
  } as never);
  jest.mocked(supabase.auth.getUser).mockResolvedValue({
    data: { user: { id: AUTH_ID } },
    error: null,
  } as never);
  jest.mocked(supabase.auth.getSession).mockResolvedValue({
    data: {
      session: {
        user: { id: AUTH_ID },
        expires_at: Math.floor(Date.now() / 1000) + 3_600,
      },
    },
    error: null,
  } as never);
  jest.mocked(supabase.rpc).mockResolvedValue({ data: SERVER_TIME, error: null } as never);
  jest.mocked(supabase.from).mockImplementation((table) => builderFor(String(table)) as never);
});

afterEach(() => {
  setActiveSyncUser(null);
  testDb.close();
});

describe('versioned cloud synchronization', () => {
  it('leaves a child day ready when its placement upload fails in the same pass', async () => {
    seedAccount(0);
    testDb.native.prepare(
      `UPDATE internships
          SET cloud_version = 0, server_updated_at = NULL, sync_status = 'pending'
        WHERE id = 1`,
    ).run();
    insertErrorByTable.internships = { code: '08006', message: 'Connection reset' };
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: INTERNSHIP_REMOTE_ID,
      expectedVersion: 0,
    });
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    expect(insertedPayloads).toEqual([
      expect.objectContaining({ company_name: 'Acme' }),
    ]);
    const internshipQueue = await queries.getSyncQueueItem(testDb.db, 1, 'internship', 1);
    const recordQueue = await queries.getSyncQueueItem(testDb.db, 1, 'time_record', 1);
    expect(internshipQueue).toMatchObject({ attempt_count: 1 });
    expect(recordQueue).toMatchObject({ attempt_count: 0, next_attempt_at: null });
  });

  it('archives the older active cloud placement before retrying a reinstalled setup', async () => {
    seedAccount(0);
    testDb.native.prepare(
      `UPDATE internships
          SET cloud_version = 0, server_updated_at = NULL, sync_status = 'pending'
        WHERE id = 1`,
    ).run();
    duplicateInsertOnce.internships = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "internships_one_active_per_user_idx"',
    };
    activeCloudInternship = {
      id: OLD_INTERNSHIP_REMOTE_ID,
      user_id: AUTH_ID,
      company_name: 'Old placement',
      position: 'Intern',
      required_hours: 400,
      start_date: '2026-06-01',
      end_date: null,
      is_active: true,
      deleted_at: null,
      version: 7,
      created_at: SERVER_TIME,
      updated_at: SERVER_TIME,
    };
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: INTERNSHIP_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    expect(updatedPayloads).toContainEqual({ is_active: false });
    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getInternshipByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      cloud_version: 1,
      sync_status: 'synced',
    });
    expect(getSyncSnapshot()).toMatchObject({ status: 'synced' });
  });

  it('keeps a day that collides with an existing cloud day for review instead of retrying forever', async () => {
    seedAccount(0);
    duplicateInsertOnce.time_records = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "time_records_no_duplicate_idx"',
    };
    conflictingCloudRecord = cloudRecord({
      id: '77777777-7777-4777-8777-777777777777',
      updated_at: SERVER_TIME,
    });
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'conflict',
    });
    const conflicts = await queries.listOpenSyncConflicts(testDb.db, 1);
    expect(conflicts).toEqual([
      expect.objectContaining({
        entity_type: 'time_record',
        remote_payload: expect.stringContaining('77777777-7777-4777-8777-777777777777'),
      }),
    ]);
    expect(getSyncSnapshot()).toMatchObject({ conflicts: 1 });
  });

  it('keeps a cloud-edited placement for review instead of archiving it', async () => {
    seedAccount(0);
    testDb.native.prepare(
      `UPDATE internships
          SET cloud_version = 0, server_updated_at = NULL, sync_status = 'pending'
        WHERE id = 1`,
    ).run();
    duplicateInsertOnce.internships = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "internships_one_active_per_user_idx"',
    };
    remoteInternship = {
      id: INTERNSHIP_REMOTE_ID,
      user_id: AUTH_ID,
      company_name: 'Renamed in the cloud',
      position: 'Intern',
      required_hours: 400,
      start_date: '2026-11-01',
      end_date: null,
      is_active: true,
      deleted_at: null,
      version: 4,
      created_at: SERVER_TIME,
      updated_at: SERVER_TIME,
    };
    activeCloudInternship = remoteInternship;
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: INTERNSHIP_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    expect(updatedPayloads).not.toContainEqual({ is_active: false });
    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getInternshipByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'conflict',
    });
    expect(getSyncSnapshot()).toMatchObject({ conflicts: 1 });
  });

  it('uses the saved session without an auth network round-trip', async () => {
    seedAccount(0);
    jest.mocked(supabase.auth.getUser).mockRejectedValue(new Error('auth network unavailable'));
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    expect(supabase.auth.getUser).not.toHaveBeenCalled();
    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'synced',
    });
  });

  it('refreshes the auth user when the saved session is nearly expired', async () => {
    seedAccount(0);
    jest.mocked(supabase.auth.getSession).mockResolvedValue({
      data: {
        session: {
          user: { id: AUTH_ID },
          expires_at: Math.floor(Date.now() / 1000) + 10,
        },
      },
      error: null,
    } as never);
    setActiveSyncUser(1);

    await syncNow(1);

    expect(supabase.auth.getUser).toHaveBeenCalled();
  });

  it('keeps waiting on a backed-off placement instead of uploading its day alone', async () => {
    seedAccount(0);
    testDb.native.prepare(
      `UPDATE internships
          SET cloud_version = 0, server_updated_at = NULL, sync_status = 'pending'
        WHERE id = 1`,
    ).run();
    insertErrorByTable.internships = { code: '08006', message: 'Connection reset' };
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: INTERNSHIP_REMOTE_ID,
      expectedVersion: 0,
    });
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);
    await syncNow(1);

    expect(insertedPayloads).toEqual([
      expect.objectContaining({ company_name: 'Acme' }),
    ]);
    const recordQueue = await queries.getSyncQueueItem(testDb.db, 1, 'time_record', 1);
    expect(recordQueue).toMatchObject({ attempt_count: 0, next_attempt_at: null });
  });

  it('retries a backed-off day immediately when sync is explicitly forced', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    const queued = await queries.getSyncQueueItem(testDb.db, 1, 'time_record', 1);
    await queries.failSyncMutation(
      testDb.db, queued!.id, 1, 'Temporary outage',
      new Date(Date.now() + 3_600_000).toISOString(),
    );
    setActiveSyncUser(1);

    await syncNow(1, { force: true });

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'synced',
      cloud_version: 1,
    });
    expect(getSyncSnapshot()).toMatchObject({ status: 'synced', pendingRecords: 0 });
  });

  it('does not downgrade a forced retry when automatic sync joins an in-flight pass', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    const queued = await queries.getSyncQueueItem(testDb.db, 1, 'time_record', 1);
    await queries.failSyncMutation(
      testDb.db, queued!.id, 1, 'Temporary outage',
      new Date(Date.now() + 3_600_000).toISOString(),
    );
    let releasePull!: () => void;
    let pullStarted!: () => void;
    const started = new Promise<void>((resolve) => { pullStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { releasePull = resolve; });
    jest.mocked(supabase.rpc).mockImplementationOnce((async () => {
      pullStarted();
      await blocked;
      return { data: SERVER_TIME, error: null };
    }) as never);
    setActiveSyncUser(1);
    const running = syncNow(1);
    await started;

    const forced = syncNow(1, { force: true });
    const automatic = syncNow(1);
    releasePull();
    await Promise.all([running, forced, automatic]);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'synced',
    });
  });

  it('keeps the upload error visible while a saved day is waiting for its retry', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    const queued = await queries.getSyncQueueItem(testDb.db, 1, 'time_record', 1);
    await queries.failSyncMutation(
      testDb.db,
      queued!.id,
      1,
      'Upload connection was interrupted.',
      new Date(Date.now() + 3_600_000).toISOString(),
    );
    setActiveSyncUser(1);

    await syncNow(1);

    expect(insertedPayloads).toEqual([]);
    expect(getSyncSnapshot()).toMatchObject({
      status: 'error',
      pending: 1,
      pendingRecords: 1,
      error: 'Upload connection was interrupted.',
    });
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'pending',
      cloud_version: 0,
    });
  });

  it('pushes a new record, clears its outbox item, and advances pull cursors', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    expect(insertedPayloads).toEqual([
      expect.objectContaining({
        id: RECORD_REMOTE_ID,
        user_id: AUTH_ID,
        internship_id: INTERNSHIP_REMOTE_ID,
        total_minutes: 240,
      }),
    ]);
    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      cloud_version: 1,
      sync_status: 'synced',
    });
    await expect(queries.getSyncState(testDb.db, 1, 'time_record')).resolves.toMatchObject({
      last_completed_at: expect.any(String),
      last_error: null,
    });
    expect(getSyncSnapshot()).toMatchObject({
      status: 'synced',
      pending: 0,
      conflicts: 0,
    });
  });

  it('preserves both versions when compare-and-swap detects a cloud edit', async () => {
    seedAccount(2);
    remoteRecord = {
      id: RECORD_REMOTE_ID,
      user_id: AUTH_ID,
      internship_id: INTERNSHIP_REMOTE_ID,
      date: '2026-11-30',
      time_in: '08:00',
      time_out: '13:00',
      am_time_in: '08:00',
      am_time_out: '13:00',
      pm_time_in: null,
      pm_time_out: null,
      break_minutes: 0,
      total_minutes: 300,
      notes: 'Cloud work',
      version: 3,
      created_at: SERVER_TIME,
      updated_at: SERVER_TIME,
      deleted_at: null,
    };
    updateResult = null;
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 2,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      notes: 'Local work',
      sync_status: 'conflict',
    });
    const conflicts = await queries.listOpenSyncConflicts(testDb.db, 1);
    expect(conflicts).toEqual([
      expect.objectContaining({
        entity_type: 'time_record',
        remote_version: 3,
        local_payload: expect.stringContaining('Local work'),
        remote_payload: expect.stringContaining('Cloud work'),
      }),
    ]);
    expect(getSyncSnapshot()).toMatchObject({
      status: 'synced',
      pending: 0,
      conflicts: 1,
    });
  });

  it('confirms a record that is already in the account', async () => {
    seedAccount(1);
    testDb.native
      .prepare("UPDATE time_records SET sync_status = 'synced' WHERE id = 1")
      .run();
    setActiveSyncUser(1);

    await expect(waitForTimeRecordBackup(1, 1, 100)).resolves.toEqual({
      state: 'synced',
      error: null,
    });
  });

  it('reports a conflict instead of claiming a backup', async () => {
    seedAccount(2);
    testDb.native
      .prepare("UPDATE time_records SET sync_status = 'conflict' WHERE id = 1")
      .run();
    setActiveSyncUser(1);

    await expect(waitForTimeRecordBackup(1, 1, 100)).resolves.toEqual({
      state: 'conflict',
      error: null,
    });
  });

  it('returns pending without waiting when the device is offline', async () => {
    seedAccount(0);
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({
      isConnected: false,
      isInternetReachable: false,
    } as never);
    setActiveSyncUser(1);

    await expect(waitForTimeRecordBackup(1, 1, 5_000)).resolves.toEqual({
      state: 'pending',
      error: null,
    });
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('restores two cloud copies of a relogged day and collapses the exact duplicate', async () => {
    seedAccount(1);
    testDb.native.prepare('DELETE FROM time_records').run();

    const older = cloudRecord({
      id: '44444444-4444-4444-8444-444444444444',
      created_at: '2026-12-06T01:00:00.000Z',
      updated_at: '2026-12-06T01:00:00.000Z',
    });
    const newer = cloudRecord({
      id: '55555555-5555-4555-8555-555555555555',
      created_at: '2026-12-06T02:00:00.000Z',
      updated_at: '2026-12-06T02:00:00.000Z',
    });
    pullRows.time_records = [older, newer];
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toEqual([
      expect.objectContaining({ remote_id: older.id, date: '2026-12-06' }),
    ]);

    const all = await queries.listTimeRecordsByInternshipForSync(testDb.db, 1);
    expect(all).toHaveLength(2);
    expect(all.find((row) => row.remote_id === newer.id)).toMatchObject({
      deleted_at: expect.any(String),
    });
    expect(updatedPayloads).toContainEqual(
      expect.objectContaining({ deleted_at: expect.any(String) }),
    );
    expect(getSyncSnapshot()).toMatchObject({
      status: 'synced',
      pending: 0,
      pendingRecords: 0,
    });
  });

  it('keeps pulling days when the profile avatar cannot be downloaded', async () => {
    seedAccount(1);
    testDb.native.prepare('DELETE FROM time_records').run();

    pullRows.profiles = [{ id: AUTH_ID, avatar_path: 'missing.jpg' }];
    pullRows.time_records = [cloudRecord()];
    jest.mocked(supabase.storage.from).mockReturnValue({
      download: jest.fn().mockResolvedValue({
        data: null,
        error: new Error('storage unavailable'),
      }),
    } as never);
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(1);
    expect(getSyncSnapshot()).toMatchObject({ status: 'error' });
    expect(getSyncSnapshot().lastSyncedAt).not.toBeNull();
    expect(getSyncSnapshot().error).toContain('storage unavailable');
  });

  it('adopts a record whose first upload landed but whose response was lost', async () => {
    seedAccount(0);
    insertError = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "time_records_pkey"',
    };
    remoteRecord = cloudRecord({
      date: '2026-11-30',
      notes: 'Local work',
      version: 2,
      updated_at: SERVER_TIME,
    });
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      cloud_version: 2,
      sync_status: 'synced',
    });
    expect(updatedPayloads).toEqual([]);
  });

  it('adopts a placement whose first upload landed but whose response was lost', async () => {
    seedAccount(0);
    testDb.native
      .prepare("UPDATE time_records SET sync_status = 'synced' WHERE id = 1")
      .run();
    testDb.native
      .prepare(
        `UPDATE internships
            SET cloud_version = 0, server_updated_at = NULL,
                sync_status = 'pending'
          WHERE id = 1`,
      )
      .run();
    insertError = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "internships_pkey"',
    };
    remoteInternship = {
      id: INTERNSHIP_REMOTE_ID,
      user_id: AUTH_ID,
      company_name: 'Acme',
      position: 'Intern',
      required_hours: 400,
      start_date: '2026-11-01',
      end_date: null,
      is_active: true,
      deleted_at: null,
      version: 4,
      updated_at: SERVER_TIME,
    };
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: INTERNSHIP_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getInternshipByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      cloud_version: 4,
      sync_status: 'synced',
    });
    expect(updatedPayloads).toEqual([]);
  });

  it('keeps a newer cloud row when a restored day reuses its UUID', async () => {
    seedAccount(0);
    insertError = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "time_records_pkey"',
    };
    remoteRecord = cloudRecord({
      date: '2026-11-30',
      notes: 'Corrected on another device',
      version: 2,
      updated_at: SERVER_TIME,
    });
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);

    await syncNow(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      notes: 'Local work',
      sync_status: 'conflict',
    });
    expect(getSyncSnapshot()).toMatchObject({ conflicts: 1 });
  });

  it('refreshes an open list when the upload lands but the pull fails', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    setActiveSyncUser(1);
    jest.mocked(supabase.rpc).mockResolvedValue({
      data: null,
      error: { message: 'Could not read the cloud synchronization clock.' },
    } as never);

    await syncNow(1);

    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'synced',
    });
    expect(getSyncSnapshot().lastSyncedAt).not.toBeNull();
  });

  it('retries a backed-off day during a background wake', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });
    const queued = await queries.getSyncQueueItem(testDb.db, 1, 'time_record', 1);
    await queries.failSyncMutation(
      testDb.db, queued!.id, 1, 'Temporary outage',
      new Date(Date.now() + 3_600_000).toISOString(),
    );

    await syncInBackground(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      sync_status: 'synced',
    });
  });

  it('runs a background pass without a mounted app and releases the slot', async () => {
    seedAccount(0);
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 1,
      entityRemoteId: RECORD_REMOTE_ID,
      expectedVersion: 0,
    });

    await syncInBackground(1);

    await expect(queries.countPendingSyncMutations(testDb.db, 1)).resolves.toBe(0);
    await expect(queries.getTimeRecordByIdForSync(testDb.db, 1)).resolves.toMatchObject({
      cloud_version: 1,
      sync_status: 'synced',
    });
    expect(getSyncSnapshot()).toMatchObject({ status: 'offline', pending: 0 });
  });
});
