/**
 * Every SQL statement in the app lives here.
 *
 * Always bind parameters with `?`. Never interpolate user input into a query
 * string — the `notes` field is free text and reaches the database on every
 * insert. See vault note `Security` -> "SQL Injection".
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import type {
  Internship,
  LoginAttemptState,
  NewInternship,
  NewTimeRecord,
  NewUser,
  SyncConflict,
  SyncConflictResolution,
  SyncEntity,
  SyncOperation,
  SyncQueueItem,
  SyncState,
  TimeRecord,
  TimeRecordFilter,
  User,
} from '@/types';

// ── users ────────────────────────────────────────────────────────────────

export const insertUser = async (db: SQLiteDatabase, u: NewUser): Promise<number> => {
  const result = await db.runAsync(
    `INSERT INTO users (full_name, email, password_hash, student_id, course, year_level, block)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    u.full_name,
    u.email,
    u.password_hash,
    u.student_id ?? null,
    u.course ?? null,
    u.year_level ?? null,
    u.block ?? null,
  );
  return result.lastInsertRowId;
};

export const getUserById = (db: SQLiteDatabase, id: number) =>
  db.getFirstAsync<User>('SELECT * FROM users WHERE id = ?', [id]);

export const getUserByEmail = (db: SQLiteDatabase, email: string) =>
  db.getFirstAsync<User>('SELECT * FROM users WHERE email = ?', [email]);

export const getUserByAuthUserId = (db: SQLiteDatabase, authUserId: string) =>
  db.getFirstAsync<User>('SELECT * FROM users WHERE auth_user_id = ?', [authUserId]);

export interface AuthenticatedUserCache {
  auth_user_id: string;
  full_name: string;
  username?: string | null;
  email: string;
  student_id: string | null;
  course: string | null;
  year_level: string | null;
  block: string | null;
  created_at: string;
  updated_at: string;
  cloud_version: number;
  server_updated_at: string;
}

/**
 * Creates the SQLite cache for a profile that originated in Supabase.
 *
 * `password_hash` remains NOT NULL for compatibility with pre-cloud installs,
 * but new cloud accounts never authenticate against it and store an empty
 * sentinel instead of a second password verifier.
 */
export const insertAuthenticatedUser = async (
  db: SQLiteDatabase,
  user: AuthenticatedUserCache,
): Promise<number> => {
  const result = await db.runAsync(
    `INSERT INTO users (
       full_name, username, email, password_hash, student_id, course, year_level, block,
       created_at, updated_at, auth_user_id, cloud_version, server_updated_at,
       local_updated_at, sync_status
     ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'synced')`,
     user.full_name,
     user.username ?? null,
    user.email,
    user.student_id,
    user.course,
    user.year_level,
    user.block,
    user.created_at,
    user.updated_at,
    user.auth_user_id,
    user.cloud_version,
    user.server_updated_at,
  );
  return result.lastInsertRowId;
};

export interface PendingAuthClaim {
  user_id: number;
  email: string;
  created_at: string;
  expires_at: string;
}

/** Records a 24-hour proof that the legacy password was verified on this device. */
export const savePendingAuthClaim = (db: SQLiteDatabase, userId: number, email: string) =>
  db.runAsync(
    `INSERT INTO pending_auth_claims (user_id, email, expires_at)
       VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day'))
     ON CONFLICT(user_id) DO UPDATE SET
       email = excluded.email,
       created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       expires_at = excluded.expires_at`,
    userId,
    email,
  );

export const getPendingAuthClaimByEmail = (db: SQLiteDatabase, email: string) =>
  db.getFirstAsync<PendingAuthClaim>(
    `SELECT user_id, email, created_at, expires_at
       FROM pending_auth_claims
      WHERE email = ?
        AND julianday(expires_at) > julianday('now')`,
    [email],
  );

export const deletePendingAuthClaim = (db: SQLiteDatabase, userId: number) =>
  db.runAsync('DELETE FROM pending_auth_claims WHERE user_id = ?', [userId]);

export const deleteExpiredAuthClaims = (db: SQLiteDatabase) =>
  db.runAsync(
    `DELETE FROM pending_auth_claims
      WHERE julianday(expires_at) <= julianday('now')`,
  );

/**
 * Permanently binds one legacy row to one Supabase Auth UUID.
 *
 * The v6 trigger prevents changing an existing binding, and its unique index
 * prevents one Auth identity from owning two local profiles. The guarded update
 * keeps this safe when two auth events race.
 */
export const linkUserToAuth = (
  db: SQLiteDatabase,
  userId: number,
  authUserId: string,
  email: string,
) =>
  db.runAsync(
    `UPDATE users
        SET auth_user_id = ?,
            password_hash = '',
            updated_at = datetime('now'),
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ?
        AND email = ?
        AND auth_user_id IS NULL`,
    authUserId,
    userId,
    email,
  );

export const updateUserProfile = (
  db: SQLiteDatabase,
  id: number,
  fields: {
    full_name: string;
    username?: string | null;
    student_id: string | null;
    course: string | null;
    year_level: string | null;
    block: string | null;
  },
) =>
  db.runAsync(
    `UPDATE users
        SET full_name = ?, username = CASE WHEN ? THEN ? ELSE username END,
            student_id = ?, course = ?, year_level = ?, block = ?,
            updated_at = datetime('now'),
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            sync_status = 'pending',
            sync_error = NULL
      WHERE id = ?`,
     fields.full_name,
     Number(fields.username !== undefined),
     fields.username ?? null,
    fields.student_id,
    fields.course,
    fields.year_level,
    fields.block,
    id,
  );

