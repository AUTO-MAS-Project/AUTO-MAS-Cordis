import assert from 'node:assert/strict'
import test from 'node:test'
import { Schema, describeSchema, isSchema, mergeConfig, parseConfig, publicConfig } from './schema.ts'

test('registered schemas use real Schemastery validation and defaults', () => {
  const Config = Schema.object({
    port: Schema.natural().min(1).default(1234),
    count: Schema.transform(Schema.number(), value => value + 1).default(2),
    enabled: Schema.boolean().required(),
  })
  assert.equal(isSchema(Config), true)
  assert.equal(isSchema(() => true), false)
  const raw = { enabled: true, count: 4 }
  assert.deepEqual(parseConfig(Config, raw), { port: 1234, count: 5, enabled: true })
  assert.equal(raw.count, 4)
  assert.throws(() => parseConfig(Config, { port: 1, enabled: 'true' }), /enabled/)
})

test('schema serialization preserves composite types and recursive references', () => {
  const tree: Schemastery = Schema.lazy((): Schemastery => Schema.object({
    title: Schema.string().description('Node label'), nodes: Schema.array(tree).default([]),
  }))
  const Config = Schema.intersect([
    Schema.object({ tree, switch: Schema.union([false, Schema.const('auto')]), modes: Schema.bitset({ a: 1, b: 2 }) }),
    Schema.object({ map: Schema.dict(Schema.tuple([Schema.date(), Schema.number()]), Schema.string().pattern(/^x/u)) }),
  ])
  const node = describeSchema(Config)
  assert.deepEqual(JSON.parse(JSON.stringify(node)), node)
  assert.equal(node.type, 'intersect')
  const treeNode = node.list?.[0].dict?.tree
  assert.equal(treeNode?.type, 'object')
  assert.equal(treeNode?.dict?.nodes.inner?.type, 'ref')
  assert.equal(treeNode?.dict?.nodes.inner?.ref, treeNode?.id)
  assert.deepEqual(node.list?.[0].dict?.modes.bits, { a: 1, b: 2 })
  assert.equal(node.list?.[1].dict?.map.key?.meta?.pattern && (node.list[1].dict.map.key.meta.pattern as { source: string }).source, '^x')
  assert.doesNotMatch(JSON.stringify(node), /new Date|new Function|callback/)
  assert.deepEqual(parseConfig(tree, { title: 'root', nodes: [{ title: 'leaf' }] }), { title: 'root', nodes: [{ title: 'leaf', nodes: [] }] })
})

test('hidden and secret values are omitted from wire metadata and nested configuration', () => {
  const Config = Schema.object({
    users: Schema.dict(Schema.object({
      token: Schema.string().role('secret').default('field-secret'),
      internal: Schema.const('hidden-literal').hidden(),
      kind: Schema.string().disabled(),
      display: Schema.string(),
    })),
  }).default({ users: { a: { token: 'parent-secret', internal: 'hidden-literal', kind: 'initial', display: 'node' } } })
  const node = describeSchema(Config)
  assert.doesNotMatch(JSON.stringify(node), /field-secret|parent-secret|hidden-literal/)
  const raw = { users: { a: { token: 'before', internal: 'hidden-literal', kind: 'frozen', display: 'old' } } }
  assert.deepEqual(publicConfig(node, raw), { users: { a: { kind: 'frozen', display: 'old' } } })
  assert.deepEqual(mergeConfig(node, raw, { users: { a: { token: '', internal: 'changed', kind: 'changed', display: 'new' } } }),
    { users: { a: { token: 'before', internal: 'hidden-literal', kind: 'frozen', display: 'new' } } })
  assert.deepEqual(mergeConfig(node, raw, { users: { a: { token: 'updated', display: 'new' } } }),
    { users: { a: { token: 'updated', internal: 'hidden-literal', kind: 'frozen', display: 'new' } } })
})

