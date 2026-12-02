import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

export type Row = { id: string; [key: string]: unknown }

export type RunHistoryFilter = {
  from?: string
  before?: string
  name?: string
  status?: string
  offset: number
  limit: number
}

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
      this.db.function('mas_lower', { deterministic: true }, value => typeof value === 'string' ? value.toLowerCase() : null)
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

  runHistory<T extends Row>({ from, before, name, status, offset, limit }: RunHistoryFilter): T[] {
    const conditions = ["collection = 'runs'"]
    const params: SQLInputValue[] = []
    const started = "unixepoch(json_extract(value, '$.started'), 'subsec')"
    if (from !== undefined) {
      conditions.push(`${started} >= unixepoch(?, 'subsec')`)
      params.push(from)
    }
    if (before !== undefined) {
      conditions.push(`${started} < unixepoch(?, 'subsec')`)
      params.push(before)
    }
    if (name) {
      conditions.push("instr(mas_lower(json_extract(value, '$.name')), ?) > 0")
      params.push(name.toLowerCase())
    }
    if (status) {
      conditions.push("json_extract(value, '$.status') = ?")
      params.push(status)
    }
    return this.db.prepare(`SELECT json_remove(value, '$.logs', '$.stages', '$.output') AS summary
      FROM entries WHERE ${conditions.join(' AND ')}
      ORDER BY ${started} DESC, rowid DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset).map(row => JSON.parse(String(row.summary)))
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
