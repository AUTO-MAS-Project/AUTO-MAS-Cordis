import type { AdapterSpec } from '../adapters.ts'
import { planRun, type MaaRunInput } from '../maa/project.ts'
import type { Input } from '../ui.ts'
import { maaFlavorRuntime, matchesSelection, taskForEntry, type MaaProject } from './maafw-flavor.ts'
import { optionalText } from './native.ts'

const lifecycle = new Set(['StartUp', 'SwitchAccount', 'Close1999'])
const needsNavigation = new Set(['8bit', 'CritterCrash', 'MusesBoxStartParty', 'PreStormProtocolStart', 'CompleteInduction'])
const redeem = '自定义兑换码'
const redeemInput = '兑换码'

export function m9aAccountTask(entry: string) {
  return !lifecycle.has(entry) && !needsNavigation.has(entry)
}

function declaredInput(project: MaaProject, option: string, input: string) {
  const definition = project.options.get(option)
  if (definition?.type !== 'input' || !Array.isArray(definition.inputs)) return undefined
  return definition.inputs.find(field => field?.name === input && field.password !== true && field.pipeline_type === 'string')
}

export function m9aInput(project: MaaProject, input: MaaRunInput, account: Input, managedGame = false): MaaRunInput {
  if (project.name.toLowerCase() !== 'm9a') throw new Error('请选择 M9A 官方项目的 ProjectInterface V2 文件')
  const selection = planRun(project, { ...input, requiredOptions: undefined })
  const tasks = selection.tasks.filter(task => m9aAccountTask(task.entry))
  if (Array.isArray(account.tasks) && account.tasks.length && tasks.length !== selection.tasks.length) {
    throw new Error('M9A 账号队列包含由专项自动安排或需要交互的任务')
  }
  if (!tasks.length) throw new Error('M9A 队列没有可执行任务，请添加至少一个支持无人值守的上游任务')
  const selected = tasks.map(task => task.name)
  const options = { ...input.options }

  if (tasks.some(task => task.entry === 'redeem_code') && declaredInput(project, redeem, redeemInput)?.default === '占位') {
    const aliases = options[redeem] as Record<string, string> | undefined
    const code = aliases?.[redeemInput]
    if (code === undefined || code === '占位') options[redeem] = { ...aliases, [redeemInput]: '' }
  }

  const switchTask = taskForEntry(project, selection, 'SwitchAccount')
  const switchOption = switchTask?.option?.find(key => {
    const option = project.options.get(key)
    return option && matchesSelection(option, selection) && declaredInput(project, key, '账号')
  })
  const manualSwitch = selection.tasks.some(task => task.entry === 'SwitchAccount')
  const savedAccount = switchOption && (options[switchOption] as Record<string, string> | undefined)?.账号
  const nickname = optionalText(account, 'officialAccount') || (manualSwitch ? savedAccount?.trim() : '')
  if (nickname && selection.resource.name !== '官服') throw new Error('M9A 自动切换账号需要官服资源')
  if (nickname && (!switchTask || !switchOption)) throw new Error('当前 M9A 项目与控制方式未提供官服切号任务')

  const start = taskForEntry(project, selection, 'StartUp')
  const close = taskForEntry(project, selection, 'Close1999')
  if (nickname && switchTask && switchOption) {
    options[switchOption] = { ...options[switchOption] as Record<string, string> | undefined, 账号: nickname }
    selected.unshift(switchTask.name)
  }
  if (start) selected.unshift(start.name)
  if (close && !managedGame) selected.push(close.name)
  const decorated = { ...input, controller: selection.controller.name, resource: selection.resource.name, options, tasks: selected }
  planRun(project, decorated)
  return decorated
}

export const m9a: AdapterSpec = {
  id: 'm9a', title: '重返未来：1999 · M9A', group: '游戏专项',
  description: '运行 M9A 项目，按上游控制方式安排启动、官服切号与关闭任务。PC 端需先打开游戏。',
  ...maaFlavorRuntime('m9a', m9aInput, [
    { key: 'officialAccount', label: '官服切换目标账号（可选）', hint: '填 M9A 原生切号任务使用的账号名。此项仅用于官服资源。' },
  ]),
}
