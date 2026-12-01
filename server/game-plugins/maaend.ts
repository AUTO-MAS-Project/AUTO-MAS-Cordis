import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import { loadProject } from '../maa/project.ts'
import type { Input } from '../ui.ts'
import { assertWindowsProgramIdle, executableField, prepareExecutable, runObservedProcess, windowsOnly, type NativeObservation } from './native.ts'
import { nativeConfigurationComponents, readNativeConfigurationFile } from './native-config.ts'

export const maaEndProgram = (input: Input) => prepareExecutable(input, 'MaaEnd.exe', ['maaend.exe'])

const configuration = (root: string) => ({ directory: join(root, 'config'), file: 'mxu-MaaEnd.json' })

export async function maaEndNativeConfiguration(input: Input) {
  const { command, installRoot: root } = await maaEndProgram(input)
  return { root, ...configuration(root), command }
}

function object(value: unknown): Input | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Input : undefined
}

function decodeInstances(raw: string) {
  const config = object(JSON.parse(raw.replace(/^\uFEFF/u, '')))
  if (!config || !Array.isArray(config.instances)) throw new Error('MaaEnd 原生配置缺少实例列表')
  const names = new Set<string>()
  const instances = config.instances.map(value => {
    const item = object(value)
    const name = item?.name
    if (!item || typeof name !== 'string' || !name.trim() || /[\u0000-\u001f]/u.test(name)) throw new Error('MaaEnd 实例名称无效')
    if (names.has(name)) throw new Error(`MaaEnd 实例名称重复：${name}`)
    names.add(name)
    const { customName } = item
    const label = typeof customName === 'string' && customName.trim() ? `${customName}（${name}）` : name
    return { value: name, label, item }
  })
  return { config, instances }
}

async function savedInstances(root: string) {
  try { return decodeInstances(await readNativeConfigurationFile({ root, ...configuration(root) })).instances }
  catch (error) { throw new Error('无法读取 MaaEnd 原生配置。请先在 MaaEnd 中建立实例并保存。', { cause: error }) }
}

function nativeTasks(raw: string, name: unknown) {
  const { config, instances } = decodeInstances(raw)
  const item = instances.find(instance => instance.value === name)?.item
  if (!item || !Array.isArray(item.tasks) || item.tasks.length > 1000) throw new Error('所选 MaaEnd 实例的任务列表无法读取')
  const controller = typeof item.controllerName === 'string' && item.controllerName ? item.controllerName : undefined
  const tasks = item.tasks.map((value, index) => {
    const task = object(value)
    if (!task || typeof task.taskName !== 'string' || !task.taskName.trim() || typeof task.enabled !== 'boolean') {
      throw new Error('MaaEnd 原生任务格式无效')
    }
    return { task, index, enabled: task.enabled, label: displayName(task.customName) ?? displayName(task.taskName)! }
  })
  const revision = createHash('sha256').update(JSON.stringify([name, raw])).digest('hex')
  return { config, controller, tasks, revision }
}

export function maaEndTaskChoices(raw: string, name: string) {
  const { tasks, revision } = nativeTasks(raw, name)
  return tasks.map(({ index, label, enabled }) => ({
    value: `${revision}:${index}`, label: `${index + 1}. ${label} · ${enabled ? '已启用' : '已停用'}`,
  }))
}

export function updateMaaEndTask(raw: string, input: Input) {
  const { config, controller, tasks, revision } = nativeTasks(raw, input.instance)
  if (input.taskEnabled !== 'on' && input.taskEnabled !== 'off') throw new Error('请选择 MaaEnd 任务的新状态')
  const choice = typeof input.task === 'string' && /^([a-f0-9]{64}):(\d{1,4})$/u.exec(input.task)
  if (!choice || choice[1] !== revision) throw new Error('MaaEnd 原生任务已变化，请刷新后保存')
  const entry = tasks[Number(choice[2])]
  if (!entry) throw new Error('所选 MaaEnd 原生任务不存在')
  const enabled = input.taskEnabled === 'on'
  entry.task.enabled = enabled
  if (controller) entry.task.enabledByController = { ...object(entry.task.enabledByController), [controller]: enabled }
  return JSON.stringify(config, null, 2) + '\n'
}

