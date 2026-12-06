/**
 * Ordered, versioned schema migrations.
 *
 * Rules (see vault note `Database` -> "Connection & Migrations"):
 *  - Never edit a migration that has shipped. Add a new one with the next version.
 *  - `PRAGMA user_version` is SQLite's built-in schema-version slot, so no
 *    migrations table is needed.
 *  - Each migration runs inside a transaction before the database handle is
 *    exposed, so a failure part-way leaves the version number unchanged and is
 *    retried on next launch rather than half-applied.
 */

export interface Migration {
  version: number;
  up: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    up: `
      CREATE TABLE IF NOT EXISTS users (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name     TEXT    NOT NULL,
        email         TEXT    NOT NULL COLLATE NOCASE,
        password_hash TEXT    NOT NULL,
        student_id    TEXT,
        course        TEXT,
        year_level    TEXT,
        created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users (email);

      CREATE TABLE IF NOT EXISTS internships (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id        INTEGER NOT NULL,
        company_name   TEXT    NOT NULL,
        position       TEXT    NOT NULL,
        required_hours REAL    NOT NULL DEFAULT 0 CHECK (required_hours > 0),
        start_date     TEXT    NOT NULL,
        end_date       TEXT,
        is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_at     TEXT    NOT NULL DEFAULT (datetime('now')),

        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_internships_user   ON internships (user_id);
      CREATE INDEX IF NOT EXISTS idx_internships_active ON internships (user_id, is_active);

      CREATE TABLE IF NOT EXISTS time_records (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        internship_id INTEGER NOT NULL,
        date          TEXT    NOT NULL,
        time_in       TEXT    NOT NULL,
        time_out      TEXT    NOT NULL,
        break_minutes INTEGER NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
        total_minutes INTEGER NOT NULL CHECK (total_minutes > 0),
        total_hours   REAL    NOT NULL CHECK (total_hours > 0),
        notes         TEXT,
        created_at    TEXT    NOT NULL DEFAULT (datetime('now')),

        FOREIGN KEY (internship_id) REFERENCES internships (id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_time_records_internship
        ON time_records (internship_id, date DESC);

      CREATE UNIQUE INDEX IF NOT EXISTS idx_time_records_no_duplicate
        ON time_records (internship_id, date, time_in);
    `,
  },

  // v2 adds the failed-login counter. Timestamps here are ISO-8601 with a `Z`,
  // NOT the `datetime('now')` used by every other table — those columns are read
  // by `new Date()` in `utils/rateLimiter`, and `datetime()`'s space-separated
  // output is parsed as local time, which is an 8-hour error in Manila. See
  // `secondsUntil`.
  //
  // `CHECK (id = 1)` pins this to a single row: there is exactly one
  // device-wide counter, so a second row is a write error rather than a silently
  // competing counter. The row itself is created on first use by
  // `getAuthAttemptState`, not here, so there is exactly one seeding point.
  {
    version: 2,
    up: `
      CREATE TABLE IF NOT EXISTS auth_attempts (
        id              INTEGER PRIMARY KEY CHECK (id = 1),
        failed_count    INTEGER NOT NULL DEFAULT 0,
        last_failure_at TEXT,
        locked_until    TEXT
      );
    `,
  },

  // v3 adds `block` — the section a student is formally enrolled in, e.g. "3A".
  //
  // A separate column rather than a wider `year_level`, because the two are not
  // the same string and a student who gets one wrong is not wrong on the other.
  // `year_level` is what the student calls it ("3rd Year"); `block` is what the
  // registrar calls it ("3A"). The TMC form's single `COURSE/BLOCK` cell needs
  // the second one, and it prints on a document a supervisor signs, so it is
  // asked for explicitly instead of being inferred.
  //
  // `ALTER TABLE ... ADD COLUMN` cannot take a non-constant DEFAULT and does not
  // rewrite the table, so this is cheap and cannot lose an existing row. It is
  // nullable, so every account created before this migration reads `null` and
  // the form falls back to `year_level` rather than printing a blank cell.
  {
    version: 3,
    up: `
      ALTER TABLE users ADD COLUMN block TEXT;
    `,
  },

  // v4 adds the four attendance time fields the TMC form actually asks for:
  // AM Time In, AM Time Out, PM Time In, PM Time Out.
  //
  // Until now the app stored one `time_in`/`time_out` pair per day and the
  // template *duplicated* it into all four boxes, so the PM half of every
  // printed form was a copy of the AM half. That is the school's convention for
  // a straight shift, but it is not data — there was no way to record a genuine
  // morning session and a genuine afternoon one. → [[PDF Export#The AM/PM rule]]
  //
  // **The backfill fills AM only, deliberately.** Populating PM as well would
  // make `computeDayMinutes` see two sessions and double every historical total:
  // a day stored as 08:00–17:00 with a 60-minute break is 480 minutes, and
  // duplicating the pair would make it 1020. Filling AM alone keeps
  // `total_minutes` correct without recomputing a single row, and the template's
  // straight-shift fallback prints the AM pair into the PM boxes for those rows,
  // so existing forms print byte-for-byte as they did before.
  //
  // The columns stay nullable. A student who worked only a morning has no PM
  // session, and `NULL` is how the form, the schema and the template all agree
  // on that — a fabricated afternoon would be worse than a blank cell on a
  // document a supervisor signs.
  {
    version: 4,
    up: `
      ALTER TABLE time_records ADD COLUMN am_time_in  TEXT;
      ALTER TABLE time_records ADD COLUMN am_time_out TEXT;
      ALTER TABLE time_records ADD COLUMN pm_time_in  TEXT;
      ALTER TABLE time_records ADD COLUMN pm_time_out TEXT;

      UPDATE time_records
         SET am_time_in  = time_in,
             am_time_out = time_out;
    `,
  },

  // v5 adds `avatar_path` — the student's own profile picture.
  //
  // **A file NAME, not a URI.** The absolute path is resolved at render time by
  // `avatarService.resolveAvatarUri`, because iOS does not guarantee the app's
  // container path is the same on every launch, and a stored absolute path is
  // one reinstall away from pointing at nothing. A name plus a directory the app
  // owns is stable by construction. The same reasoning is why `pdfService`
  // stores nothing on disk for the student to find later.
  //
  // Nullable and with no backfill: an existing account has no picture, and
  // `Avatar` has always drawn initials, so `null` is the honest starting state
  // rather than something to synthesise. `ALTER TABLE ... ADD COLUMN` does not
  // rewrite the table, so this is cheap and cannot lose a row.
  {
    version: 5,
    up: `
      ALTER TABLE users ADD COLUMN avatar_path TEXT;
    `,
  },

  // v6 prepares the existing local-first schema for Supabase synchronization
  // without replacing its integer primary keys. Screens and services continue
  // to address rows exactly as before, while `remote_id` is the UUID used by
  // Postgres. Existing internships and records receive UUIDs atomically inside
  // this migration; users cannot receive an Auth UUID until they prove ownership
  // by signing in, so `auth_user_id` deliberately starts null.
  //
  // `sync_status = 'local'` means "durable on this device, not linked to cloud"
  // rather than "failed". Phase 5 links the profile and queues these rows after
  // Supabase authentication. Tombstones are added now so a later offline delete
  // can reach every other device instead of disappearing locally.
  {
    version: 6,
    up: `
      ALTER TABLE users ADD COLUMN auth_user_id TEXT;
      ALTER TABLE users ADD COLUMN cloud_version INTEGER NOT NULL DEFAULT 0
        CHECK (cloud_version >= 0);
      ALTER TABLE users ADD COLUMN server_updated_at TEXT;
      ALTER TABLE users ADD COLUMN local_updated_at TEXT;
      ALTER TABLE users ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'local'
        CHECK (sync_status IN ('local', 'pending', 'synced', 'conflict', 'error'));
      ALTER TABLE users ADD COLUMN sync_error TEXT;

      CREATE UNIQUE INDEX idx_users_auth_user
        ON users(auth_user_id)
        WHERE auth_user_id IS NOT NULL;

      UPDATE users
         SET local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

      ALTER TABLE internships ADD COLUMN remote_id TEXT;
      ALTER TABLE internships ADD COLUMN cloud_version INTEGER NOT NULL DEFAULT 0
        CHECK (cloud_version >= 0);
      ALTER TABLE internships ADD COLUMN server_updated_at TEXT;
      ALTER TABLE internships ADD COLUMN local_updated_at TEXT;
      ALTER TABLE internships ADD COLUMN deleted_at TEXT;
      ALTER TABLE internships ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'local'
        CHECK (sync_status IN ('local', 'pending', 'synced', 'conflict', 'error'));
      ALTER TABLE internships ADD COLUMN sync_error TEXT;

      UPDATE internships
         SET remote_id =
               lower(hex(randomblob(4))) || '-' ||
               lower(hex(randomblob(2))) || '-4' ||
               substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
               substr('89ab', (random() & 3) + 1, 1) ||
               substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
               lower(hex(randomblob(6))),
             local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

      CREATE UNIQUE INDEX idx_internships_remote_id
        ON internships(remote_id)
        WHERE remote_id IS NOT NULL;
      CREATE INDEX idx_internships_sync
        ON internships(user_id, sync_status, local_updated_at);
      CREATE INDEX idx_internships_server_cursor
        ON internships(user_id, server_updated_at, remote_id);

      ALTER TABLE time_records ADD COLUMN remote_id TEXT;
      ALTER TABLE time_records ADD COLUMN cloud_version INTEGER NOT NULL DEFAULT 0
        CHECK (cloud_version >= 0);
      ALTER TABLE time_records ADD COLUMN server_updated_at TEXT;
      ALTER TABLE time_records ADD COLUMN local_updated_at TEXT;
      ALTER TABLE time_records ADD COLUMN deleted_at TEXT;
      ALTER TABLE time_records ADD COLUMN sync_status TEXT NOT NULL DEFAULT 'local'
        CHECK (sync_status IN ('local', 'pending', 'synced', 'conflict', 'error'));
      ALTER TABLE time_records ADD COLUMN sync_error TEXT;

      UPDATE time_records
         SET remote_id =
               lower(hex(randomblob(4))) || '-' ||
               lower(hex(randomblob(2))) || '-4' ||
               substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
               substr('89ab', (random() & 3) + 1, 1) ||
               substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
               lower(hex(randomblob(6))),
             local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

      CREATE UNIQUE INDEX idx_time_records_remote_id
        ON time_records(remote_id)
        WHERE remote_id IS NOT NULL;
      CREATE INDEX idx_time_records_sync
        ON time_records(internship_id, sync_status, local_updated_at);
      CREATE INDEX idx_time_records_server_cursor
        ON time_records(internship_id, server_updated_at, remote_id);

      DROP INDEX idx_time_records_no_duplicate;
      CREATE UNIQUE INDEX idx_time_records_no_duplicate
        ON time_records(internship_id, date, time_in)
        WHERE deleted_at IS NULL;

      -- Existing insert statements do not know about cloud UUIDs yet. These
      -- triggers make the migration backwards-compatible and guarantee every
      -- future internship and record receives one before it can be synchronized.
      CREATE TRIGGER internships_assign_sync_metadata
      AFTER INSERT ON internships
      WHEN NEW.remote_id IS NULL OR NEW.local_updated_at IS NULL
      BEGIN
        UPDATE internships
           SET remote_id = COALESCE(
                 NEW.remote_id,
                 lower(hex(randomblob(4))) || '-' ||
                 lower(hex(randomblob(2))) || '-4' ||
                 substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
                 substr('89ab', (random() & 3) + 1, 1) ||
                 substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
                 lower(hex(randomblob(6)))
               ),
               local_updated_at = COALESCE(
                 NEW.local_updated_at,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               )
         WHERE id = NEW.id;
      END;

      CREATE TRIGGER time_records_assign_sync_metadata
      AFTER INSERT ON time_records
      WHEN NEW.remote_id IS NULL OR NEW.local_updated_at IS NULL
      BEGIN
        UPDATE time_records
           SET remote_id = COALESCE(
                 NEW.remote_id,
                 lower(hex(randomblob(4))) || '-' ||
                 lower(hex(randomblob(2))) || '-4' ||
                 substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
                 substr('89ab', (random() & 3) + 1, 1) ||
                 substr(lower(hex(randomblob(2))), 2, 3) || '-' ||
                 lower(hex(randomblob(6)))
               ),
               local_updated_at = COALESCE(
                 NEW.local_updated_at,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               )
         WHERE id = NEW.id;
      END;

      CREATE TRIGGER internships_remote_id_immutable
      BEFORE UPDATE OF remote_id ON internships
      WHEN OLD.remote_id IS NOT NULL AND NEW.remote_id IS NOT OLD.remote_id
      BEGIN
        SELECT RAISE(ABORT, 'An internship remote ID cannot be changed');
      END;

      CREATE TRIGGER time_records_remote_id_immutable
      BEFORE UPDATE OF remote_id ON time_records
      WHEN OLD.remote_id IS NOT NULL AND NEW.remote_id IS NOT OLD.remote_id
      BEGIN
        SELECT RAISE(ABORT, 'A time record remote ID cannot be changed');
      END;

      CREATE TRIGGER users_auth_user_id_immutable
      BEFORE UPDATE OF auth_user_id ON users
      WHEN OLD.auth_user_id IS NOT NULL AND NEW.auth_user_id IS NOT OLD.auth_user_id
      BEGIN
        SELECT RAISE(ABORT, 'A local profile cannot be linked to another Auth user');
      END;

      CREATE TRIGGER internships_owner_immutable
      BEFORE UPDATE OF user_id ON internships
      WHEN NEW.user_id IS NOT OLD.user_id
      BEGIN
        SELECT RAISE(ABORT, 'An internship cannot be moved to another local profile');
      END;

      CREATE TRIGGER time_records_parent_immutable
      BEFORE UPDATE OF internship_id ON time_records
      WHEN NEW.internship_id IS NOT OLD.internship_id
      BEGIN
        SELECT RAISE(ABORT, 'A time record cannot be moved to another internship');
      END;

      CREATE TRIGGER users_set_local_updated_at
      AFTER INSERT ON users
      WHEN NEW.local_updated_at IS NULL
      BEGIN
        UPDATE users
           SET local_updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = NEW.id;
      END;

      CREATE TABLE sync_queue (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id          INTEGER NOT NULL,
        entity_type      TEXT NOT NULL
          CHECK (entity_type IN ('profile', 'internship', 'time_record', 'avatar')),
        entity_local_id  INTEGER NOT NULL,
        entity_remote_id TEXT,
        operation        TEXT NOT NULL DEFAULT 'upsert'
          CHECK (operation IN ('upsert', 'delete')),
        expected_version INTEGER NOT NULL DEFAULT 0
          CHECK (expected_version >= 0),
        attempt_count    INTEGER NOT NULL DEFAULT 0
          CHECK (attempt_count >= 0),
        next_attempt_at  TEXT,
        last_error       TEXT,
        created_at       TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at       TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE (user_id, entity_type, entity_local_id)
      );

      CREATE INDEX idx_sync_queue_ready
        ON sync_queue(user_id, next_attempt_at, id);

      CREATE TABLE sync_state (
        user_id                INTEGER NOT NULL,
        entity_type           TEXT NOT NULL
          CHECK (entity_type IN ('profile', 'internship', 'time_record', 'avatar')),
        pull_cursor_updated_at TEXT,
        pull_cursor_id         TEXT,
        last_started_at        TEXT,
        last_completed_at      TEXT,
        last_error             TEXT,
        consecutive_failures   INTEGER NOT NULL DEFAULT 0
          CHECK (consecutive_failures >= 0),

        PRIMARY KEY (user_id, entity_type),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE sync_conflicts (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id          INTEGER NOT NULL,
        entity_type      TEXT NOT NULL
          CHECK (entity_type IN ('profile', 'internship', 'time_record', 'avatar')),
        entity_local_id  INTEGER NOT NULL,
        entity_remote_id TEXT,
        local_payload    TEXT NOT NULL,
        remote_payload   TEXT NOT NULL,
        remote_version   INTEGER NOT NULL CHECK (remote_version >= 0),
        detected_at      TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        resolved_at      TEXT,
        resolution       TEXT
          CHECK (resolution IS NULL OR resolution IN ('keep_local', 'keep_remote')),

        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX idx_sync_conflicts_open
        ON sync_conflicts(user_id, entity_type, entity_local_id)
        WHERE resolved_at IS NULL;
      CREATE INDEX idx_sync_conflicts_user
        ON sync_conflicts(user_id, resolved_at, detected_at DESC);
    `,
  },

  // v7 stores only the proof that a legacy password was successfully verified,
  // never the password itself. The proof expires after one day and is consumed
  // only when Supabase authenticates the same email address. This prevents an
  // email match by itself from claiming records created before cloud Auth.
  {
    version: 7,
    up: `
      CREATE TABLE pending_auth_claims (
        user_id    INTEGER PRIMARY KEY,
        email      TEXT NOT NULL COLLATE NOCASE,
        created_at TEXT NOT NULL
          DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        expires_at TEXT NOT NULL,

        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE UNIQUE INDEX idx_pending_auth_claims_email
        ON pending_auth_claims(email);
      CREATE INDEX idx_pending_auth_claims_expiry
        ON pending_auth_claims(expires_at);
    `,
  },
  {
    version: 8,
    up: 'ALTER TABLE users ADD COLUMN username TEXT;',
  },

  // v9 lets a restored cloud duplicate exist long enough to be reviewed.
  //
  // v8 made the day-start index partial, so soft-deleted copies could coexist,
  // but an *active* duplicate still failed the insert. A pull that met two cloud
  // rows for the same day therefore stopped at the second one. The rule now
  // lives in `timeRecordService` (which refuses a new duplicate with a readable
  // message) and exact copies are collapsed by `timeRecordDedupe`; the index
  // stays as a lookup index rather than a constraint. See build 10 notes.
  {
    version: 9,
    up: `
      DROP INDEX IF EXISTS idx_time_records_no_duplicate;
      CREATE INDEX IF NOT EXISTS idx_time_records_day
        ON time_records (internship_id, date, time_in);
    `,
  },
];

export const LATEST_VERSION = MIGRATIONS.reduce(
  (max, m) => Math.max(max, m.version),
  0,
);
