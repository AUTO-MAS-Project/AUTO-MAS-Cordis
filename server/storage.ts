import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type Row = { id: string; [key: string]: unknown }

export class Store {
  private db: DatabaseSync
  private lease: DatabaseSync

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true })
    this.lease = new DatabaseSync(join(directory, 'session.db'))
    try {
      this.lease.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
    } catch (error) {
      this.lease.close()
      if ((error as { errcode?: number }).errcode === 5) throw new Error('该数据目录已有 MAS 后端在运行')
      throw error
    }
    try {
      this.db = new DatabaseSync(join(directory, 'mas.db'))
      this.db.exec(`PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS entries (
          collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (collection, id)
      );
      CREATE INDEX IF NOT EXISTS run_start ON entries (
        unixepoch(json_extract(value, '$.started'), 'subsec') DESC
      ) WHERE collection = 'runs';
      CREATE INDEX IF NOT EXISTS run_script_start ON entries (
        json_extract(value, '$.scriptId'), unixepoch(json_extract(value, '$.started'), 'subsec') DESC
      ) WHERE collection = 'runs'`)
    } catch (error) {
      this.lease.close()
      throw error
    }
  }

  recentRuns<T extends Row>(scriptId?: string): T[] {
    const scriptFilter = scriptId === undefined ? '' : "AND json_extract(value, '$.scriptId') = ?"
    return this.db.prepare(`SELECT value FROM entries WHERE collection = 'runs' ${scriptFilter}
      ORDER BY unixepoch(json_extract(value, '$.started'), 'subsec') DESC, rowid DESC LIMIT 200`)
      .all(...(scriptId === undefined ? [] : [scriptId])).map(row => JSON.parse(String(row.value)))
  }

  list<T extends Row = Row>(collection: string): T[] {
    const rows = this.db.prepare('SELECT value FROM entries WHERE collection = ? ORDER BY rowid').all(collection)
    return rows.map(row => JSON.parse(String(row.value)))
  }

  get<T extends Row = Row>(collection: string, id: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM entries WHERE collection = ? AND id = ?').get(collection, id)
    return row && JSON.parse(String(row.value))
  }

  put<T extends Row>(collection: string, entry: T): T {
    this.db.prepare('INSERT INTO entries VALUES (?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET value = excluded.value')
      .run(collection, entry.id, JSON.stringify(entry))
    return entry
  }

  remove(collection: string, id: string): void {
    this.db.prepare('DELETE FROM entries WHERE collection = ? AND id = ?').run(collection, id)
  }

  transaction<T>(callback: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = callback()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    try { this.db.close() } finally { this.lease.close() }
  }
}
