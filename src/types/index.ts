/**
 * Domain types for InternTrack.
 *
 * Field names match the SQLite column names exactly (snake_case) so rows returned
 * by the database can be used directly without a mapping layer. See vault note
 * `Project Structure` -> `types/` for the rationale.
 */

export type LocalSyncStatus = 'local' | 'pending' | 'synced' | 'conflict' | 'error';
export type SyncEntity = 'profile' | 'internship' | 'time_record' | 'avatar';
export type SyncOperation = 'upsert' | 'delete';
export type SyncConflictResolution = 'keep_local' | 'keep_remote';

interface LocalSyncMetadata {
  /** Server-owned row version. Zero means this row has never reached Supabase. */
  cloud_version: number;
  server_updated_at: string | null;
  /** ISO-8601 UTC timestamp for the latest device-side mutation. */
  local_updated_at: string;
  sync_status: LocalSyncStatus;
  sync_error: string | null;
}

/** A registered student cached locally for offline use. */
export interface User extends LocalSyncMetadata {
  id: number;
  full_name: string;
  username?: string | null;
  /** Unique and case-insensitive (`COLLATE NOCASE` on the column). */
  email: string;
  /** Hashed. Plaintext passwords are never stored. */
  password_hash: string;
  student_id: string | null;
  course: string | null;
  year_level: string | null;
  /**
   * The registrar's section for the student, e.g. `"3A"`.
   *
   * Not the same string as `year_level`, and not derivable from it: "3rd Year"
   * is what the student says, "3A" is what the registrar says. The TMC form's
   * `COURSE/BLOCK` cell prints this, and the document is signed by a supervisor,
   * so the value is captured rather than guessed.
   */
  block: string | null;
  /**
   * The student's profile picture, as a **file name** inside the app's own
   * `avatars` directory — never an absolute path. → [[Avatar]]
   *
   * `null` means no picture, which is a real state and not a gap: `Avatar` has
   * always drawn initials, and that is still what renders when this is `null`
   * *or* when the named file has gone missing, which is why the name is resolved
   * against the filesystem at render time rather than trusted.
   */
  avatar_path: string | null;
  /** `datetime('now')`, UTC. */
  created_at: string;
  updated_at: string | null;
  /** Supabase Auth/profile UUID. Null until local-account ownership is proven. */
  auth_user_id: string | null;
}

/** An OJT placement. A user has one *active* internship at a time. */
export interface Internship extends LocalSyncMetadata {
  id: number;
  user_id: number;
  company_name: string;
  position: string;
  /** Target hours, e.g. 486. `CHECK (required_hours > 0)`. */
  required_hours: number;
  /** ISO date `YYYY-MM-DD`. */
  start_date: string;
  /** ISO date `YYYY-MM-DD`, or null while the placement is ongoing. */
  end_date: string | null;
  /** 1 = current placement, 0 = archived. */
  is_active: 0 | 1;
  created_at: string;
  /** Client-created UUID used as `public.internships.id` in Supabase. */
  remote_id: string;
  deleted_at: string | null;
}

/** One worked day. */
export interface TimeRecord extends LocalSyncMetadata {
  id: number;
  internship_id: number;
  /** ISO date `YYYY-MM-DD`. Sorts chronologically as a string. */
  date: string;
  /**
   * The day's overall span, derived from the four session times below.
   *
   * Kept because the Records list and the detailed log show a single
   * `8:00 AM – 5:00 PM` range, and because a form that shows one range while
   * storing four times is a form two code paths can disagree about. Never
   * computed here — see `utils/timeCalculator` -> `daySpan`.
   */
  time_in: string;
  /** 24-hour `HH:MM`. */
  time_out: string;
  /** AM Time In. 24-hour `HH:MM`, or null when no morning session was worked. */
  am_time_in: string | null;
  /** AM Time Out. */
  am_time_out: string | null;
  /** PM Time In. */
  pm_time_in: string | null;
  /** PM Time Out. */
  pm_time_out: string | null;
  break_minutes: number;
  /**
   * Authoritative duration in integer minutes. All arithmetic happens here so
   * decimal-hour drift cannot accumulate. See vault note `Database`.
   */
  total_minutes: number;
  /**
   * Materialised `total_minutes / 60`, rounded to 2dp, for SQL aggregation.
   * Never read `SUM(total_hours)` for a user-facing total.
   */
  total_hours: number;
  notes: string | null;
  created_at: string;
  /** Client-created UUID used as `public.time_records.id` in Supabase. */
  remote_id: string;
  deleted_at: string | null;
}

