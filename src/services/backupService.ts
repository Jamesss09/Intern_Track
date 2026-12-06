/**
 * Portable JSON backup of the visible profile, placements, and worked days.
 *
 * The cloud remains the primary copy, but a backup is the answer to the one
 * failure the cloud cannot cover: an account or database that is gone before
 * the phone ever restores it. The file deliberately contains no password hash,
 * Auth UUID, or avatar bytes — only the data a student needs to put their log
 * back on a device.
 *
 * Restoring is additive. A placement or day that already exists (same cloud
 * UUID, or the same placement/day/start time) is left untouched, so importing
 * the same file twice is harmless and an old backup can never overwrite a
 * newer correction.
 */

import { Platform } from 'react-native';
import { z } from 'zod';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import type { Internship, TimeRecord, User } from '@/types';
import { requestSync } from '@/services/syncScheduler';

export const BACKUP_FORMAT = 1;
const BACKUP_APP = 'InternTrack';
const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const MAX_INTERNSHIPS = 1_000;
const MAX_RECORDS = 100_000;

const dateText = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    );
  }, 'Invalid calendar date');
const timeText = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export interface BackupProfile {
  full_name: string;
  username: string | null;
  email: string;
  student_id: string | null;
  course: string | null;
  year_level: string | null;
  block: string | null;
}

export interface BackupInternship {
  remote_id: string;
  company_name: string;
  position: string;
  required_hours: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
}

export interface BackupRecord {
  remote_id: string;
  internship_remote_id: string;
  date: string;
  time_in: string;
  time_out: string;
  am_time_in: string | null;
  am_time_out: string | null;
  pm_time_in: string | null;
  pm_time_out: string | null;
  break_minutes: number;
  total_minutes: number;
  total_hours: number;
  notes: string | null;
  created_at: string;
}

export interface BackupFile {
  app: typeof BACKUP_APP;
  format: typeof BACKUP_FORMAT;
  exportedAt: string;
  profile: BackupProfile | null;
  internships: BackupInternship[];
  records: BackupRecord[];
}

const internshipSchema = z.object({
  remote_id: z.string().min(1).max(100),
  company_name: z.string().min(1).max(500),
  position: z.string().min(1).max(500),
  required_hours: z.number().finite().positive(),
  start_date: dateText,
  end_date: dateText.nullable(),
  is_active: z.boolean(),
});

const recordSchema = z.object({
  remote_id: z.string().min(1).max(100),
  internship_remote_id: z.string().min(1).max(100),
  date: dateText,
  time_in: timeText,
  time_out: timeText,
  am_time_in: timeText.nullable(),
  am_time_out: timeText.nullable(),
  pm_time_in: timeText.nullable(),
  pm_time_out: timeText.nullable(),
  break_minutes: z.number().int().nonnegative().max(1_440),
  total_minutes: z.number().int().positive().max(1_440),
  total_hours: z.number().finite().positive().max(24).optional(),
  notes: z.string().nullable(),
  created_at: z
    .string()
    .min(1)
    .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid creation time')
    .optional(),
});

const backupSchema = z
  .object({
    app: z.literal(BACKUP_APP),
    format: z.literal(BACKUP_FORMAT),
    exportedAt: z
      .string()
      .min(1)
      .refine((value) => !Number.isNaN(Date.parse(value)), 'Invalid export time'),
    profile: z
      .object({
        full_name: z.string(),
        username: z.string().nullable(),
        email: z.string(),
        student_id: z.string().nullable(),
        course: z.string().nullable(),
        year_level: z.string().nullable(),
        block: z.string().nullable(),
      })
      .nullable(),
    internships: z.array(internshipSchema).max(MAX_INTERNSHIPS),
    records: z.array(recordSchema).max(MAX_RECORDS),
  })
  .superRefine((value, context) => {
    const placementIds = new Set<string>();
    for (const placement of value.internships) {
      if (placementIds.has(placement.remote_id)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate placement ${placement.remote_id}.`,
          path: ['internships'],
        });
        return;
      }
      placementIds.add(placement.remote_id);
    }

    const recordIds = new Set<string>();
    for (const record of value.records) {
      if (recordIds.has(record.remote_id)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate day ${record.remote_id}.`,
          path: ['records'],
        });
        return;
      }
      recordIds.add(record.remote_id);
    }
  });

export type ParsedBackup = z.infer<typeof backupSchema>;

const roundHours = (minutes: number): number => Math.round((minutes / 60) * 100) / 100;