export async function maaEndInstances(installRoot: string) {
  return (await savedInstances(installRoot)).map(({ value, label }) => ({ value, label }))
}

async function savedInstance(root: string, name: unknown) {
  const found = (await savedInstances(root)).find(item => item.value === name)
  if (!found) throw new Error('所选 MaaEnd 实例不存在，请在 MaaEnd 中确认实例名称')
  return found
}

export async function maaEndLaunch(config: Input, account: Input) {
  const { command, installRoot: cwd } = await maaEndProgram(config)
  const selected = await savedInstance(cwd, account.instance || config.instance)
  return { command, cwd, args: ['--autostart', `--instance=${selected.value}`, '--quit-after-run'], instance: selected.value }
}

const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const scheduleTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u
const displayName = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 180) : undefined

// MXU SavedTask / SavedInstance / SchedulePolicy. Show recorded values only; a changed shape makes the preview unavailable.
export async function maaEndNativePlan(config: Input, instance?: string) {
  const { installRoot } = await maaEndProgram(config)
  const { item, label } = await savedInstance(installRoot, instance || config.instance)
  if (!Array.isArray(item.tasks) || item.tasks.length > 1000) throw new Error('MaaEnd 实例任务列表格式无效')
  const policies = item.schedulePolicies ?? []
  if (!Array.isArray(policies) || policies.length > 1000) throw new Error('MaaEnd 实例定时策略格式无效')
  let project: Awaited<ReturnType<typeof loadProject>> | undefined
  try { project = await loadProject(join(installRoot, 'interface.json'), { confined: true }) }
  catch {
    // Instance tasks remain recognizable by their saved task names when the release catalog is unavailable.
  }
  const titles = new Map(project?.tasks.map(task => [task.name, project?.translate(task.label, task.name)]))
  const controller = typeof item.controllerName === 'string' ? item.controllerName : undefined
  const tasks = item.tasks.map((value, index) => {
    const task = object(value)
    if (!task || typeof task.taskName !== 'string' || !task.taskName.trim() || typeof task.enabled !== 'boolean') {
      throw new Error(`MaaEnd 第 ${index + 1} 项原生任务格式无效`)
    }
    const choices = object(task.enabledByController)
    const selected = controller && choices && Object.hasOwn(choices, controller) ? choices[controller] : undefined
    if (selected !== undefined && typeof selected !== 'boolean') throw new Error(`MaaEnd 第 ${index + 1} 项任务勾选状态无效`)
    return {
      instance: label, type: `任务 ${index + 1}`, name: displayName(task.customName) ?? displayName(titles.get(task.taskName)) ?? displayName(task.taskName),
      status: task.enabled ? '已勾选' : '未勾选', details: controller,
    }
  })
  const schedules = policies.map((value, index) => {
    const policy = object(value)
    const name = displayName(policy?.name)
    if (!policy || !name || typeof policy.enabled !== 'boolean' || !Array.isArray(policy.weekdays)
      || !policy.weekdays.every(day => Number.isInteger(day) && day >= 0 && day < weekdays.length)
      || !Array.isArray(policy.times) || !policy.times.every(time => typeof time === 'string' && scheduleTime.test(time))) {
      throw new Error(`MaaEnd 第 ${index + 1} 项定时策略格式无效`)
    }
    const details = [policy.weekdays.map(day => weekdays[day]).join('、'), policy.times.join('、')].filter(Boolean).join(' · ')
    return { instance: label, type: '定时策略', name, status: policy.enabled ? '已启用' : '已停用', details }
  })
  const notes = !project && tasks.length ? [{ instance: label, type: '任务目录', name: '使用保存的任务名称', status: '目录不可读' }] : []
  return [...notes, ...tasks, ...schedules]
}

