import { isDeepStrictEqual } from 'node:util'
import { DatabaseConflictError, type DatabaseSession, type Row } from './database.ts'
import type { StorageRead, StorageWrite } from './storage-transport.ts'

function lookup<T>(map: Map<string, Map<string, T>>, collection: string) {
  let group = map.get(collection)
  if (!group) map.set(collection, group = new Map())
  return group
}

// Hold the database lock only during validation and commit. The callback can
// await other work alongside Cordis features that still use the sync store.
export async function stageStorageTransaction<T>(source: DatabaseSession, run: (session: DatabaseSession) => Promise<T>,
  commit: (reads: StorageRead[], writes: StorageWrite[]) => Promise<void>) {
  const records = new Map<string, Map<string, Row | undefined>>()
  const collections = new Map<string, { rows: Row[]; byId: Map<string, Row> }>()
  const writes = new Map<string, Map<string, Row | undefined>>()
  let tail = Promise.resolve()
  let closed = false
  let failure: { error: unknown } | undefined

  function perform<V>(work: () => V | Promise<V>): Promise<V> {
    if (closed) return Promise.reject(new Error('数据库事务已经结束'))
    const next = tail.then(work)
    tail = next.then(() => {}, error => { failure ??= { error } })
    return next
  }

  const session: DatabaseSession = {
    get: (collection, id) => perform(async () => {
      const changed = writes.get(collection)
      if (changed?.has(id)) return structuredClone(changed.get(id))
      const list = collections.get(collection)
      if (list) return structuredClone(list.byId.get(id))
      const known = lookup(records, collection)
      if (!known.has(id)) known.set(id, await source.get(collection, id))
      return structuredClone(known.get(id))
    }),
    list: collection => perform(async () => {
      let list = collections.get(collection)
      if (!list) {
        const rows = await source.list(collection)
        list = { rows, byId: new Map(rows.map(row => [row.id, row])) }
        for (const [id, row] of records.get(collection) ?? []) {
          if (!isDeepStrictEqual(list.byId.get(id), row)) throw new DatabaseConflictError()
        }
        collections.set(collection, list)
        records.delete(collection)
      }
      const merged = new Map(list.byId)
      for (const [id, row] of writes.get(collection) ?? []) {
        if (row) merged.set(id, row)
        else merged.delete(id)
      }
      return structuredClone([...merged.values()])
    }),
    put: (collection, row) => perform(() => { lookup(writes, collection).set(row.id, row) }),
    remove: (collection, id) => perform(() => { lookup(writes, collection).set(id, undefined) }),
    scan: async () => { throw new Error('事务不支持全库扫描') },
  }

  let result: T
  try { result = await run(session) }
  finally {
    closed = true
    await tail
  }
  if (failure) throw failure.error
  const reads: StorageRead[] = [...collections].map(([collection, { rows }]) => ({ collection, rows }))
  for (const [collection, ids] of records) for (const [id, row] of ids) reads.push({ collection, id, row })
  const changes = [...writes].flatMap(([collection, group]) => [...group].map(([id, row]) => ({ collection, id, row })))
  if (reads.length || changes.length) await commit(reads, changes)
  return result
}
