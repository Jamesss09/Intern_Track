import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { createTestDatabase } from '@/test/sqliteTestDatabase';
import {
  buildBackup,
  parseBackupText,
  restoreBackup,
  type ParsedBackup,
} from './backupService';

jest.mock('@/database/database', () => ({
  getDatabase: jest.fn(),
  withDatabaseTransaction: jest.fn(),
}));
jest.mock('@/services/syncScheduler', () => ({ requestSync: jest.fn() }));

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const INTERNSHIP_ID = '22222222-2222-4222-8222-222222222222';
const RECORD_ID = '33333333-3333-4333-8333-333333333333';
const SERVER_TIME = '2026-12-01T00:00:00.000Z';

let testDb: ReturnType<typeof createTestDatabase>;

const seedUser = (email = 'backup@example.com') => {
  testDb.native.prepare(
    `INSERT INTO users (
       full_name, email, password_hash, auth_user_id, student_id, course,
       year_level, block, cloud_version, server_updated_at, local_updated_at,
       sync_status
     ) VALUES ('Backup Student', ?, 'secret-hash', ?, '2026-0001', 'BSIT',
               '3rd Year', '3A', 1, ?, ?, 'synced')`,
  ).run(email, AUTH_ID, SERVER_TIME, SERVER_TIME);
};

