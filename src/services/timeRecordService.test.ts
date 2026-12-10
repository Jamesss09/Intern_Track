import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { todayIso } from '@/utils/dateFormatter';
import { createTestDatabase } from '@/test/sqliteTestDatabase';
import {
  DuplicateRecordError,
  createRecord,
  updateRecord,
  type RecordInput,
} from './timeRecordService';

jest.mock('@/database/database', () => ({
  getDatabase: jest.fn(),
  withDatabaseTransaction: jest.fn(),
}));
jest.mock('@/services/syncScheduler', () => ({ requestSync: jest.fn() }));

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const SERVER_TIME = '2026-12-06T00:00:00.000Z';

let testDb: ReturnType<typeof createTestDatabase>;

const seedAccount = () => {
  testDb.native.prepare(
    `INSERT INTO users (
       full_name, email, password_hash, auth_user_id, cloud_version,
       server_updated_at, local_updated_at, sync_status
     ) VALUES ('Record Student', 'record@example.com', '', ?, 1, ?, ?, 'synced')`,
  ).run(AUTH_ID, SERVER_TIME, SERVER_TIME);
  testDb.native.prepare(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, is_active,
       remote_id, cloud_version, server_updated_at, local_updated_at, sync_status
     ) VALUES (1, 'Acme', 'Intern', 400, '2026-01-01', 1, ?, 1, ?, ?, 'synced')`,
  ).run('22222222-2222-4222-8222-222222222222', SERVER_TIME, SERVER_TIME);
};

const day = (overrides: Partial<RecordInput> = {}): RecordInput => ({
  internship_id: 1,
  date: todayIso(),
  am_in: '08:00',
  am_out: '12:00',
  pm_in: '13:00',
  pm_out: '17:00',
  break_minutes: 60,
  notes: 'Regular day',
  ...overrides,
});

/** `updateRecord` takes the same fields without the placement id. */
const edit = (overrides: Partial<Omit<RecordInput, 'internship_id'>> = {}) => {
  const { internship_id: _internshipId, ...fields } = day();
  return { ...fields, ...overrides };
};

beforeEach(() => {
  testDb = createTestDatabase();
  jest.mocked(getDatabase).mockResolvedValue(testDb.db);
  jest.mocked(withDatabaseTransaction).mockImplementation((task) => testDb.transaction(task));
  seedAccount();
});

afterEach(() => {
  testDb.close();
});

describe('duplicate day protection', () => {
  it('refuses a second day with the same placement, date, and start time', async () => {
    await createRecord(day());

    await expect(createRecord(day())).rejects.toBeInstanceOf(DuplicateRecordError);
    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(1);
  });

  it('still allows a second session that starts at a different time', async () => {
    await createRecord(day());
    await createRecord(
      day({
        am_in: '13:00',
        am_out: '17:00',
        pm_in: null,
        pm_out: null,
        break_minutes: 0,
      }),
    );

    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(2);
  });

  it('refuses an edit that would move a day onto another day\'s start time', async () => {
    const morning = await createRecord(day());
    await createRecord(
      day({
        am_in: '13:00',
        am_out: '17:00',
        pm_in: null,
        pm_out: null,
        break_minutes: 0,
      }),
    );

    await expect(
      updateRecord(
        morning,
        edit({
          am_in: '13:00',
          am_out: '17:00',
          pm_in: null,
          pm_out: null,
          break_minutes: 0,
        }),
      ),
    ).rejects.toBeInstanceOf(DuplicateRecordError);
  });

  it('lets the same row keep its start time while its notes change', async () => {
    const id = await createRecord(day());

    await updateRecord(id, edit({ notes: 'Corrected note' }));

    await expect(queries.getTimeRecordById(testDb.db, id)).resolves.toMatchObject({
      notes: 'Corrected note',
      time_in: '08:00',
    });
  });
});

describe('server limits', () => {
  it('refuses a note the cloud would reject, instead of retrying forever', async () => {
    await expect(createRecord(day({ notes: 'x'.repeat(4001) }))).rejects.toThrow(/4,000/);
    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(0);
  });

  it('rejects overlapping AM and PM sessions before writing', async () => {
    await expect(
      createRecord(day({ am_in: '08:00', am_out: '12:00', pm_in: '11:00', pm_out: '15:00' })),
    ).rejects.toThrow(/after the AM time out/i);
    await expect(queries.listTimeRecords(testDb.db, 1)).resolves.toHaveLength(0);
  });
});
