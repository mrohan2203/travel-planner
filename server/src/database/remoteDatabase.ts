import { createClient, type Client } from '@libsql/client/web';
import type { Database, Row, Statement, Value } from './database.ts';

/** An SQLite database on a Turso (libSQL) server, reached over HTTPS. For hosts that keep no files, such as Vercel. */
export class RemoteDatabase implements Database {
  private readonly client: Client;

  constructor(url: string, authToken?: string) {
    this.client = createClient({ url, authToken });
  }

  async all(sql: string, ...args: Value[]): Promise<Row[]> {
    return (await this.client.execute({ sql, args })).rows as unknown as Row[];
  }

  async run(sql: string, ...args: Value[]): Promise<number> {
    return (await this.client.execute({ sql, args })).rowsAffected;
  }

  async batch(statements: Statement[]): Promise<void> {
    await this.client.batch(statements.map(({ sql, args = [] }) => ({ sql, args })), 'write');
  }

  close(): void {
    this.client.close();
  }
}
