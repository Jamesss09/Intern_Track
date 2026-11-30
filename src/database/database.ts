/**
 * Database connection singleton.
 *
 * The handle is a cached *promise*, not a module variable holding the resolved
 * database, so two screens mounting at once cannot each start their own
 * migration pass. See vault note `Database` -> "Connection & Migrations".
 */

import * as SQLite from 'expo-sqlite';
import { MIGRATIONS, LATEST_VERSION } from './migrations';

const DATABASE_NAME = 'interntrack.db';

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

/**
 * Serializes multi-statement writes on the primary connection.
 *
 * Expo SQLite's exclusive transaction API opens another connection, so the
 * primary connection's `foreign_keys = ON` pragma does not apply there. The
 * regular transaction API preserves that pragma; this queue prevents two app
 * transactions opened through `withDatabaseTransaction` from interleaving.
 */
let transactionTail: Promise<void> = Promise.resolve();

const serializeTransaction = async <T>(task: () => Promise<T>): Promise<T> => {
  let release!: () => void;
  const turn = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = transactionTail;
  transactionTail = previous.then(() => turn, () => turn);

  await previous.catch(() => undefined);
  try {
    return await task();
  } finally {
    release();
  }
};

/** Apply any migrations the database has not seen yet. */
const runMigrations = async (db: SQLite.SQLiteDatabase): Promise<void> => {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let current = row?.user_version ?? 0;

  if (current >= LATEST_VERSION) return;

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;

    // The database handle is not exposed until `open` resolves, so no app query
    // can interleave here. Using the primary connection preserves foreign keys.
    await db.withTransactionAsync(async () => {
      await db.execAsync(migration.up);
      await db.execAsync(`PRAGMA user_version = ${migration.version};`);
    });

    current = migration.version;
  }
};

const open = async (): Promise<SQLite.SQLiteDatabase> => {
  const db = await SQLite.openDatabaseAsync(DATABASE_NAME);

  // Required for ON DELETE CASCADE. Not persistent across connections, so this
  // must be set on every open.
  await db.execAsync('PRAGMA foreign_keys = ON;');

  // Write-ahead logging lets the UI read while a write is in flight.
  await db.execAsync('PRAGMA journal_mode = WAL;');

  await runMigrations(db);
  return db;
};

export const getDatabase = (): Promise<SQLite.SQLiteDatabase> => {
  if (!dbPromise) {
    dbPromise = open().catch((error) => {
      // Clear the cache so a later attempt can retry instead of awaiting a
      // permanently rejected promise.
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
};

/** Runs one atomic write on the connection where foreign keys are enabled. */
export const withDatabaseTransaction = async <T>(
  task: (db: SQLite.SQLiteDatabase) => Promise<T>,
): Promise<T> =>
  serializeTransaction(async () => {
    const db = await getDatabase();
    let result!: T;
    await db.withTransactionAsync(async () => {
      result = await task(db);
    });
    return result;
  });

/** Test/dev helper. Closes the handle so the next call reopens. */
export const resetDatabase = async (): Promise<void> => {
  await transactionTail.catch(() => undefined);
  const pending = dbPromise;
  dbPromise = null;
  if (pending) {
    const db = await pending.catch(() => null);
    await db?.closeAsync();
  }
};