/** Used on login to upgrade a hash created with fewer KDF iterations. */
export const updateUserPasswordHash = (db: SQLiteDatabase, id: number, hash: string) =>
  db.runAsync(
    `UPDATE users
        SET password_hash = ?,
            updated_at = datetime('now'),
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ?`,
    [hash, id],
  );

/**
 * Records which file holds the student's picture, or clears it with `null`.
 *
 * Separate from `updateUserProfile` on purpose. That call rewrites every profile
 * field from a form's values, so folding the avatar into it would mean a picture
 * change silently had to be threaded through the same React Hook Form that owns
 * the name — and a student removing their picture would then have to save the
 * whole form to make it stick. One column, one statement, one caller.
 */
export const updateUserAvatar = (db: SQLiteDatabase, id: number, path: string | null) =>
  db.runAsync(
    `UPDATE users
        SET avatar_path = ?,
            updated_at = datetime('now'),
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            sync_status = 'pending',
            sync_error = NULL
      WHERE id = ?`,
    path,
    id,
  );

export const deleteUser = (db: SQLiteDatabase, id: number) =>
  db.runAsync('DELETE FROM users WHERE id = ?', [id]);

// ── auth attempts ─────────────────────────────────────────────────────────

/**
 * The single counter row, created on first use.
 *
 * Seeding here rather than in the migration keeps one place responsible for the
 * row existing. The fallback is unreachable in practice —
 * `INSERT OR IGNORE` then `SELECT` on `id = 1` cannot miss — but the declared
 * return type has to be honest, and a student staring at "Incorrect email or
 * password" forever is a worse outcome than a silently fresh counter.
 */
export const getAuthAttemptState = async (db: SQLiteDatabase): Promise<LoginAttemptState> => {
  await db.runAsync('INSERT OR IGNORE INTO auth_attempts (id) VALUES (1)');

  const row = await db.getFirstAsync<LoginAttemptState>(
    'SELECT failed_count, last_failure_at, locked_until FROM auth_attempts WHERE id = 1',
  );

  return row ?? { failed_count: 0, last_failure_at: null, locked_until: null };
};

/**
 * Records one failure, and arms the lockout when `lockoutSeconds` is non-zero.
 *
 * The duration is an argument rather than computed here, because the backoff
 * curve lives in `utils/rateLimiter` and `database/` must not import from
 * `utils/` (vault note `Architecture` -> "Layering Rules"). Both values are
 * bound; nothing is interpolated.
 *
 * An upsert, not a bare `UPDATE`. An `UPDATE` against a missing row matches
 * zero rows and still reports success, so the counter would silently never move
 * and the feature would look like it worked while permitting unlimited attempts.
 * `WHERE ? > 0` also means a negative duration can never build a malformed
 * modifier string.
 */
export const recordFailedAttempt = (db: SQLiteDatabase, lockoutSeconds: number) =>
  db.runAsync(
    `INSERT INTO auth_attempts (id, failed_count, last_failure_at, locked_until)
       VALUES (1, 1,
               strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
               CASE WHEN ? > 0
                 THEN strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '+' || ? || ' seconds')
                 ELSE NULL END)
     ON CONFLICT(id) DO UPDATE SET
       failed_count    = auth_attempts.failed_count + 1,
       last_failure_at = excluded.last_failure_at,
       locked_until    = excluded.locked_until`,
    lockoutSeconds,
    lockoutSeconds,
  );

/** Resets the counter after a successful login. Total: works with no row present. */
export const clearAuthAttempts = (db: SQLiteDatabase) =>
  db.runAsync(
    `INSERT INTO auth_attempts (id, failed_count, last_failure_at, locked_until)
       VALUES (1, 0, NULL, NULL)
     ON CONFLICT(id) DO UPDATE SET
       failed_count = 0,
       last_failure_at = NULL,
       locked_until = NULL`,
  );

// ── internships ──────────────────────────────────────────────────────────

export const insertInternship = async (
  db: SQLiteDatabase,
  i: NewInternship,
): Promise<number> => {
  const result = await db.runAsync(
    `INSERT INTO internships (user_id, company_name, position, required_hours, start_date, end_date)
     VALUES (?, ?, ?, ?, ?, ?)`,
    i.user_id,
    i.company_name,
    i.position,
    i.required_hours,
    i.start_date,
    i.end_date ?? null,
  );
  return result.lastInsertRowId;
};

/**
 * Inserts a placement read from a backup file.
 *
 * The UUID is preserved so a later cloud pull recognizes the same row instead
 * of creating a second copy. `cloud_version = 0` marks it as never acknowledged
 * on this device; the outbox uploads it, and a `23505` means the cloud already
 * has it.
 */
export interface BackupInternshipInput {
  remote_id: string;
  company_name: string;
  position: string;
  required_hours: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
}