const seedPlacement = () => {
  testDb.native.prepare(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, is_active,
       remote_id, cloud_version, server_updated_at, local_updated_at, sync_status
     ) VALUES (1, 'Acme', 'Intern', 400, '2026-11-01', 1, ?, 1, ?, ?, 'synced')`,
  ).run(INTERNSHIP_ID, SERVER_TIME, SERVER_TIME);
};

const seedRecord = (remoteId: string, timeIn: string, notes: string | null) => {
  testDb.native.prepare(
    `INSERT INTO time_records (
       internship_id, date, time_in, time_out, am_time_in, am_time_out,
       break_minutes, total_minutes, total_hours, notes, remote_id,
       cloud_version, server_updated_at, local_updated_at, sync_status
     ) VALUES (1, '2026-12-01', ?, '12:00', ?, '12:00', 0, 240, 4, ?, ?, 1, ?, ?, 'synced')`,
  ).run(timeIn, timeIn, notes, remoteId, SERVER_TIME, SERVER_TIME);
};

const record = (overrides: Partial<ParsedBackup['records'][number]> = {}) => ({
  remote_id: '44444444-4444-4444-8444-444444444444',
  internship_remote_id: INTERNSHIP_ID,
  date: '2026-12-02',
  time_in: '08:00',
  time_out: '12:00',
  am_time_in: '08:00',
  am_time_out: '12:00',
  pm_time_in: null,
  pm_time_out: null,
  break_minutes: 0,
  total_minutes: 240,
  total_hours: 4,
  notes: 'Restored day',
  created_at: '2026-12-02T01:00:00.000Z',
  ...overrides,
});

const backup = (overrides: Partial<ParsedBackup> = {}): ParsedBackup => ({
  app: 'InternTrack',
  format: 1,
  exportedAt: '2026-12-06T10:00:00.000Z',
  profile: {
    full_name: 'Backup Student',
    username: null,
    email: 'backup@example.com',
    student_id: '2026-0001',
    course: 'BSIT',
    year_level: '3rd Year',
    block: '3A',
  },
  internships: [
    {
      remote_id: INTERNSHIP_ID,
      company_name: 'Acme',
      position: 'Intern',
      required_hours: 400,
      start_date: '2026-11-01',
      end_date: null,
      is_active: true,
    },
  ],
  records: [record()],
  ...overrides,
});

beforeEach(() => {
  testDb = createTestDatabase();
  jest.mocked(getDatabase).mockResolvedValue(testDb.db);
  jest.mocked(withDatabaseTransaction).mockImplementation((task) => testDb.transaction(task));
});

afterEach(() => {
  testDb.close();
});

describe('backup export', () => {
  it('includes visible placements and days without credentials', async () => {
    seedUser();
    seedPlacement();
    seedRecord(RECORD_ID, '08:00', 'Visible day');
    testDb.native.prepare(
      `INSERT INTO time_records (
         internship_id, date, time_in, time_out, am_time_in, am_time_out,
         break_minutes, total_minutes, total_hours, notes, remote_id,
         cloud_version, server_updated_at, local_updated_at, sync_status, deleted_at
       ) VALUES (1, '2026-12-03', '08:00', '12:00', '08:00', '12:00',
                 0, 240, 4, 'Deleted day', '55555555-5555-4555-8555-555555555555',
                 1, ?, ?, 'synced', ?)`,
    ).run(SERVER_TIME, SERVER_TIME, SERVER_TIME);

    const file = await buildBackup(1);

    expect(file).toMatchObject({
      app: 'InternTrack',
      format: 1,
      profile: { email: 'backup@example.com', block: '3A' },
    });
    expect(file.internships).toEqual([
      expect.objectContaining({ remote_id: INTERNSHIP_ID, is_active: true }),
    ]);
    expect(file.records).toEqual([
      expect.objectContaining({
        remote_id: RECORD_ID,
        internship_remote_id: INTERNSHIP_ID,
        notes: 'Visible day',
        total_hours: 4,
      }),
    ]);

    const serialized = JSON.stringify(file);
    expect(serialized).not.toContain('secret-hash');
    expect(serialized).not.toContain(AUTH_ID);
  });
});

describe('backup file validation', () => {
  it('rejects a file that is not JSON or not an InternTrack backup', () => {
    expect(() => parseBackupText('not json')).toThrow(/not valid JSON/);
    expect(() => parseBackupText(JSON.stringify({ app: 'Something else' }))).toThrow(
      /not an InternTrack backup/,
    );
  });
});

describe('backup restore', () => {
  it('adds a missing placement and day, then stays idempotent', async () => {
    seedUser();

    const first = await restoreBackup(1, backup());
    expect(first).toEqual({
      internshipsAdded: 1,
      recordsAdded: 1,
      recordsSkipped: 0,
      recordsUnmatched: 0,
    });

    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toEqual([
      expect.objectContaining({
        remote_id: '44444444-4444-4444-8444-444444444444',
        total_hours: 4,
        sync_status: 'pending',
        cloud_version: 0,
        created_at: '2026-12-02T01:00:00.000Z',
      }),
    ]);
    await expect(
      queries.listReadySyncMutations(testDb.db, 1, new Date().toISOString()),
    ).resolves.toEqual([
      expect.objectContaining({ entity_type: 'internship', operation: 'upsert' }),
      expect.objectContaining({ entity_type: 'time_record', operation: 'upsert' }),
    ]);

    const second = await restoreBackup(1, backup());
    expect(second).toEqual({
      internshipsAdded: 0,
      recordsAdded: 0,
      recordsSkipped: 1,
      recordsUnmatched: 0,
    });
    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(1);
  });

  it('does not add a second day that starts at the same time', async () => {
    seedUser();
    seedPlacement();
    seedRecord(RECORD_ID, '08:00', 'Existing note');

    const result = await restoreBackup(
      1,
      backup({ records: [record({ date: '2026-12-01' })] }),
    );

    expect(result.recordsAdded).toBe(0);
    expect(result.recordsSkipped).toBe(1);
    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toEqual([
      expect.objectContaining({ remote_id: RECORD_ID, notes: 'Existing note' }),
    ]);
  });

  it('reports days whose placement is absent from the file', async () => {
    seedUser();

    const result = await restoreBackup(
      1,
      backup({
        records: [
          record({
            internship_remote_id: '99999999-9999-4999-8999-999999999999',
          }),
        ],
      }),
    );

    expect(result.internshipsAdded).toBe(1);
    expect(result.recordsAdded).toBe(0);
    expect(result.recordsUnmatched).toBe(1);
  });

  it('refuses a backup saved by another account', async () => {
    seedUser('mine@example.com');

    await expect(restoreBackup(1, backup())).rejects.toThrow(/saved for backup@example.com/);
    await expect(queries.listInternships(testDb.db, 1)).resolves.toEqual([]);
  });
});
