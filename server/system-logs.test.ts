import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from 'cordis'
import { SystemLogs } from './system-logs.ts'

test('system logs replay Cordis startup messages and detach with their plugin scope', async () => {
  const ctx = new Context()
  try {
    ctx.logger('loader').info('%s component %C', 'apply', 'webui')
    const logs = new SystemLogs(() => {})
    const plugin = await ctx.plugin({ apply(scope) { logs.attach(scope) } }).await()
    ctx.logger('fixture').debug('live diagnostic %d', 42)
    const { entries, cursor } = logs.read({})
    assert.deepEqual(entries.map(({ source, level, text }) => ({ source, level, text })), [
      { source: 'loader', level: 'info', text: 'apply component webui' },
      { source: 'fixture', level: 'debug', text: 'live diagnostic 42' },
    ])
    await plugin.dispose()
    ctx.logger('fixture').info('after disposal')
    assert.deepEqual(logs.read({ after: cursor }).entries, [])
  } finally { await ctx.fiber.dispose() }
})

test('bounded log queries advance their cursor and request replacement after eviction', async () => {
  const ctx = new Context()
  try {
    const logs = new SystemLogs(() => {}, 2)
    logs.attach(ctx)
    ctx.logger('first').info('alpha')
    const before = logs.read({ level: 'warn' })
    assert.deepEqual(before.entries, [])
    assert(before.cursor > 0)
    ctx.logger('second').warn('beta')
    const update = logs.read({ after: before.cursor, search: 'SECOND', level: 'warn' })
    assert.deepEqual(update.entries.map(row => row.text), ['beta'])
    assert.equal(update.reset, false)
    ctx.logger('third').info('gamma')
    ctx.logger('fourth').error('delta')
    const replaced = logs.read({ after: before.cursor })
    assert.equal(replaced.reset, true)
    assert.deepEqual(replaced.entries.map(row => row.text), ['gamma', 'delta'])
  } finally { await ctx.fiber.dispose() }
})

test('WebUI log projection masks named credentials and omits errors and structured data', async () => {
  const ctx = new Context()
  try {
    const logs = new SystemLogs(() => {})
    logs.attach(ctx)
    const logger = ctx.logger('fixture')
    logger.info('token=%s password: "%s" %o', 'private-token', 'private password', { hidden: 'private-object' })
    logger.warn(new Error('private-error'))
    logger.info('request Authorization: Bearer private-header')
    logger.info('url https://user:private-url@example.com/path')
    ctx.logger('hmr').warn('unlisted raw private-hmr')
    const text = logs.read({}).entries.map(row => row.text).join('\n')
    assert.doesNotMatch(text, /private-|private password/)
    assert.match(text, /token=\[已隐藏\]/)
    assert.match(text, /结构化参数/)
    assert.match(text, /异常详情/)
    assert.match(text, /https:\/\/\[已隐藏\]@example\.com/)
  } finally { await ctx.fiber.dispose() }
})