test('unions and intersections do not expose an ambiguous protected field', () => {
  const Config = Schema.intersect([
    Schema.object({ title: Schema.string() }),
    Schema.union([
      Schema.object({ type: Schema.const('file'), value: Schema.string().hidden() }),
      Schema.object({ type: Schema.const('web'), value: Schema.string().role('password') }),
    ]),
  ])
  const node = describeSchema(Config)
  assert.deepEqual(publicConfig(node, { title: 'X', type: 'web', value: 'password' }), { title: 'X', type: 'web' })
  assert.deepEqual(mergeConfig(node, { type: 'file', value: 'keep' }, { type: 'file', value: 'inject' }), { type: 'file', value: 'keep' })
  assert.deepEqual(mergeConfig(node, { type: 'web', value: 'keep' }, { type: 'web', value: 'update' }), { type: 'web', value: 'update' })
  assert.throws(() => parseConfig(Config, { title: 'X', type: 'invalid', value: 'sensitive-at-error' }), error => {
    assert.doesNotMatch(String(error), /sensitive-at-error/)
    return true
  })
})

test('a plugin transform failure and a dictionary with private keys do not expose submitted secrets', () => {
  const Config = Schema.object({
    byToken: Schema.dict(Schema.string(), Schema.string().role('secret')),
    password: Schema.transform(Schema.string(), value => { throw new Error(`received ${value}`) }).role('password'),
  })
  const node = describeSchema(Config)
  const raw = { byToken: { 'private-key': 'labels' }, password: 'private-value' }
  assert.deepEqual(publicConfig(node, raw), {})
  assert.deepEqual(mergeConfig(node, raw, { byToken: { injected: 'labels' } }), raw)
  assert.throws(() => parseConfig(Config, raw), error => {
    assert.doesNotMatch(String(error), /private-value|private-key/)
    return true
  })
})

test('a structured discriminator keeps its sensitive branch private', () => {
  const schema = Schema.union([
    Schema.object({ mode: Schema.const({ source: 'private' }), token: Schema.string().role('secret') }),
    Schema.object({ mode: Schema.any(), token: Schema.string() }),
  ])
  const config = { mode: { source: 'private' }, token: 'stored-secret' }
  assert.deepEqual(parseConfig(schema, config), config)
  assert.deepEqual(publicConfig(describeSchema(schema), config), { mode: { source: 'private' } })
})

test('locked discriminators cannot be used to write hidden values', () => {
  const schema = Schema.intersect([
    Schema.object({ mode: Schema.union(['safe', 'other']).disabled() }),
    Schema.union([
      Schema.object({ mode: Schema.const('safe').required(), key: Schema.string().hidden() }),
      Schema.object({ mode: Schema.const('other').required(), key: Schema.string() }),
    ]),
  ])
  const current = { mode: 'safe', key: 'preserve' }
  const next = mergeConfig(describeSchema(schema), current, { mode: 'other', key: 'ignore' })
  assert.deepEqual(next, current)
  assert.deepEqual(parseConfig(schema, next), current)
})

test('old undeclared credentials remain private after a schema changes', () => {
  const current = describeSchema(Schema.object({ label: Schema.string() }))
  assert.deepEqual(publicConfig(current, { label: 'example', token: 'old-secret' }), { label: 'example' })
})

test('moving or removing array rows never copies another row’s secret', () => {
  const wire = describeSchema(Schema.array(Schema.object({ account: Schema.string(), token: Schema.string().role('secret') })))
  const alpha = { account: 'alpha', token: 'alpha-secret' }
  const beta = { account: 'beta', token: 'beta-secret' }
  assert.deepEqual(mergeConfig(wire, [alpha, beta], [{ account: 'beta' }]), [beta])
  assert.deepEqual(mergeConfig(wire, [alpha, beta], [{ account: 'beta' }, { account: 'alpha' }]), [beta, alpha])
  assert.throws(() => mergeConfig(wire, [alpha, beta], [{ account: 'new name' }, { account: 'beta' }]), /无法对应/)
})
