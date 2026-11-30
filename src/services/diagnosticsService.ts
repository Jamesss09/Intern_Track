import * as Application from 'expo-application';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import type { SyncEntity, User } from '@/types';
import { getDatabase } from '@/database/database';
import * as queries from '@/database/queries';
import type { SyncSnapshot } from '@/services/syncService';

const ENTITY_TYPES: Exclude<SyncEntity, 'avatar'>[] = [
  'profile',
  'internship',
  'time_record',
];

export interface PilotDiagnostics {
  rows: { label: string; value: string }[];
  report: string;
}

const displayTime = (value: string | null): string =>
  value ? new Date(value).toISOString() : 'Never';

/** Builds a support report without names, emails, Auth UUIDs, or OJT content. */
export const buildPilotDiagnostics = async (
  user: User,
  sync: SyncSnapshot,
): Promise<PilotDiagnostics> => {
  const db = await getDatabase();
  const schemaVersion = await queries.getDatabaseSchemaVersion(db);
  const states = await Promise.all(
    ENTITY_TYPES.map((entity) => queries.getSyncState(db, user.id, entity)),
  );
  const build = Application.nativeBuildVersion ?? 'development';
  const version =
    Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? 'unknown';

  const rows = [
    { label: 'App version', value: `${version} (${build})` },
    { label: 'Platform', value: `${Platform.OS} ${String(Platform.Version)}` },
    { label: 'Runtime', value: Constants.executionEnvironment },
    { label: 'Database schema', value: String(schemaVersion) },
    { label: 'Cloud account', value: user.auth_user_id ? 'Linked' : 'Not linked' },
    { label: 'Sync status', value: sync.status },
    { label: 'Pending changes', value: String(sync.pending) },
    { label: 'Open conflicts', value: String(sync.conflicts) },
    { label: 'Last successful sync', value: displayTime(sync.lastSyncedAt) },
    { label: 'Session reference', value: Constants.sessionId.slice(0, 8) },
  ];

  const entityHealth = ENTITY_TYPES.map((entity, index) => {
    const state = states[index];
    return [
      `${entity}.last_completed=${displayTime(state?.last_completed_at ?? null)}`,
      `${entity}.consecutive_failures=${state?.consecutive_failures ?? 0}`,
      `${entity}.has_error=${state?.last_error ? 'yes' : 'no'}`,
    ].join('\n');
  });

  const report = [
    'InternTrack pilot diagnostics',
    `generated_at=${new Date().toISOString()}`,
    ...rows.map((row) => `${row.label.toLowerCase().replaceAll(' ', '_')}=${row.value}`),
    `sync.has_error=${sync.error ? 'yes' : 'no'}`,
    `sync.session_expired=${sync.sessionExpired ? 'yes' : 'no'}`,
    ...entityHealth,
  ].join('\n');

  return { rows, report };
};
