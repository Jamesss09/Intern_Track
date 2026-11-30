import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase, SQLiteRunResult } from 'expo-sqlite';
import { MIGRATIONS } from '@/database/migrations';

const bindValues = (args: unknown[]): SQLInputValue[] => {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  return values as SQLInputValue[];
};

/** Expo SQLite-compatible facade backed by Node's in-memory SQLite. */
export const createTestDatabase = () => {
  const native = new DatabaseSync(':memory:');
  native.exec('PRAGMA foreign_keys = ON');

  for (const migration of MIGRATIONS) {
    native.exec('BEGIN');
    try {
      native.exec(migration.up);
      native.exec(`PRAGMA user_version = ${migration.version}`);
      native.exec('COMMIT');
    } catch (error) {
      native.exec('ROLLBACK');
      native.close();
      throw error;
    }
  }

  const transaction = async <T>(task: (db: SQLiteDatabase) => Promise<T>): Promise<T> => {
    native.exec('BEGIN');
    try {
      const result = await task(db);
      native.exec('COMMIT');
      return result;
    } catch (error) {
      native.exec('ROLLBACK');
      throw error;
    }
  };

  const db = {
    execAsync: async (source: string): Promise<void> => {
      native.exec(source);
    },
    runAsync: async (source: string, ...args: unknown[]): Promise<SQLiteRunResult> => {
      const result = native.prepare(source).run(...bindValues(args));
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    getFirstAsync: async <T>(source: string, ...args: unknown[]): Promise<T | null> =>
      (native.prepare(source).get(...bindValues(args)) as T | undefined) ?? null,
    getAllAsync: async <T>(source: string, ...args: unknown[]): Promise<T[]> =>
      native.prepare(source).all(...bindValues(args)) as T[],
    withTransactionAsync: async (task: () => Promise<void>): Promise<void> => {
      await transaction(async () => task());
    },
  } as unknown as SQLiteDatabase;

  return {
    db,
    native,
    transaction,
    close: () => native.close(),
  };
};