const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const visiblePlacement = (row: Internship): BackupInternship => ({
  remote_id: row.remote_id,
  company_name: row.company_name,
  position: row.position,
  required_hours: row.required_hours,
  start_date: row.start_date,
  end_date: row.end_date,
  is_active: row.is_active === 1,
});

const visibleRecord = (row: TimeRecord, placementRemoteId: string): BackupRecord => ({
  remote_id: row.remote_id,
  internship_remote_id: placementRemoteId,
  date: row.date,
  time_in: row.time_in,
  time_out: row.time_out,
  am_time_in: row.am_time_in,
  am_time_out: row.am_time_out,
  pm_time_in: row.pm_time_in,
  pm_time_out: row.pm_time_out,
  break_minutes: row.break_minutes,
  total_minutes: row.total_minutes,
  total_hours: roundHours(row.total_minutes),
  notes: row.notes,
  created_at: row.created_at,
});

const backupProfile = (user: User): BackupProfile => ({
  full_name: user.full_name,
  username: user.username ?? null,
  email: user.email,
  student_id: user.student_id,
  course: user.course,
  year_level: user.year_level,
  block: user.block,
});

/** Reads every visible placement and day for one signed-in profile. */
export const buildBackup = async (userId: number): Promise<BackupFile> => {
  const db = await getDatabase();
  const user = await queries.getUserById(db, userId);
  if (!user) throw new Error('This profile is no longer available on this device.');

  const placements = (await queries.listInternshipsForSync(db, userId)).filter(
    (row) => !row.deleted_at,
  );
  const placementRemoteIds = new Map(
    placements.map((row) => [row.id, row.remote_id] as const),
  );
  const records = (await queries.listTimeRecordsForSync(db, userId)).filter(
    (row) => !row.deleted_at && placementRemoteIds.has(row.internship_id),
  );

  return {
    app: BACKUP_APP,
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    profile: backupProfile(user),
    internships: placements.map(visiblePlacement),
    records: records.map((row) => visibleRecord(row, placementRemoteIds.get(row.internship_id)!)),
  };
};

/**
 * Validates a file before the student confirms it.
 *
 * The errors are written for the picker dialog, not for a log: telling someone
 * "invalid JSON" after they chose a PDF is more useful than a Zod path.
 */
export const parseBackupText = (text: string): ParsedBackup => {
  if (text.length > MAX_BACKUP_BYTES) {
    throw new Error('That backup file is too large to restore.');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON. Choose an InternTrack backup file.');
  }

  const parsed = backupSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('That file is not an InternTrack backup this version can read.');
  }
  return parsed.data;
};

export interface RestoreResult {
  internshipsAdded: number;
  recordsAdded: number;
  recordsSkipped: number;
  recordsUnmatched: number;
}

/**
 * Adds the backup's missing placements and days to the current profile.
 *
 * Every insert receives the backup's cloud UUID and a fresh outbox entry. A
 * day is skipped when its UUID is already known, or when the same placement,
 * day, and start time is already on screen — the local equivalent of the rule
 * the record form enforces.
 */
