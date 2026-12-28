/** The little that trips and accounts need from a database, so that they can be kept in a file or on a database server. */
export type Value = string | number | null;
export type Row = Record<string, unknown>;
export interface Statement {
  sql: string;
  args?: Value[];
}

export interface Database {
  /** The rows that the statement gives back. */
  all(sql: string, ...args: Value[]): Promise<Row[]>;
  /** How many rows the statement changed. */
  run(sql: string, ...args: Value[]): Promise<number>;
  /** Runs all of them, or none when one fails. */
  batch(statements: Statement[]): Promise<void>;
  close(): void;
}

/** What a store gives back: right away when it is in memory, later when it is not. */
export type Awaitable<T> = T | Promise<T>;