export const insertBackupInternship = async (
  db: SQLiteDatabase,
  userId: number,
  row: BackupInternshipInput,
): Promise<number> => {
  const result = await db.runAsync(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, end_date,
       is_active, remote_id, cloud_version, local_updated_at, sync_status
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'pending')`,
    userId,
    row.company_name,
    row.position,
    row.required_hours,
    row.start_date,
    row.end_date,
    row.is_active ? 1 : 0,
    row.remote_id,
  );
  return result.lastInsertRowId;
};

export const getActiveInternship = (db: SQLiteDatabase, userId: number) =>
  db.getFirstAsync<Internship>(
    `SELECT * FROM internships
      WHERE user_id = ? AND is_active = 1 AND deleted_at IS NULL
      LIMIT 1`,
    [userId],
  );

export const listInternships = (db: SQLiteDatabase, userId: number) =>
  db.getAllAsync<Internship>(
    `SELECT * FROM internships
      WHERE user_id = ? AND deleted_at IS NULL
      ORDER BY is_active DESC, start_date DESC`,
    [userId],
  );

export const getInternshipByIdForSync = (db: SQLiteDatabase, id: number) =>
  db.getFirstAsync<Internship>('SELECT * FROM internships WHERE id = ?', [id]);

export const getInternshipByRemoteId = (db: SQLiteDatabase, remoteId: string) =>
  db.getFirstAsync<Internship>('SELECT * FROM internships WHERE remote_id = ?', [remoteId]);

export const listInternshipsForSync = (db: SQLiteDatabase, userId: number) =>
  db.getAllAsync<Internship>(
    'SELECT * FROM internships WHERE user_id = ? ORDER BY id',
    [userId],
  );

/** Archive previous placements so only one is ever active. */
export const archiveOtherInternships = (db: SQLiteDatabase, userId: number) =>
  db.runAsync(
    `UPDATE internships
        SET is_active = 0,
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            sync_status = 'pending',
            sync_error = NULL
      WHERE user_id = ? AND is_active = 1 AND deleted_at IS NULL`,
    [userId],
  );

export const updateInternship = (
  db: SQLiteDatabase,
  id: number,
  fields: {
    company_name: string;
    position: string;
    required_hours: number;
    start_date: string;
    end_date: string | null;
  },
) =>
  db.runAsync(
    `UPDATE internships
        SET company_name = ?, position = ?, required_hours = ?,
            start_date = ?, end_date = ?,
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            sync_status = 'pending',
            sync_error = NULL
      WHERE id = ? AND deleted_at IS NULL`,
    fields.company_name,
    fields.position,
    fields.required_hours,
    fields.start_date,
    fields.end_date,
    id,
  );

export const deleteInternship = (db: SQLiteDatabase, id: number, deletedAt: string) =>
  db.runAsync(
    `UPDATE internships
        SET is_active = 0,
            deleted_at = ?,
            local_updated_at = ?,
            sync_status = 'pending',
            sync_error = NULL
      WHERE id = ? AND deleted_at IS NULL`,
    deletedAt,
    deletedAt,
    id,
  );

// ── time records ─────────────────────────────────────────────────────────

export const insertTimeRecord = async (
  db: SQLiteDatabase,
  r: NewTimeRecord,
): Promise<number> => {
  const result = await db.runAsync(
    `INSERT INTO time_records
       (internship_id, date, time_in, time_out,
        am_time_in, am_time_out, pm_time_in, pm_time_out,
        break_minutes, total_minutes, total_hours, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.internship_id,
    r.date,
    r.time_in,
    r.time_out,
    r.am_time_in,
    r.am_time_out,
    r.pm_time_in,
    r.pm_time_out,
    r.break_minutes,
    r.total_minutes,
    r.total_hours,
    r.notes ?? null,
  );
  return result.lastInsertRowId;
};

/**
 * Inserts a worked day read from a backup file, keeping its cloud UUID and
 * original creation time so duplicate collapsing still prefers the true older
 * copy after a restore.
 */
export interface BackupTimeRecordInput {
  remote_id: string;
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
  created_at: string | null;
}

export const insertBackupTimeRecord = async (
  db: SQLiteDatabase,
  internshipId: number,
  row: BackupTimeRecordInput,
): Promise<number> => {
  const result = await db.runAsync(
    `INSERT INTO time_records (
       internship_id, date, time_in, time_out, am_time_in, am_time_out,
       pm_time_in, pm_time_out, break_minutes, total_minutes, total_hours,
       notes, remote_id, cloud_version, local_updated_at, sync_status, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'pending',
               COALESCE(?,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))`,
    internshipId,
    row.date,
    row.time_in,
    row.time_out,
    row.am_time_in,
    row.am_time_out,
    row.pm_time_in,
    row.pm_time_out,
    row.break_minutes,
    row.total_minutes,
    row.total_hours,
    row.notes,
    row.remote_id,
    row.created_at,
  );
  return result.lastInsertRowId;
};

export const getTimeRecordById = (db: SQLiteDatabase, id: number) =>
  db.getFirstAsync<TimeRecord>(
    'SELECT * FROM time_records WHERE id = ? AND deleted_at IS NULL',
    [id],
  );

export const getTimeRecordByIdForSync = (db: SQLiteDatabase, id: number) =>
  db.getFirstAsync<TimeRecord>('SELECT * FROM time_records WHERE id = ?', [id]);