export const restoreBackup = async (
  userId: number,
  backup: ParsedBackup,
): Promise<RestoreResult> => {
  const db = await getDatabase();
  const user = await queries.getUserById(db, userId);
  if (!user) throw new Error('This profile is no longer available on this device.');

  if (
    backup.profile?.email &&
    normalizeEmail(backup.profile.email) !== normalizeEmail(user.email)
  ) {
    throw new Error(
      `This backup was saved for ${backup.profile.email}. ` +
        'Sign in with that account before restoring it.',
    );
  }

  let placementsAdded = 0;
  let recordsAdded = 0;
  let recordsSkipped = 0;
  let recordsUnmatched = 0;

  await withDatabaseTransaction(async (txn) => {
    const placementLocalIds = new Map<string, number>();
    let hasActive = Boolean(await queries.getActiveInternship(txn, userId));

    for (const placement of backup.internships) {
      const existing = await queries.getInternshipByRemoteId(txn, placement.remote_id);
      if (existing) {
        if (existing.user_id !== userId) {
          throw new Error('This backup contains a placement owned by another profile.');
        }
        placementLocalIds.set(placement.remote_id, existing.id);
        continue;
      }

      const keepActive = placement.is_active && !hasActive;
      const id = await queries.insertBackupInternship(txn, userId, {
        ...placement,
        // Never create a second active placement. If this device already has
        // one, the imported placement is kept as history instead.
        is_active: keepActive,
      });
      if (keepActive) hasActive = true;
      placementLocalIds.set(placement.remote_id, id);
      placementsAdded += 1;
      await queries.enqueueSyncMutation(txn, {
        userId,
        entityType: 'internship',
        entityLocalId: id,
        entityRemoteId: placement.remote_id,
        expectedVersion: 0,
      });
    }

    for (const record of backup.records) {
      const internshipId = placementLocalIds.get(record.internship_remote_id);
      if (!internshipId) {
        recordsUnmatched += 1;
        continue;
      }

      const placement = await queries.getInternshipByIdForSync(txn, internshipId);
      if (!placement || placement.deleted_at) {
        recordsSkipped += 1;
        continue;
      }

      if (await queries.getTimeRecordByRemoteId(txn, record.remote_id)) {
        recordsSkipped += 1;
        continue;
      }

      const sameStart = await queries.findActiveTimeRecordByStart(
        txn,
        internshipId,
        record.date,
        record.time_in,
      );
      if (sameStart) {
        recordsSkipped += 1;
        continue;
      }

      const id = await queries.insertBackupTimeRecord(txn, internshipId, {
        ...record,
        total_hours: roundHours(record.total_minutes),
        created_at: record.created_at ?? null,
      });
      recordsAdded += 1;
      await queries.enqueueSyncMutation(txn, {
        userId,
        entityType: 'time_record',
        entityLocalId: id,
        entityRemoteId: record.remote_id,
        expectedVersion: 0,
      });
    }
  });

  if (placementsAdded > 0 || recordsAdded > 0) requestSync(userId);

  return {
    internshipsAdded: placementsAdded,
    recordsAdded,
    recordsSkipped,
    recordsUnmatched,
  };
};

const fileStamp = (date: Date): string => {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
};

export interface SaveBackupResult {
  status: 'saved' | 'cancelled';
  fileName?: string;
  recordCount?: number;
}

/**
 * Builds the file and hands it to Android's folder picker (SAF) or iOS's share
 * sheet. Nothing is written to a hidden app directory on Android, so the file
 * survives clearing app storage and can be copied to a computer.
 */
export const saveBackupFile = async (userId: number): Promise<SaveBackupResult> => {
  const backup = await buildBackup(userId);
  const fileName = `interntrack-backup-${fileStamp(new Date())}.json`;
  const contents = JSON.stringify(backup, null, 2);

  if (Platform.OS === 'android') {
    const FileSystem = await import('expo-file-system/legacy');
    const permission =
      await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!permission.granted) return { status: 'cancelled' };

    const uri = await FileSystem.StorageAccessFramework.createFileAsync(
      permission.directoryUri,
      fileName,
      'application/json',
    );
    await FileSystem.StorageAccessFramework.writeAsStringAsync(uri, contents, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    return { status: 'saved', fileName, recordCount: backup.records.length };
  }

  if (Platform.OS === 'ios') {
    const FileSystem = await import('expo-file-system/legacy');
    const Sharing = await import('expo-sharing');
    if (!FileSystem.cacheDirectory) throw new Error('This device has no writable storage.');
    const uri = `${FileSystem.cacheDirectory}${fileName}`;
    await FileSystem.writeAsStringAsync(uri, contents, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    try {
      if (!(await Sharing.isAvailableAsync())) {
        throw new Error('Saving a backup file is not available on this device.');
      }
      await Sharing.shareAsync(uri, {
        mimeType: 'application/json',
        dialogTitle: 'Save InternTrack backup',
        UTI: 'public.json',
      });
    } finally {
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
    }
    return { status: 'saved', fileName, recordCount: backup.records.length };
  }

  throw new Error('Backup files are available on Android and iOS.');
};

export interface PickedBackup {
  status: 'ready';
  fileName: string;
  backup: ParsedBackup;
}

export const pickBackupFile = async (): Promise<PickedBackup | { status: 'cancelled' }> => {
  const DocumentPicker = await import('expo-document-picker');
  const picked = await DocumentPicker.getDocumentAsync({
    type: ['application/json', 'text/plain', 'application/octet-stream'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (picked.canceled) return { status: 'cancelled' };

  const asset = picked.assets[0];
  if (!asset) return { status: 'cancelled' };
  if (asset.size && asset.size > MAX_BACKUP_BYTES) {
    throw new Error('That backup file is too large to restore.');
  }

  const FileSystem = await import('expo-file-system/legacy');
  const text = await FileSystem.readAsStringAsync(asset.uri, {
    encoding: FileSystem.EncodingType.UTF8,
  });
  return { status: 'ready', fileName: asset.name, backup: parseBackupText(text) };
};