/** Fields required to create a user. */
export interface NewUser {
  full_name: string;
  email: string;
  password_hash: string;
  student_id?: string | null;
  course?: string | null;
  year_level?: string | null;
  block?: string | null;
}

/** Fields required to create an internship. */
export interface NewInternship {
  user_id: number;
  company_name: string;
  position: string;
  required_hours: number;
  start_date: string;
  end_date?: string | null;
}

/**
 * Fields required to create a time record.
 *
 * Durations and the day span are computed, not accepted — see
 * `utils/timeCalculator`. A session is either fully given (both of its times) or
 * fully absent (both `null`); a half-filled one is rejected rather than treated
 * as missing.
 */
export interface NewTimeRecord {
  internship_id: number;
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
  notes?: string | null;
}

/** Aggregated hours for an internship, derived from `SUM(total_minutes)`. */
export interface InternshipSummary {
  completed: number;
  required: number;
  remaining: number;
  /** Integer 0-100, capped. */
  percent: number;
  isComplete: boolean;
  dayCount: number;
}

/**
 * Narrows a records listing. Every field is optional and `null`-able, and an
 * empty filter must return the same rows as an unfiltered listing.
 *
 * Bounds are inclusive and stored in the same ISO `YYYY-MM-DD` form as
 * `time_records.date`, which compares correctly as a string — no date parsing
 * happens in SQL. → [[Open Questions|R15]]
 */
export interface TimeRecordFilter {
  /** Inclusive lower bound, or null for no lower bound. */
  from?: string | null;
  /** Inclusive upper bound, or null for no upper bound. */
  to?: string | null;
  /** Case-insensitive substring matched against `notes`. Null or empty disables it. */
  search?: string | null;
}

/**
 * The failed-login counter. One row only (`CHECK (id = 1)`), so there is no `id`
 * to project and the row is addressed directly.
 *
 * Device-wide rather than per-account, deliberately. There is no server to
 * coordinate a counter across, and a lockout keyed on the email could be sidestepped
 * by typing a different one — which would not be a lockout.
 */
export interface LoginAttemptState {
  failed_count: number;
  /** ISO-8601 UTC with a `Z`. Cleared by a successful login. */
  last_failure_at: string | null;
  /**
   * ISO-8601 UTC with a `Z` — **not** SQLite's `datetime('now')` output, which
   * has no zone designator and is parsed by `Date` as local time. See
   * `utils/rateLimiter` -> `secondsUntil`.
   */
  locked_until: string | null;
}

/** One coalesced offline mutation waiting to be sent to Supabase. */
export interface SyncQueueItem {
  id: number;
  user_id: number;
  entity_type: SyncEntity;
  entity_local_id: number;
  entity_remote_id: string | null;
  operation: SyncOperation;
  expected_version: number;
  attempt_count: number;
  next_attempt_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

/** Independent pull cursor and health state for one user's cloud entity stream. */
export interface SyncState {
  user_id: number;
  entity_type: SyncEntity;
  pull_cursor_updated_at: string | null;
  pull_cursor_id: string | null;
  last_started_at: string | null;
  last_completed_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
}

/** Durable copy of both row versions when automatic conflict resolution is unsafe. */
export interface SyncConflict {
  id: number;
  user_id: number;
  entity_type: SyncEntity;
  entity_local_id: number;
  entity_remote_id: string | null;
  local_payload: string;
  remote_payload: string;
  remote_version: number;
  detected_at: string;
  resolved_at: string | null;
  resolution: SyncConflictResolution | null;
}
