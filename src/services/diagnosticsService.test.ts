import type { User } from '@/types';
import { getDatabase } from '@/database/database';
import * as queries from '@/database/queries';
import { buildPilotDiagnostics } from './diagnosticsService';

jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1.2.3',
  nativeBuildVersion: '45',
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    executionEnvironment: 'standalone',
    expoConfig: { version: 'fallback' },
    sessionId: 'session-reference-value',
  },
}));
jest.mock('react-native', () => ({ Platform: { OS: 'android', Version: 35 } }));
jest.mock('@/database/database', () => ({ getDatabase: jest.fn() }));
jest.mock('@/database/queries', () => ({
  getDatabaseSchemaVersion: jest.fn(),
  getSyncState: jest.fn(),
}));

const user: User = {
  id: 7,
  full_name: 'Private Student Name',
  email: 'private@example.com',
  password_hash: '',
  student_id: 'PRIVATE-ID',
  course: 'BSIT',
  year_level: '4th Year',
  block: '4A',
  avatar_path: 'private-avatar.jpg',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: null,
  auth_user_id: '11111111-1111-4111-8111-111111111111',
  cloud_version: 1,
  server_updated_at: '2026-11-30T00:00:00.000Z',
  local_updated_at: '2026-11-30T00:00:00.000Z',
  sync_status: 'synced',
  sync_error: null,
};

beforeEach(() => {
  jest.mocked(getDatabase).mockResolvedValue({} as never);
  jest.mocked(queries.getDatabaseSchemaVersion).mockResolvedValue(7);
  jest.mocked(queries.getSyncState).mockResolvedValue({
    user_id: 7,
    entity_type: 'profile',
    pull_cursor_updated_at: null,
    pull_cursor_id: null,
    last_started_at: null,
    last_completed_at: '2026-11-30T10:00:00.000Z',
    last_error: null,
    consecutive_failures: 0,
  });
});

it('builds a useful report without identity or OJT content', async () => {
  const result = await buildPilotDiagnostics(user, {
    status: 'synced',
    pending: 0,
    pendingRecords: 0,
    conflicts: 0,
    error: null,
    lastSyncedAt: '2026-11-30T10:00:00.000Z',
    sessionExpired: false,
  });

  expect(result.report).toContain('app_version=1.2.3 (45)');
  expect(result.report).toContain('database_schema=7');
  expect(result.report).toContain('profile.consecutive_failures=0');
  expect(result.report).not.toContain(user.full_name);
  expect(result.report).not.toContain(user.email);
  expect(result.report).not.toContain(user.student_id!);
  expect(result.report).not.toContain(user.auth_user_id!);
  expect(result.report).not.toContain(user.avatar_path!);
});