export const getTimeRecordByRemoteId = (db: SQLiteDatabase, remoteId: string) =>
  db.getFirstAsync<TimeRecord>('SELECT * FROM time_records WHERE remote_id = ?', [remoteId]);

/** The active row that already occupies a day's start time, if any. */
export const findActiveTimeRecordByStart = (
  db: SQLiteDatabase,
  internshipId: number,
  date: string,
  timeIn: string,
  excludeId: number | null = null,
) =>
  db.getFirstAsync<TimeRecord>(
    `SELECT * FROM time_records
      WHERE internship_id = ?
        AND date = ?
        AND time_in = ?
        AND deleted_at IS NULL
        AND id != ?
      LIMIT 1`,
    internshipId,
    date,
    timeIn,
    excludeId ?? -1,
  );

/**
 * Rows that are safe to collapse: acknowledged, still visible, and not waiting
 * on an edit of their own.
 *
 * A queued row is deliberately excluded. Its local content is newer than the
 * cloud copy, and soft-deleting it between the edit and the upload would turn a
 * correction into a deletion.
 */
export const listSyncedTimeRecordsForDedupe = (db: SQLiteDatabase, userId: number) =>
  db.getAllAsync<TimeRecord>(
    `SELECT time_records.*
       FROM time_records
       JOIN internships ON internships.id = time_records.internship_id
      WHERE internships.user_id = ?
        AND time_records.deleted_at IS NULL
        AND time_records.sync_status = 'synced'
        AND time_records.remote_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
            FROM sync_queue
           WHERE sync_queue.entity_type = 'time_record'
             AND sync_queue.entity_local_id = time_records.id
        )
      ORDER BY time_records.created_at ASC, time_records.id ASC`,
    [userId],
  );

export const listTimeRecordsForSync = (db: SQLiteDatabase, userId: number) =>
  db.getAllAsync<TimeRecord>(
    `SELECT time_records.*
       FROM time_records
       JOIN internships ON internships.id = time_records.internship_id
      WHERE internships.user_id = ?
      ORDER BY time_records.id`,
    [userId],
  );

export const listTimeRecordsByInternshipForSync = (
  db: SQLiteDatabase,
  internshipId: number,
) =>
  db.getAllAsync<TimeRecord>(
    'SELECT * FROM time_records WHERE internship_id = ? ORDER BY id',
    [internshipId],
  );

export const listTimeRecords = (db: SQLiteDatabase, internshipId: number) =>
  db.getAllAsync<TimeRecord>(
    `SELECT * FROM time_records
      WHERE internship_id = ? AND deleted_at IS NULL
      ORDER BY date DESC, time_in DESC`,
    [internshipId],
  );

/**
 * Escape a user-supplied substring so `LIKE` treats it literally.
 *
 * `%` and `_` are `LIKE` wildcards, so a student searching for "50%" or
 * "a_b" would otherwise match every record. `\` is declared as the escape
 * character by the `ESCAPE` clause below, so it has to be doubled first — and
 * doing it in this order is what stops the backslash we just added from being
 * escaped a second time.
 */
const escapeLikePattern = (raw: string): string => raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/**
 * The records listing with optional bounds and a note search.
 *
 * Built by appending to a clause list rather than interpolating, so the only
 * thing that ever reaches SQL is a fixed string the caller cannot influence —
 * the values are always bound. The same ordering as `listTimeRecords` is
 * repeated here deliberately: two orderings would let a filtered list and the
 * unfiltered one disagree about which entry is newest.
 */
