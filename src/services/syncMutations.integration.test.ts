import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { createTestDatabase } from '@/test/sqliteTestDatabase';
import { startOfMonthIso, todayIso } from '@/utils/dateFormatter';
import * as internshipService from './internshipService';
import * as timeRecordService from './timeRecordService';

jest.mock('@/database/database', () => ({
  getDatabase: jest.fn(),
  withDatabaseTransaction: jest.fn(),
}));
jest.mock('@/services/syncService', () => ({ syncNow: jest.fn().mockResolvedValue(undefined) }));

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
let testDb: ReturnType<typeof createTestDatabase>;

beforeEach(async () => {
  jest.clearAllMocks();
  testDb = createTestDatabase();
  jest.mocked(getDatabase).mockResolvedValue(testDb.db);
  jest.mocked(withDatabaseTransaction).mockImplementation((task) => testDb.transaction(task));
  testDb.native.prepare(
    `INSERT INTO users (
       full_name, email, password_hash, auth_user_id, cloud_version,
       server_updated_at, local_updated_at, sync_status
     ) VALUES (?, ?, '', ?, 1, ?, ?, 'synced')`,
  ).run(
    'Sync Student',
    'sync@example.com',
    AUTH_ID,
    '2026-11-30T08:00:00.000Z',
    '2026-11-30T08:00:00.000Z',
  );
});

afterEach(() => testDb.close());

describe('offline mutation outbox', () => {
  it('makes an unsynced attendance day available to both export formats after changing placements', async () => {
    const placement = {
      user_id: 1,
      company_name: 'First placement',
      position: 'Developer Intern',
      required_hours: 400,
      start_date: todayIso(),
    };
    const previousId = await internshipService.createInternship(placement);
    const date = todayIso();
    const dayId = await timeRecordService.createRecord({
      internship_id: previousId,
      date,
      am_in: '08:00',
      am_out: '12:00',
      pm_in: null,
      pm_out: null,
      break_minutes: 0,
    });
    const currentId = await internshipService.createInternship({
      ...placement,
      company_name: 'Second placement',
    });

    const placements = await internshipService.listInternships(1);
    expect(placements.map(({ id, is_active }) => ({ id, is_active }))).toEqual([
      { id: currentId, is_active: 1 },
      { id: previousId, is_active: 0 },
    ]);
    const expectedDay = expect.objectContaining({ id: dayId, date, sync_status: 'pending' });
    await expect(timeRecordService.listByInternship(previousId)).resolves.toEqual([expectedDay]);
    await expect(timeRecordService.getMonthAttendance(previousId, startOfMonthIso(date)))
      .resolves.toMatchObject({ records: [expectedDay], day_count: 1, total_minutes: 240 });
    await expect(timeRecordService.listByInternship(currentId)).resolves.toEqual([]);
  });

  it('uploads profile, placement, and days before an avatar', async () => {
    const future = new Date(Date.now() + 60_000).toISOString();
    for (const [index, entityType] of [
      'avatar',
      'time_record',
      'internship',
      'profile',
    ].entries()) {
      await queries.enqueueSyncMutation(testDb.db, {
        userId: 1,
        entityType: entityType as 'avatar' | 'time_record' | 'internship' | 'profile',
        entityLocalId: index + 1,
        entityRemoteId: entityType === 'time_record'
          ? '33333333-3333-4333-8333-333333333333'
          : '11111111-1111-4111-8111-111111111111',
        expectedVersion: 0,
      });
    }

    const queue = await queries.listReadySyncMutations(testDb.db, 1, future);

    expect(queue.map((item) => item.entity_type)).toEqual([
      'profile',
      'internship',
      'time_record',
      'avatar',
    ]);
  });

  it('atomically queues placement and record writes, then keeps a record tombstone', async () => {
    const internshipId = await internshipService.createInternship({
      user_id: 1,
      company_name: 'Acme',
      position: 'Developer Intern',
      required_hours: 400,
      start_date: '2026-11-01',
    });

    const internship = await queries.getInternshipByIdForSync(testDb.db, internshipId);
    expect(internship).toMatchObject({ sync_status: 'pending', cloud_version: 0 });
    expect(await queries.listReadySyncMutations(
      testDb.db,
      1,
      new Date(Date.now() + 60_000).toISOString(),
    )).toEqual([
      expect.objectContaining({
        entity_type: 'internship',
        entity_local_id: internshipId,
        operation: 'upsert',
      }),
    ]);

    const today = new Date();
    const localDate = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    const recordId = await timeRecordService.createRecord({
      internship_id: internshipId,
      date: localDate,
      am_in: '08:00',
      am_out: '12:00',
      pm_in: null,
      pm_out: null,
      break_minutes: 0,
      notes: 'Offline work',
    });

    await timeRecordService.deleteRecord(recordId);

    await expect(queries.getTimeRecordById(testDb.db, recordId)).resolves.toBeNull();
    const tombstone = await queries.getTimeRecordByIdForSync(testDb.db, recordId);
    expect(tombstone).toMatchObject({
      id: recordId,
      sync_status: 'pending',
      notes: 'Offline work',
    });
    expect(tombstone?.deleted_at).toEqual(expect.any(String));

    const queue = await queries.listReadySyncMutations(
      testDb.db,
      1,
      new Date(Date.now() + 60_000).toISOString(),
    );
    expect(queue).toEqual([
      expect.objectContaining({ entity_type: 'internship', operation: 'upsert' }),
      expect.objectContaining({ entity_type: 'time_record', operation: 'delete' }),
    ]);
  });
});
