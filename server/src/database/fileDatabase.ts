import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Database, Row, Statement, Value } from './database.ts';

/** An SQLite file on this machine, or ':memory:'. Several processes on the machine can share it. */
export class FileDatabase implements Database {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON;');
    // It holds addresses and hashes, so other people who use this computer may not read it.
    if (file !== ':memory:') chmodSync(file, 0o600);
  }

  async all(sql: string, ...args: Value[]): Promise<Row[]> {
    return this.db.prepare(sql).all(...args);
  }

  async run(sql: string, ...args: Value[]): Promise<number> {
    return Number(this.db.prepare(sql).run(...args).changes);
  }

  async batch(statements: Statement[]): Promise<void> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const { sql, args = [] } of statements) this.db.prepare(sql).run(...args);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
