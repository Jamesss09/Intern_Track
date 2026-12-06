import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { createTestDatabase } from '@/test/sqliteTestDatabase';
import { collapseExactDuplicateDays } from './timeRecordDedupe';

jest.mock('@/database/database', () => ({
  getDatabase: jest.fn(),
  withDatabaseTransaction: jest.fn(),
}));

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const INTERNSHIP_REMOTE_ID = '22222222-2222-4222-8222-222222222222';
const SERVER_TIME = '2026-12-06T00:00:00.000Z';

let testDb: ReturnType<typeof createTestDatabase>;

const seedAccount = () => {
  testDb.native.prepare(
    `INSERT INTO users (
       full_name, email, password_hash, auth_user_id, cloud_version,
       server_updated_at, local_updated_at, sync_status
     ) VALUES ('Dedupe Student', 'dedupe@example.com', '', ?, 1, ?, ?, 'synced')`,
  ).run(AUTH_ID, SERVER_TIME, SERVER_TIME);
  testDb.native.prepare(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, is_active,
       remote_id, cloud_version, server_updated_at, local_updated_at, sync_status
     ) VALUES (1, 'Acme', 'Intern', 400, '2026-11-01', 1, ?, 1, ?, ?, 'synced')`,
  ).run(INTERNSHIP_REMOTE_ID, SERVER_TIME, SERVER_TIME);
};

interface SeedRecord {
  remoteId: string;
  timeIn: string;
  timeOut: string;
  notes: string | null;
  createdAt: string;
  syncStatus?: string;
}

const insertRecord = (record: SeedRecord) => {
  testDb.native.prepare(
    `INSERT INTO time_records (
       internship_id, date, time_in, time_out, am_time_in, am_time_out,
       break_minutes, total_minutes, total_hours, notes, remote_id,
       cloud_version, server_updated_at, local_updated_at, sync_status, created_at
     ) VALUES (1, '2026-12-06', ?, ?, ?, ?, 0, 240, 4, ?, ?, 1, ?, ?, ?, ?)`,
  ).run(
    record.timeIn,
    record.timeOut,
    record.timeIn,
    record.timeOut,
    record.notes,
    record.remoteId,
    SERVER_TIME,
    SERVER_TIME,
    record.syncStatus ?? 'synced',
    record.createdAt,
  );
};

const OLDER_ID = '33333333-3333-4333-8333-333333333333';
const NEWER_ID = '44444444-4444-4444-8444-444444444444';

beforeEach(() => {
  testDb = createTestDatabase();
  jest.mocked(getDatabase).mockResolvedValue(testDb.db);
  jest.mocked(withDatabaseTransaction).mockImplementation((task) => testDb.transaction(task));
});

afterEach(() => {
  testDb.close();
});

describe('exact duplicate day collapse', () => {
  it('keeps the oldest copy and queues the newer copy for deletion', async () => {
    seedAccount();
    insertRecord({
      remoteId: OLDER_ID,
      timeIn: '08:00',
      timeOut: '12:00',
      notes: 'Same day',
      createdAt: '2026-12-06T01:00:00.000Z',
    });
    insertRecord({
      remoteId: NEWER_ID,
      timeIn: '08:00',
      timeOut: '12:00',
      notes: 'Same day',
      createdAt: '2026-12-06T02:00:00.000Z',
    });

    await expect(collapseExactDuplicateDays(1)).resolves.toBe(1);

    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toEqual([
      expect.objectContaining({ remote_id: OLDER_ID }),
    ]);

    const all = await queries.listTimeRecordsByInternshipForSync(testDb.db, 1);
    expect(all.find((row) => row.remote_id === NEWER_ID)).toMatchObject({
      deleted_at: expect.any(String),
    });

    await expect(
      queries.listReadySyncMutations(testDb.db, 1, new Date().toISOString()),
    ).resolves.toEqual([
      expect.objectContaining({
        entity_type: 'time_record',
        operation: 'delete',
        entity_remote_id: NEWER_ID,
      }),
    ]);
  });

  it('keeps rows that differ in start time or notes', async () => {
    seedAccount();
    insertRecord({
      remoteId: OLDER_ID,
      timeIn: '08:00',
      timeOut: '12:00',
      notes: 'Same day',
      createdAt: '2026-12-06T01:00:00.000Z',
    });
    insertRecord({
      remoteId: NEWER_ID,
      timeIn: '08:00',
      timeOut: '12:00',
      notes: 'Same day',
      createdAt: '2026-12-06T02:00:00.000Z',
    });
    insertRecord({
      remoteId: '55555555-5555-4555-8555-555555555555',
      timeIn: '13:00',
      timeOut: '17:00',
      notes: null,
      createdAt: '2026-12-06T03:00:00.000Z',
    });
    insertRecord({
      remoteId: '66666666-6666-4666-8666-666666666666',
      timeIn: '13:00',
      timeOut: '17:00',
      notes: 'Corrected note',
      createdAt: '2026-12-06T04:00:00.000Z',
    });

    await expect(collapseExactDuplicateDays(1)).resolves.toBe(1);

    const active = await queries.listTimeRecords(testDb.db, 1);
    expect(active.map((row) => row.remote_id).sort()).toEqual([
      OLDER_ID,
      '55555555-5555-4555-8555-555555555555',
      '66666666-6666-4666-8666-666666666666',
    ]);
  });

  it('leaves a copy alone while its edit is still waiting to upload', async () => {
    seedAccount();
    insertRecord({
      remoteId: OLDER_ID,
      timeIn: '08:00',
      timeOut: '12:00',
      notes: 'Same day',
      createdAt: '2026-12-06T01:00:00.000Z',
    });
    insertRecord({
      remoteId: NEWER_ID,
      timeIn: '08:00',
      timeOut: '12:00',
      notes: 'Same day',
      createdAt: '2026-12-06T02:00:00.000Z',
      syncStatus: 'pending',
    });
    await queries.enqueueSyncMutation(testDb.db, {
      userId: 1,
      entityType: 'time_record',
      entityLocalId: 2,
      entityRemoteId: NEWER_ID,
      expectedVersion: 1,
    });

    await expect(collapseExactDuplicateDays(1)).resolves.toBe(0);
    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(2);
  });
});
