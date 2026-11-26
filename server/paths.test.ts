import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PathWorkspace } from './paths.ts'

test('browses and selects real host files and folders within configured roots', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'mas-path-browser-'))
  const root = join(scratch, 'allowed')
  const outside = join(scratch, 'outside')
  const picker = new PathWorkspace(join(scratch, 'data'), [root])
  try {
    await mkdir(join(root, 'project'), { recursive: true })
    await mkdir(outside)
    await writeFile(join(root, 'runner.exe'), 'binary')
    await symlink(outside, join(root, 'external'), process.platform === 'win32' ? 'junction' : 'dir')

    const roots = await picker.list({})
    assert.deepEqual(roots.entries.map(item => item.path), [await realpath(root)])
    const listing = await picker.list({ path: root })
    assert.deepEqual(listing.entries.map(item => item.name), ['project', 'runner.exe'])
    assert.deepEqual((await picker.list({ path: root, directory: true })).entries.map(item => item.name), ['project'])
    assert.deepEqual((await picker.list({ path: root, filters: ['.PNG', 'directory'] })).entries.map(item => item.name), ['project'])
    assert.deepEqual((await picker.list({ path: root, filters: ['.EXE', 'directory'] })).entries.map(item => item.name), ['project', 'runner.exe'])
    assert.equal((await picker.select({ path: join(root, 'runner.exe'), directory: false })).path, await realpath(join(root, 'runner.exe')))
    assert.equal((await picker.select({ path: join(root, 'project'), directory: true })).path, await realpath(join(root, 'project')))
    await assert.rejects(picker.select({ path: join(root, 'runner.exe'), directory: true }), /目录/)
    await assert.rejects(picker.select({ path: join(root, 'runner.exe'), filters: ['.png'] }), /格式/)
    await assert.rejects(picker.list({ path: join(root, 'external') }), /范围|链接/)
    await assert.rejects(picker.list({ path: `${root}/../outside` }), /路径|范围/)
    await assert.rejects(picker.select({ path: 'project', directory: true }), /绝对路径/)
    const created = await picker.createDirectory({ path: root, name: 'new project' })
    assert.equal(created.path, await realpath(join(root, 'new project')))
    await assert.rejects(picker.createDirectory({ path: root, name: 'new project' }), /已经存在/)
    await assert.rejects(picker.createDirectory({ path: root, name: '../escape' }), /目录名/)
    await assert.rejects(picker.createDirectory({ path: join(root, 'external'), name: 'escape' }), /链接/)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('finds real, type-matching host candidates by a filename hint without following links', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'mas-path-finder-'))
  const host = join(scratch, 'host')
  const picker = new PathWorkspace(scratch, [host])
  try {
    await mkdir(join(host, 'first'), { recursive: true })
    await mkdir(join(host, 'second', 'sample.exe'), { recursive: true })
    await mkdir(join(scratch, 'outside'))
    await writeFile(join(host, 'first', 'sample.exe'), 'one')
    await writeFile(join(scratch, 'outside', 'sample.exe'), 'outside')
    await symlink(join(scratch, 'outside'), join(host, 'external'), process.platform === 'win32' ? 'junction' : 'dir')

    const file = await realpath(join(host, 'first', 'sample.exe'))
    const folder = await realpath(join(host, 'second', 'sample.exe'))
    assert.deepEqual((await picker.find({ name: 'sample.exe' })).entries.map(item => item.path), [file])
    assert.deepEqual((await picker.find({ name: 'sample.exe', directory: true })).entries.map(item => item.path), [folder])
    assert.deepEqual((await picker.find({ name: 'sample.exe', filters: ['.png'] })).entries, [])
    assert.deepEqual((await picker.find({ name: 'unknown.exe' })).entries, [])
    await assert.rejects(picker.find({ name: 'first/sample.exe' }), /名称/)
    await assert.rejects(picker.find({ name: '../sample.exe' }), /名称/)
    assert.equal((await picker.createDirectory({ path: host, name: 'new-folder' })).path, join(await realpath(host), 'new-folder'))
    await assert.rejects(picker.createDirectory({ path: host, name: '../escape' }), /目录名/)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