export const filterTimeRecords = (
  db: SQLiteDatabase,
  internshipId: number,
  filter: TimeRecordFilter,
) => {
  const clauses = ['internship_id = ?', 'deleted_at IS NULL'];
  const params: (string | number)[] = [internshipId];

  if (filter.from) {
    clauses.push('date >= ?');
    params.push(filter.from);
  }

  if (filter.to) {
    clauses.push('date <= ?');
    params.push(filter.to);
  }

  if (filter.search) {
    // SQLite's LIKE is already case-insensitive for ASCII, which is what a
    // student expects. `notes IS NULL` rows drop out, which is correct: they
    // cannot contain the text being searched for.
    clauses.push("notes LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLikePattern(filter.search)}%`);
  }

  return db.getAllAsync<TimeRecord>(
    `SELECT * FROM time_records WHERE ${clauses.join(' AND ')} ORDER BY date DESC, time_in DESC`,
    params,
  );
};

export const updateTimeRecord = (
  db: SQLiteDatabase,
  id: number,
  fields: {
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
  },
) =>
  db.runAsync(
    `UPDATE time_records
        SET date = ?, time_in = ?, time_out = ?,
            am_time_in = ?, am_time_out = ?, pm_time_in = ?, pm_time_out = ?,
            break_minutes = ?, total_minutes = ?, total_hours = ?, notes = ?,
            local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            sync_status = 'pending',
            sync_error = NULL
      WHERE id = ? AND deleted_at IS NULL`,
    fields.date,
    fields.time_in,
    fields.time_out,
    fields.am_time_in,
    fields.am_time_out,
    fields.pm_time_in,
    fields.pm_time_out,
    fields.break_minutes,
    fields.total_minutes,
    fields.total_hours,
    fields.notes,
    id,
  );

export const deleteTimeRecord = (db: SQLiteDatabase, id: number, deletedAt: string) =>
  db.runAsync(
    `UPDATE time_records
        SET deleted_at = ?,
            local_updated_at = ?,
            sync_status = 'pending',
            sync_error = NULL
      WHERE id = ? AND deleted_at IS NULL`,
    deletedAt,
    deletedAt,
    id,
  );

/**
 * Total worked minutes and day count for an internship.
 *
 * Sums `total_minutes`, never `total_hours` — summing decimals accumulates
 * float error and the printed total stops matching the on-screen total.
 */
export const getHoursTotals = (db: SQLiteDatabase, internshipId: number) =>
  db.getFirstAsync<{ total_minutes: number; day_count: number }>(
    `SELECT COALESCE(SUM(total_minutes), 0) AS total_minutes,
            COUNT(*)                        AS day_count
       FROM time_records
       WHERE internship_id = ? AND deleted_at IS NULL`,
    [internshipId],
  );

/** Minutes worked per day, newest first. */
export const getDailyTotals = (db: SQLiteDatabase, internshipId: number) =>
  db.getAllAsync<{ date: string; total_minutes: number }>(
    `SELECT date, SUM(total_minutes) AS total_minutes
       FROM time_records
       WHERE internship_id = ? AND deleted_at IS NULL
      GROUP BY date
      ORDER BY date DESC`,
    [internshipId],
  );

/**
 * **The TMC form's data source.** Every attendance record in one month.
 *
 * A statement of its own rather than a `filterTimeRecords` call, because this
 * query is the difference between a form full of rows and a blank one that
 * still looks valid — the failure is invisible, because a month with nothing
 * logged and a month that was queried wrongly print identically. Giving the
 * export its own statement means it cannot be broken by an edit to a filter
 * meant for a list screen, and it makes the bounds reviewable in one place:
 *
 *   from = `YYYY-MM-01`   (inclusive)
 *   to   = `YYYY-MM-<last day of that month>`   (inclusive)
 *
 * Both bounds are computed by `utils/dateFormatter` and passed in. The month
 * length is real calendar arithmetic — 30 for September, 31 for October, 29 for
 * a leap February — never a hardcoded 31, which is what would silently drop the
 * last day of every 30-day month. → [[PDF Export#Month Selection]]
 *
 * `date` is ISO text, so the comparison is lexicographic and no date parsing
 * happens in SQL. Ordering is `date ASC, time_in ASC`: ascending because a time
 * sheet is read top to bottom, and the template re-groups by day regardless.
 */
export const listMonthRecords = (
  db: SQLiteDatabase,
  internshipId: number,
  fromIso: string,
  toIso: string,
) =>
  db.getAllAsync<TimeRecord>(
    `SELECT * FROM time_records
      WHERE internship_id = ?
        AND deleted_at IS NULL
        AND date >= ?
        AND date <= ?
      ORDER BY date ASC, time_in ASC`,
    [internshipId, fromIso, toIso],
  );

/**
 * Every month in the placement that has at least one record, with its totals.
 *
 * Backs the export screen's "which months actually have data" list. That list
 * exists because of the exact bug this feature set fixes: a student whose
 * records are all in September, asking for October, got a blank sheet and no
 * indication that September was the month they wanted. The screen can now name
 * the months instead of leaving the student to step through the arrows.
 *
 * `substr(date, 1, 7)` on an ISO date yields `YYYY-MM` with no parsing, which
 * is why this can be a `GROUP BY` at all. `COUNT(DISTINCT date)` is the number
 * of *days*, not rows, so a split day counts once — matching the form, which
 * prints one numbered row per day.
 */
export const listMonthsWithRecords = (db: SQLiteDatabase, internshipId: number) =>
  db.getAllAsync<{ month: string; total_minutes: number; day_count: number }>(
    `SELECT substr(date, 1, 7)              AS month,
            COALESCE(SUM(total_minutes), 0) AS total_minutes,
            COUNT(DISTINCT date)            AS day_count
       FROM time_records
      WHERE internship_id = ?
        AND deleted_at IS NULL
      GROUP BY month
      ORDER BY month ASC`,
    [internshipId],
  );

/** Worked minutes and distinct days for one month, or zeros when it is empty. */
export const getMonthTotals = (db: SQLiteDatabase, internshipId: number, fromIso: string, toIso: string) =>
  db.getFirstAsync<{ total_minutes: number; day_count: number }>(
    `SELECT COALESCE(SUM(total_minutes), 0) AS total_minutes,
            COUNT(DISTINCT date)            AS day_count
       FROM time_records
       WHERE internship_id = ?
         AND deleted_at IS NULL
         AND date >= ?
        AND date <= ?`,
    [internshipId, fromIso, toIso],
  );

// ── offline synchronization storage ──────────────────────────────────────

interface EnqueueSyncMutationInput {
  userId: number;
  entityType: SyncEntity;
  entityLocalId: number;
  entityRemoteId: string | null;
  operation?: SyncOperation;
  expectedVersion?: number;
}

/**
 * Adds one mutation to the durable outbox, coalescing repeated edits to a row.
 *
 * Payloads are intentionally not copied into the queue. The sync worker reads
 * the latest local row immediately before upload, so five offline edits produce
 * one upload and stale profile or attendance data is never sent first.
 */
export const enqueueSyncMutation = (
  db: SQLiteDatabase,
  input: EnqueueSyncMutationInput,
) =>
  db.runAsync(
    `INSERT INTO sync_queue (
       user_id, entity_type, entity_local_id, entity_remote_id,
       operation, expected_version
     )
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, entity_type, entity_local_id) DO UPDATE SET
       entity_remote_id = excluded.entity_remote_id,
       operation = excluded.operation,
       expected_version = excluded.expected_version,
       attempt_count = 0,
       next_attempt_at = NULL,
       last_error = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    input.userId,
    input.entityType,
    input.entityLocalId,
    input.entityRemoteId,
    input.operation ?? 'upsert',
    input.expectedVersion ?? 0,
  );

/**
 * Returns retryable work in referential order. Deletes reverse that order so a
 * child tombstone reaches the cloud before its parent internship tombstone.
 */
export const listReadySyncMutations = (
  db: SQLiteDatabase,
  userId: number,
  now: string,
  limit = 50,
  ignoreBackoff = false,
) =>
  db.getAllAsync<SyncQueueItem>(
    `SELECT *
       FROM sync_queue
      WHERE user_id = ?
        AND (? = 1 OR next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY
        CASE
          WHEN operation = 'delete' THEN
            CASE
              -- A never-uploaded tombstone must still be inserted in parent
              -- order so its cloud foreign keys exist.
              WHEN expected_version = 0 THEN
                CASE entity_type
                  WHEN 'profile' THEN 1
                  WHEN 'internship' THEN 2
                  WHEN 'time_record' THEN 3
                  WHEN 'avatar' THEN 4
                END
              ELSE
                CASE entity_type
                  WHEN 'time_record' THEN 0
                  WHEN 'internship' THEN 1
                  WHEN 'profile' THEN 2
                  WHEN 'avatar' THEN 4
                END
            END
          ELSE
            CASE entity_type
              WHEN 'profile' THEN 0
              WHEN 'internship' THEN 1
              WHEN 'time_record' THEN 2
              WHEN 'avatar' THEN 3
            END
        END,
        id
      LIMIT ?`,
    userId,
    ignoreBackoff ? 1 : 0,
    now,
    limit,
  );

export const completeSyncMutation = (db: SQLiteDatabase, id: number, userId: number) =>
  db.runAsync('DELETE FROM sync_queue WHERE id = ? AND user_id = ?', id, userId);

export const failSyncMutation = (
  db: SQLiteDatabase,
  id: number,
  userId: number,
  error: string,
  nextAttemptAt: string,
) =>
  db.runAsync(
    `UPDATE sync_queue
        SET attempt_count = attempt_count + 1,
            next_attempt_at = ?,
            last_error = substr(?, 1, 500),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND user_id = ?`,
    nextAttemptAt,
    error,
    id,
    userId,
  );

export const countPendingSyncMutations = async (
  db: SQLiteDatabase,
  userId: number,
): Promise<number> =>
  (
    await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) AS count FROM sync_queue WHERE user_id = ?',
      [userId],
    )
  )?.count ?? 0;

export const getPendingSyncError = async (
  db: SQLiteDatabase,
  userId: number,
): Promise<string | null> =>
  (
    await db.getFirstAsync<{ last_error: string }>(
      `SELECT last_error FROM sync_queue
        WHERE user_id = ? AND last_error IS NOT NULL
        ORDER BY updated_at DESC, id DESC LIMIT 1`,
      [userId],
    )
  )?.last_error ?? null;

/**
 * Active days the cloud has not acknowledged.
 *
 * `countPendingSyncMutations` counts every outbox row, including the profile and
 * avatar. Those can fail for reasons that do not touch attendance, so a student
 * asking "is it safe to uninstall?" needs this number separately.
 */
export const countUnsyncedTimeRecords = async (
  db: SQLiteDatabase,
  userId: number,
): Promise<number> =>
  (
    await db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) AS count
         FROM time_records
         JOIN internships ON internships.id = time_records.internship_id
        WHERE internships.user_id = ?
          AND time_records.deleted_at IS NULL
          AND time_records.sync_status != 'synced'`,
      [userId],
    )
  )?.count ?? 0;

export const getSyncState = (
  db: SQLiteDatabase,
  userId: number,
  entityType: SyncEntity,
) =>
  db.getFirstAsync<SyncState>(
    'SELECT * FROM sync_state WHERE user_id = ? AND entity_type = ?',
    userId,
    entityType,
  );

export const getDatabaseSchemaVersion = async (db: SQLiteDatabase): Promise<number> =>
  (
    await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version')
  )?.user_version ?? 0;

export const markSyncStarted = (
  db: SQLiteDatabase,
  userId: number,
  entityType: SyncEntity,
  startedAt: string,
) =>
  db.runAsync(
    `INSERT INTO sync_state (user_id, entity_type, last_started_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, entity_type) DO UPDATE SET
       last_started_at = excluded.last_started_at`,
    userId,
    entityType,
    startedAt,
  );

export const completeSyncPull = (
  db: SQLiteDatabase,
  userId: number,
  entityType: SyncEntity,
  cursorUpdatedAt: string | null,
  cursorId: string | null,
  completedAt: string,
) =>
  db.runAsync(
    `INSERT INTO sync_state (
       user_id, entity_type, pull_cursor_updated_at, pull_cursor_id,
       last_started_at, last_completed_at
     )
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, entity_type) DO UPDATE SET
       pull_cursor_updated_at = CASE
         WHEN excluded.pull_cursor_updated_at IS NULL
           THEN sync_state.pull_cursor_updated_at
         ELSE excluded.pull_cursor_updated_at
       END,
       pull_cursor_id = CASE
         WHEN excluded.pull_cursor_updated_at IS NULL
           THEN sync_state.pull_cursor_id
         ELSE excluded.pull_cursor_id
       END,
       last_completed_at = excluded.last_completed_at,
       last_error = NULL,
       consecutive_failures = 0`,
    userId,
    entityType,
    cursorUpdatedAt,
    cursorId,
    completedAt,
    completedAt,
  );

export const failSyncPull = (
  db: SQLiteDatabase,
  userId: number,
  entityType: SyncEntity,
  error: string,
) =>
  db.runAsync(
    `INSERT INTO sync_state (
       user_id, entity_type, last_error, consecutive_failures
     )
     VALUES (?, ?, substr(?, 1, 500), 1)
     ON CONFLICT(user_id, entity_type) DO UPDATE SET
       last_error = excluded.last_error,
       consecutive_failures = sync_state.consecutive_failures + 1`,
    userId,
    entityType,
    error,
  );

interface RecordSyncConflictInput {
  userId: number;
  entityType: SyncEntity;
  entityLocalId: number;
  entityRemoteId: string | null;
  localPayload: string;
  remotePayload: string;
  remoteVersion: number;
}

/** Keeps one unresolved conflict per local row while retaining both snapshots. */
export const recordSyncConflict = (
  db: SQLiteDatabase,
  input: RecordSyncConflictInput,
) =>
  db.runAsync(
    `INSERT INTO sync_conflicts (
       user_id, entity_type, entity_local_id, entity_remote_id,
       local_payload, remote_payload, remote_version
     )
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, entity_type, entity_local_id)
       WHERE resolved_at IS NULL
     DO UPDATE SET
       entity_remote_id = excluded.entity_remote_id,
       local_payload = excluded.local_payload,
       remote_payload = excluded.remote_payload,
       remote_version = excluded.remote_version,
       detected_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    input.userId,
    input.entityType,
    input.entityLocalId,
    input.entityRemoteId,
    input.localPayload,
    input.remotePayload,
    input.remoteVersion,
  );

export const listOpenSyncConflicts = (db: SQLiteDatabase, userId: number) =>
  db.getAllAsync<SyncConflict>(
    `SELECT *
       FROM sync_conflicts
      WHERE user_id = ? AND resolved_at IS NULL
      ORDER BY detected_at DESC, id DESC`,
    [userId],
  );

export const getOpenSyncConflict = (db: SQLiteDatabase, id: number, userId: number) =>
  db.getFirstAsync<SyncConflict>(
    `SELECT *
       FROM sync_conflicts
      WHERE id = ? AND user_id = ? AND resolved_at IS NULL`,
    id,
    userId,
  );

export const resolveSyncConflict = (
  db: SQLiteDatabase,
  id: number,
  userId: number,
  resolution: SyncConflictResolution,
  resolvedAt: string,
) =>
  db.runAsync(
    `UPDATE sync_conflicts
        SET resolution = ?, resolved_at = ?
      WHERE id = ? AND user_id = ? AND resolved_at IS NULL`,
    resolution,
    resolvedAt,
    id,
    userId,
  );

export const getSyncQueueItem = (
  db: SQLiteDatabase,
  userId: number,
  entityType: SyncEntity,
  entityLocalId: number,
) =>
  db.getFirstAsync<SyncQueueItem>(
    `SELECT * FROM sync_queue
      WHERE user_id = ? AND entity_type = ? AND entity_local_id = ?`,
    userId,
    entityType,
    entityLocalId,
  );

export const markEntitySyncStatus = (
  db: SQLiteDatabase,
  entityType: Exclude<SyncEntity, 'avatar'>,
  localId: number,
  status: User['sync_status'],
  error: string | null,
) => {
  const table =
    entityType === 'profile'
      ? 'users'
      : entityType === 'internship'
        ? 'internships'
        : 'time_records';
  return db.runAsync(
    `UPDATE ${table} SET sync_status = ?, sync_error = ? WHERE id = ?`,
    status,
    error,
    localId,
  );
};

export const updateEntityCloudMetadata = (
  db: SQLiteDatabase,
  entityType: Exclude<SyncEntity, 'avatar'>,
  localId: number,
  version: number,
  serverUpdatedAt: string,
  status: User['sync_status'] = 'synced',
) => {
  const table =
    entityType === 'profile'
      ? 'users'
      : entityType === 'internship'
        ? 'internships'
        : 'time_records';
  return db.runAsync(
    `UPDATE ${table}
        SET cloud_version = ?,
            server_updated_at = ?,
            sync_status = ?,
            sync_error = NULL
      WHERE id = ?`,
    version,
    serverUpdatedAt,
    status,
    localId,
  );
};

export interface CloudProfileCache {
  full_name: string;
  username?: string | null;
  student_id: string | null;
  course: string | null;
  year_level: string | null;
  block: string | null;
  avatar_path: string | null;
  version: number;
  updated_at: string;
}

export const applyCloudProfile = (
  db: SQLiteDatabase,
  localId: number,
  profile: CloudProfileCache,
  localAvatarPath: string | null,
) =>
  db.runAsync(
    `UPDATE users
        SET full_name = ?,
            username = CASE WHEN ? THEN ? ELSE username END,
            student_id = ?,
            course = ?,
            year_level = ?,
            block = ?,
            avatar_path = ?,
            updated_at = ?,
            cloud_version = ?,
            server_updated_at = ?,
            local_updated_at = ?,
            sync_status = 'synced',
            sync_error = NULL
      WHERE id = ?`,
     profile.full_name,
     Number(profile.username !== undefined),
     profile.username ?? null,
    profile.student_id,
    profile.course,
    profile.year_level,
    profile.block,
    localAvatarPath,
    profile.updated_at,
    profile.version,
    profile.updated_at,
    profile.updated_at,
    localId,
  );

export interface CloudInternshipCache {
  id: string;
  company_name: string;
  position: string;
  required_hours: number;
  start_date: string;
  end_date: string | null;
  is_active: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export const applyCloudInternship = async (
  db: SQLiteDatabase,
  userId: number,
  row: CloudInternshipCache,
): Promise<number | null> => {
  const local = await getInternshipByRemoteId(db, row.id);
  if (!local && row.deleted_at) return null;

  if (local) {
    await db.runAsync(
      `UPDATE internships
          SET company_name = ?,
              position = ?,
              required_hours = ?,
              start_date = ?,
              end_date = ?,
              is_active = ?,
              created_at = ?,
              cloud_version = ?,
              server_updated_at = ?,
              local_updated_at = ?,
              deleted_at = ?,
              sync_status = 'synced',
              sync_error = NULL
        WHERE id = ?`,
      row.company_name,
      row.position,
      row.required_hours,
      row.start_date,
      row.end_date,
      row.is_active ? 1 : 0,
      row.created_at,
      row.version,
      row.updated_at,
      row.updated_at,
      row.deleted_at,
      local.id,
    );
    return local.id;
  }

  const inserted = await db.runAsync(
    `INSERT INTO internships (
       user_id, company_name, position, required_hours, start_date, end_date,
       is_active, created_at, remote_id, cloud_version, server_updated_at,
       local_updated_at, deleted_at, sync_status, sync_error
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', NULL)`,
    userId,
    row.company_name,
    row.position,
    row.required_hours,
    row.start_date,
    row.end_date,
    row.is_active ? 1 : 0,
    row.created_at,
    row.id,
    row.version,
    row.updated_at,
    row.updated_at,
    row.deleted_at,
  );
  return inserted.lastInsertRowId;
};

export interface CloudTimeRecordCache {
  id: string;
  internship_id: string;
  date: string;
  time_in: string;
  time_out: string;
  am_time_in: string | null;
  am_time_out: string | null;
  pm_time_in: string | null;
  pm_time_out: string | null;
  break_minutes: number;
  total_minutes: number;
  notes: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export const applyCloudTimeRecord = async (
  db: SQLiteDatabase,
  row: CloudTimeRecordCache,
): Promise<number | null> => {
  const local = await getTimeRecordByRemoteId(db, row.id);
  if (!local && row.deleted_at) return null;

  const internship = await getInternshipByRemoteId(db, row.internship_id);
  if (!internship) return null;
  const totalHours = Math.round((row.total_minutes / 60) * 100) / 100;

  if (local) {
    await db.runAsync(
      `UPDATE time_records
          SET date = ?,
              time_in = ?,
              time_out = ?,
              am_time_in = ?,
              am_time_out = ?,
              pm_time_in = ?,
              pm_time_out = ?,
              break_minutes = ?,
              total_minutes = ?,
              total_hours = ?,
              notes = ?,
              created_at = ?,
              cloud_version = ?,
              server_updated_at = ?,
              local_updated_at = ?,
              deleted_at = ?,
              sync_status = 'synced',
              sync_error = NULL
        WHERE id = ?`,
      row.date,
      row.time_in,
      row.time_out,
      row.am_time_in,
      row.am_time_out,
      row.pm_time_in,
      row.pm_time_out,
      row.break_minutes,
      row.total_minutes,
      totalHours,
      row.notes,
      row.created_at,
      row.version,
      row.updated_at,
      row.updated_at,
      row.deleted_at,
      local.id,
    );
    return local.id;
  }

  const inserted = await db.runAsync(
    `INSERT INTO time_records (
       internship_id, date, time_in, time_out, am_time_in, am_time_out,
       pm_time_in, pm_time_out, break_minutes, total_minutes, total_hours,
       notes, created_at, remote_id, cloud_version, server_updated_at,
       local_updated_at, deleted_at, sync_status, sync_error
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced', NULL)`,
    internship.id,
    row.date,
    row.time_in,
    row.time_out,
    row.am_time_in,
    row.am_time_out,
    row.pm_time_in,
    row.pm_time_out,
    row.break_minutes,
    row.total_minutes,
    totalHours,
    row.notes,
    row.created_at,
    row.id,
    row.version,
    row.updated_at,
    row.updated_at,
    row.deleted_at,
  );
  return inserted.lastInsertRowId;
};
