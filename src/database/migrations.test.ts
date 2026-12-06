import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';
import { LATEST_VERSION, MIGRATIONS } from './migrations';
import {
  completeSyncMutation,
  completeSyncPull,
  deletePendingAuthClaim,
  enqueueSyncMutation,
  failSyncMutation,
  failSyncPull,
  getPendingAuthClaimByEmail,
  getSyncState,
  getUserById,
  insertAuthenticatedUser,
  linkUserToAuth,
  listOpenSyncConflicts,
  listReadySyncMutations,
  recordSyncConflict,
  resolveSyncConflict,
  savePendingAuthClaim,
} from './queries';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type AsyncDatabase = SQLiteDatabase & { closeForTest: () => void };

const valuesFrom = (args: unknown[]): SQLInputValue[] => {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  return values as SQLInputValue[];
};

/**
 * The production queries use Expo's asynchronous SQLite wrapper. Node's native
 * SQLite engine gives this suite a real database without mocking SQL semantics;
 * this small adapter only converts its synchronous result methods to promises.
 */
const asExpoDatabase = (sqlite: DatabaseSync): AsyncDatabase =>
  ({
    execAsync: async (sql: string) => {
      sqlite.exec(sql);
    },
    runAsync: async (sql: string, ...args: unknown[]) => {
      const result = sqlite.prepare(sql).run(...valuesFrom(args));
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    getFirstAsync: async (sql: string, ...args: unknown[]) =>
      (sqlite.prepare(sql).get(...valuesFrom(args)) ?? null),
    getAllAsync: async (sql: string, ...args: unknown[]) =>
      sqlite.prepare(sql).all(...valuesFrom(args)),
    closeForTest: () => sqlite.close(),
  }) as unknown as AsyncDatabase;

const applyThrough = (db: DatabaseSync, targetVersion: number) => {
  const current =
    (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version ?? 0;
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    if (migration.version > targetVersion) break;
    db.exec('BEGIN EXCLUSIVE');
    try {
      db.exec(migration.up);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
};

const seedVersionFive = (db: DatabaseSync) => {
  db.prepare(
    `INSERT INTO users (
       full_name, email, password_hash, student_id, course, year_level, block, avatar_path
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'Migration Student',
    'migration@example.com',
    'local-password-hash',
    '2026-0001',
    'BSIT',
    '3rd Year',
    '3A',
    'avatar.jpg',
  );

  db.prepare(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, end_date, is_active
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(1, 'Migration Company', 'IT Intern', 486, '2026-06-01', null, 1);

  db.prepare(
    `INSERT INTO time_records (
       internship_id, date, time_in, time_out, break_minutes, total_minutes,
       total_hours, notes, am_time_in, am_time_out, pm_time_in, pm_time_out
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    1,
    '2026-09-01',
    '08:00',
    '17:00',
    60,
    480,
    8,
    'Existing record',
    '08:00',
    '12:00',
    '13:00',
    '17:00',
  );
};

const openMigratedDatabase = () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  applyThrough(sqlite, 5);
  seedVersionFive(sqlite);
  applyThrough(sqlite, LATEST_VERSION);
  return { sqlite, db: asExpoDatabase(sqlite) };
};

it('upgrades a v7 cache without replacing names or attendance and keeps usernames separate', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys = ON');
    applyThrough(sqlite, 5);
    seedVersionFive(sqlite);
    applyThrough(sqlite, 7);
    applyThrough(sqlite, LATEST_VERSION);
    const db = asExpoDatabase(sqlite);

    expect(await getUserById(db, 1)).toMatchObject({ full_name: 'Migration Student', username: null });
    expect(sqlite.prepare('SELECT total_minutes FROM time_records WHERE id = 1').get()).toEqual({ total_minutes: 480 });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const usernameOnly = await insertAuthenticatedUser(db, {
      auth_user_id: '22222222-2222-4222-8222-222222222222',
      full_name: '',
      username: 'TestHandle',
      email: 'new@example.com',
      student_id: null,
      course: null,
      year_level: null,
      block: null,
      created_at: '2026-12-06T00:00:00Z',
      updated_at: '2026-12-06T00:00:00Z',
      cloud_version: 1,
      server_updated_at: '2026-12-06T00:00:00Z',
    });
    expect(await getUserById(db, usernameOnly)).toMatchObject({ full_name: '', username: 'TestHandle' });
  } finally {
    sqlite.close();
  }
});

describe('SQLite synchronization migration', () => {
  it('upgrades v5 data without changing any existing domain value', () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    applyThrough(sqlite, 5);
    seedVersionFive(sqlite);

    const before = {
      user: sqlite.prepare('SELECT * FROM users WHERE id = 1').get(),
      internship: sqlite.prepare('SELECT * FROM internships WHERE id = 1').get(),
      record: sqlite.prepare('SELECT * FROM time_records WHERE id = 1').get(),
    };

    applyThrough(sqlite, 6);

    expect(sqlite.prepare('PRAGMA user_version').get()).toEqual({ user_version: 6 });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM users').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM internships').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM time_records').get()).toEqual({ count: 1 });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

    const user = sqlite.prepare('SELECT * FROM users WHERE id = 1').get()!;
    const internship = sqlite.prepare('SELECT * FROM internships WHERE id = 1').get()!;
    const record = sqlite.prepare('SELECT * FROM time_records WHERE id = 1').get()!;

    expect(user).toMatchObject(before.user!);
    expect(internship).toMatchObject(before.internship!);
    expect(record).toMatchObject(before.record!);
    expect(user).toMatchObject({
      auth_user_id: null,
      cloud_version: 0,
      server_updated_at: null,
      sync_status: 'local',
      sync_error: null,
    });
    expect(user.local_updated_at).toEqual(expect.any(String));
    expect(internship.remote_id).toEqual(expect.stringMatching(UUID_V4));
    expect(record.remote_id).toEqual(expect.stringMatching(UUID_V4));
    expect(internship.remote_id).not.toBe(record.remote_id);
    sqlite.prepare('UPDATE users SET auth_user_id = ? WHERE id = 1').run(
      '11111111-1111-4111-8111-111111111111',
    );
    expect(() =>
      sqlite.prepare('UPDATE users SET auth_user_id = ? WHERE id = 1').run(
        '22222222-2222-4222-8222-222222222222',
      ),
    ).toThrow('A local profile cannot be linked to another Auth user');

    for (const table of ['sync_queue', 'sync_state', 'sync_conflicts']) {
      expect(
        sqlite.prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = ?",
        ).get(table),
      ).toEqual({ count: 1 });
    }

    sqlite.close();
  });

  it('assigns immutable cloud UUIDs to rows created by legacy insert statements', () => {
    const { sqlite } = openMigratedDatabase();

    sqlite.prepare(
      `INSERT INTO internships (
         user_id, company_name, position, required_hours, start_date
       ) VALUES (?, ?, ?, ?, ?)`,
    ).run(1, 'New Company', 'Developer Intern', 120, '2026-10-01');
    const internship = sqlite.prepare(
      'SELECT id, remote_id, local_updated_at FROM internships WHERE id = 2',
    ).get()!;

    sqlite.prepare(
      `INSERT INTO time_records (
         internship_id, date, time_in, time_out, break_minutes,
         total_minutes, total_hours, notes, am_time_in, am_time_out
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(2, '2026-10-02', '08:00', '12:00', 0, 240, 4, null, '08:00', '12:00');
    const record = sqlite.prepare(
      'SELECT remote_id, local_updated_at FROM time_records WHERE id = 2',
    ).get()!;

    expect(internship.remote_id).toEqual(expect.stringMatching(UUID_V4));
    expect(record.remote_id).toEqual(expect.stringMatching(UUID_V4));
    expect(internship.local_updated_at).toEqual(expect.any(String));
    expect(record.local_updated_at).toEqual(expect.any(String));
    expect(() =>
      sqlite.prepare('UPDATE internships SET remote_id = ? WHERE id = 2').run(
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ),
    ).toThrow('An internship remote ID cannot be changed');
    expect(() =>
      sqlite.prepare('UPDATE time_records SET internship_id = 1 WHERE id = 2').run(),
    ).toThrow('A time record cannot be moved to another internship');

    sqlite.prepare('UPDATE time_records SET deleted_at = ? WHERE id = 2').run(
      '2026-10-03T00:00:00.000Z',
    );
    expect(() =>
      sqlite.prepare(
        `INSERT INTO time_records (
           internship_id, date, time_in, time_out, break_minutes,
           total_minutes, total_hours, notes, am_time_in, am_time_out
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(2, '2026-10-02', '08:00', '12:00', 0, 240, 4, null, '08:00', '12:00'),
    ).not.toThrow();

    sqlite.close();
  });

  it('coalesces queue entries and persists retry scheduling', async () => {
    const { db } = openMigratedDatabase();

    await enqueueSyncMutation(db, {
      userId: 1,
      entityType: 'profile',
      entityLocalId: 1,
      entityRemoteId: null,
    });
    await enqueueSyncMutation(db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: '33333333-3333-4333-8333-333333333333',
    });
    await enqueueSyncMutation(db, {
      userId: 1,
      entityType: 'profile',
      entityLocalId: 1,
      entityRemoteId: '11111111-1111-4111-8111-111111111111',
      expectedVersion: 3,
    });

    let ready = await listReadySyncMutations(db, 1, '2026-11-30T12:00:00.000Z');
    expect(ready).toHaveLength(2);
    expect(ready.map((item) => item.entity_type)).toEqual(['profile', 'internship']);
    expect(ready[0]).toMatchObject({
      entity_remote_id: '11111111-1111-4111-8111-111111111111',
      expected_version: 3,
      attempt_count: 0,
    });

    await failSyncMutation(
      db,
      ready[0].id,
      1,
      'network unavailable',
      '2026-11-30T12:05:00.000Z',
    );
    ready = await listReadySyncMutations(db, 1, '2026-11-30T12:01:00.000Z');
    expect(ready.map((item) => item.entity_type)).toEqual(['internship']);

    const retried = await listReadySyncMutations(db, 1, '2026-11-30T12:06:00.000Z');
    expect(retried[0]).toMatchObject({
      entity_type: 'profile',
      attempt_count: 1,
      last_error: 'network unavailable',
    });
    await completeSyncMutation(db, retried[0].id, 1);
    expect(await listReadySyncMutations(db, 1, '2026-11-30T12:06:00.000Z')).toHaveLength(1);

    db.closeForTest();
  });

  it('keeps independent pull cursors and durable conflict snapshots', async () => {
    const { db } = openMigratedDatabase();

    await failSyncPull(db, 1, 'profile', 'temporary failure');
    await completeSyncPull(
      db,
      1,
      'internship',
      '2026-11-30T12:00:00.000Z',
      '33333333-3333-4333-8333-333333333333',
      '2026-11-30T12:00:01.000Z',
    );
    await completeSyncPull(
      db,
      1,
      'internship',
      null,
      null,
      '2026-11-30T12:01:00.000Z',
    );

    expect(await getSyncState(db, 1, 'profile')).toMatchObject({
      pull_cursor_updated_at: null,
      last_error: 'temporary failure',
      consecutive_failures: 1,
    });
    expect(await getSyncState(db, 1, 'internship')).toMatchObject({
      pull_cursor_updated_at: '2026-11-30T12:00:00.000Z',
      pull_cursor_id: '33333333-3333-4333-8333-333333333333',
      last_error: null,
      consecutive_failures: 0,
    });

    await recordSyncConflict(db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: '33333333-3333-4333-8333-333333333333',
      localPayload: '{"company_name":"Local"}',
      remotePayload: '{"company_name":"Cloud 1"}',
      remoteVersion: 2,
    });
    await recordSyncConflict(db, {
      userId: 1,
      entityType: 'internship',
      entityLocalId: 1,
      entityRemoteId: '33333333-3333-4333-8333-333333333333',
      localPayload: '{"company_name":"Local"}',
      remotePayload: '{"company_name":"Cloud 2"}',
      remoteVersion: 3,
    });

    const conflicts = await listOpenSyncConflicts(db, 1);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      remote_payload: '{"company_name":"Cloud 2"}',
      remote_version: 3,
      resolution: null,
    });

    await resolveSyncConflict(
      db,
      conflicts[0].id,
      1,
      'keep_remote',
      '2026-11-30T12:10:00.000Z',
    );
    expect(await listOpenSyncConflicts(db, 1)).toEqual([]);

    db.closeForTest();
  });

  it('links a legacy profile only through a live pending Auth claim', async () => {
    const { db } = openMigratedDatabase();
    const authUserId = '11111111-1111-4111-8111-111111111111';

    await expect(
      getPendingAuthClaimByEmail(db, 'migration@example.com'),
    ).resolves.toBeNull();

    await savePendingAuthClaim(db, 1, 'migration@example.com');
    await expect(
      getPendingAuthClaimByEmail(db, 'MIGRATION@example.com'),
    ).resolves.toMatchObject({
      user_id: 1,
      email: 'migration@example.com',
    });

    await expect(
      linkUserToAuth(db, 1, authUserId, 'migration@example.com'),
    ).resolves.toMatchObject({ changes: 1 });
    await deletePendingAuthClaim(db, 1);

    await expect(getUserById(db, 1)).resolves.toMatchObject({
      auth_user_id: authUserId,
      password_hash: '',
    });
    await expect(
      getPendingAuthClaimByEmail(db, 'migration@example.com'),
    ).resolves.toBeNull();

    db.closeForTest();
  });

  it('accepts a restored duplicate day only once v9 removes the start-time constraint', () => {
    const sqlite = new DatabaseSync(':memory:');

    try {
      sqlite.exec('PRAGMA foreign_keys = ON');
      applyThrough(sqlite, 5);
      seedVersionFive(sqlite);
      applyThrough(sqlite, 8);

      const insertDuplicate = () =>
        sqlite
          .prepare(
            `INSERT INTO time_records (
               internship_id, date, time_in, time_out, break_minutes,
               total_minutes, total_hours, notes
             ) VALUES (1, '2026-09-01', '08:00', '17:00', 60, 480, 8, 'Restored duplicate')`,
          )
          .run();

      // v8's partial unique index still treats two active copies as a mistake.
      expect(insertDuplicate).toThrow(/UNIQUE/);

      applyThrough(sqlite, LATEST_VERSION);

      // v9 lets the pull store both long enough for the dedupe to review them.
      expect(insertDuplicate).not.toThrow();

      const total = sqlite
        .prepare(
          `SELECT COUNT(*) AS count
             FROM time_records
            WHERE date = '2026-09-01' AND time_in = '08:00'`,
        )
        .get() as { count: number };
      expect(total.count).toBe(2);

      const lookupIndex = sqlite
        .prepare(
          `SELECT name FROM sqlite_master
            WHERE type = 'index' AND name = 'idx_time_records_day'`,
        )
        .get() as { name: string } | undefined;
      expect(lookupIndex?.name).toBe('idx_time_records_day');
    } finally {
      sqlite.close();
    }
  });
});