export function maaEndObservation(): NativeObservation {
  const tasks = new Map<string, number>()
  let completed = 0
  let terminal = false
  let failure: string | undefined
  return {
    consume(line, source) {
      if (/kind:\s*tasks-completed\s*$/u.test(line)) terminal = true
      if (/没有(?:可以启动|启用|可执行)的?任务|任务启动失败|资源加载失败|resolution check failed/iu.test(line)) {
        failure ??= line.slice(0, 400)
      }
      if (source === 'file') return
      const match = /任务(开始|完成|失败)[:：]\s*(.+?)\s*$/u.exec(line)
      if (!match) return
      const [, action, name] = match
      const pending = tasks.get(name) ?? 0
      if (action === '开始') tasks.set(name, pending + 1)
      if (action === '完成' && pending) {
        if (pending === 1) tasks.delete(name)
        else tasks.set(name, pending - 1)
        completed++
      }
      if (action === '失败') failure ??= `MaaEnd 任务失败：${name}`
    },
    get complete() { return terminal || failure !== undefined },
    finish(processError) {
      if (failure) throw new Error(failure)
      if (processError) throw processError
      if (tasks.size) throw new Error(`MaaEnd 未报告以下任务的完成结果：${[...tasks.keys()].join('、')}`)
      if (!terminal || !completed) throw new Error('MaaEnd 未报告本轮任务结果或队列结束')
    },
  }
}

export const maaend: AdapterSpec = {
  id: 'maaend', title: '明日方舟：终末地 · MaaEnd', group: '游戏专项', supports: windowsOnly,
  description: '运行已在 MaaEnd 中建好的原生实例。游戏、控制器、账号与任务沿用对应实例的设置。',
  scriptFields: [executableField('MaaEnd.exe'), { key: 'instance', label: '默认 MaaEnd 实例', kind: 'select', source: 'maaend.instances', sourceBy: 'command', required: true }],
  accountFields: [{ key: 'instance', label: 'MaaEnd 实例覆盖（可选）', kind: 'select', source: 'maaend.instances', sourceBy: 'scriptId' }],
  detailComponents: script => [{
    type: 'table', title: 'MaaEnd 原生任务计划', query: 'maaend.native.plan', queryInput: { scriptId: script.id },
    fixed: { scriptId: script.id }, initial: { instance: (script.adapterConfig as Input | undefined)?.instance }, submitLabel: '查看实例计划',
    fields: [{ key: 'instance', label: 'MaaEnd 实例', kind: 'select', source: 'maaend.instances', sourceBy: 'scriptId' }],
    columns: [{ key: 'instance', label: '实例' }, { key: 'type', label: '计划项' }, { key: 'name', label: '名称' },
      { key: 'status', label: '已保存状态' }, { key: 'details', label: '控制器或执行时间' }],
  }, {
    type: 'form', title: '编辑 MaaEnd 原生任务', action: 'maaend.native.edit', fixed: { scriptId: script.id },
    initial: { instance: (script.adapterConfig as Input | undefined)?.instance }, submitLabel: '保存原生任务状态',
    fields: [
      { key: 'instance', label: '要编辑的 MaaEnd 实例', kind: 'select', source: 'maaend.instances', sourceBy: 'scriptId', required: true },
      { key: 'task', label: '实例中的任务', kind: 'select', source: 'maaend.native.tasks', sourceBy: 'instance', sourceInputs: ['scriptId'], required: true },
      { key: 'taskEnabled', label: '当前控制器的任务状态', kind: 'select', required: true,
        options: [{ value: 'on', label: '启用' }, { value: 'off', label: '停用' }] },
      { key: 'confirmed', label: '确认修改此原生实例', kind: 'boolean', hint: '使用该实例的账号下次运行时会采用此设置。' },
    ],
  }, ...nativeConfigurationComponents('maaend', script)],
  prepare: async input => {
    const launch = await maaEndLaunch(input, {})
    return { command: launch.command, installRoot: launch.cwd, instance: launch.instance }
  },
  async validateRun(script) { await maaEndLaunch(script.adapterConfig as Input, script.accountConfig as Input ?? {}) },
  async run(script, options) {
    const launch = await maaEndLaunch(script.adapterConfig as Input, script.accountConfig as Input ?? {})
    await assertWindowsProgramIdle(launch.command, options.signal)
    const files = { directory: join(launch.cwd, 'debug'), filenames: /^\d{4}-\d{2}-\d{2}-[1-9]\d*\.log$/u }
    await runObservedProcess({ ...script, ...launch }, options, files, maaEndObservation(), true)
  },
}
