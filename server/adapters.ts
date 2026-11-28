import type { Context } from 'cordis'
import { fileURLToPath } from 'node:url'
import type { Feature } from './features.ts'
import { Runner, runProcess, type Adapter, type Script } from './execution.ts'
import { generalResultRules, withGeneralResult } from './general-result.ts'
import type { Field, Input, UiRegistry } from './ui.ts'
import type { MaaRunInput } from './maa/project.ts'

export type AdapterSpec = {
  id: string; title: string; description: string; group?: string; icon?: string
  scriptFields: Field[]; accountFields?: Field[]; usesPlan?: boolean; run: Adapter
  prepare?: (input: Input) => Record<string, unknown> | Promise<Record<string, unknown>>
  validateRun?: (script: Script, signal?: AbortSignal) => void | Promise<void>
  supports?: () => string | undefined
}

export function optionalText(value: unknown) { return typeof value === 'string' ? value.trim() : '' }

export function textList(value: unknown): string[] {
  if (!value) return []
  const list = typeof value === 'string'
    ? value.trim().startsWith('[') ? JSON.parse(value) : value.split(/[\n,]+/).map(x => x.trim()).filter(Boolean)
    : value
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) throw new Error('请输入有效的字符串列表')
  return list
}

export class AdapterCatalog {
  private entries = new Map<string, AdapterSpec>()

  get(id: string) { return this.entries.get(id) }

  list() { return [...this.entries.values()] }

  register(spec: AdapterSpec) {
    if (this.entries.has(spec.id)) throw new Error(`专项已登记: ${spec.id}`)
    this.entries.set(spec.id, spec)
    return () => this.entries.delete(spec.id)
  }
}

export function adapterFeature(spec: AdapterSpec, options?: { inject?: string[]; provide?: string[]; apply?(ctx: Context): void; icon?: URL }): Feature {
  return { id: spec.id, name: spec.title, description: spec.description, adapter: true, component: {
    inject: ['mas.runner', 'mas.adapters', ...options?.inject ?? []],
    provide: options?.provide,
    apply(ctx: Context) {
      const catalog = ctx.get('mas.adapters') as AdapterCatalog
      const runner = ctx.get('mas.runner') as Runner
      const file = options?.icon
      let icon: string | undefined
      ctx.effect(() => {
        const deregister = catalog.register(file ? { ...spec, get icon() { return icon ?? spec.icon } } : spec)
        const removeRunner = runner.register(spec.id, (script, options) => {
          const unavailable = spec.supports?.()
          if (unavailable) throw new Error(unavailable)
          return spec.run(script, options)
        })
        return () => { removeRunner(); deregister() }
      })
      if (file) ctx.inject(['mas.ui'], scope => {
        const ui = scope.get('mas.ui') as UiRegistry
        if (!ui.image) return
        const url = ui.image(scope, `adapter-${spec.id}-icon`, fileURLToPath(file))
        scope.effect(() => {
          icon = url
          return () => { icon = undefined }
        })
      })
      options?.apply?.(ctx)
    },
  } }
}

const general: AdapterSpec = {
  id: 'general', title: '通用脚本', description: '运行本机程序或命令行脚本，可为每个账号补充参数。', group: '通用',
  scriptFields: [
    { key: 'command', label: '可执行文件', kind: 'hostpath', required: true },
    { key: 'args', label: '启动参数（JSON 数组）', kind: 'textarea', hint: '每个参数是独立项。带空格的路径请使用 JSON 字符串。' },
    { key: 'cwd', label: '工作目录', kind: 'hostpath', directory: true },
    { key: 'startupText', label: '启动确认日志（可选）', hint: '匹配一行中的固定文本后标记已启动。' },
    { key: 'startupTimeout', label: '启动确认时限（秒）', kind: 'number', default: 30, hint: '填写启动确认日志后生效。' },
    { key: 'successText', label: '成功日志（可选）', hint: '退出码为 0 且本轮日志包含该文本才算成功。' },
    { key: 'failureText', label: '失败日志（可选）', hint: '本轮日志出现该文本即终止并记录失败。' },
  ],
  accountFields: [{ key: 'args', label: '账号额外参数', kind: 'textarea', hint: '附加到托管的启动参数之后。' }],
  prepare: input => ({ command: optionalText(input.command), args: textList(input.args), cwd: optionalText(input.cwd), ...generalResultRules(input) }),
  run: (script, options) => withGeneralResult(script, options, runProcess),
}

export const maaFields: Field[] = [
  { key: 'projectPath', label: '项目目录', kind: 'hostpath', directory: true, required: true, hint: '包含 interface.json 的 ProjectInterface V2 项目。' },
  { key: 'controller', label: '控制器', hint: '留空时使用项目中首个可用控制器。' },
  { key: 'resource', label: '资源', hint: '留空时使用控制器的首个可用资源。' },
  { key: 'tasks', label: '任务名称（每行一项）', kind: 'textarea', hint: '留空时执行项目默认勾选的任务。' },
  { key: 'address', label: 'ADB 设备地址' },
  { key: 'adbPath', label: 'ADB 可执行文件', kind: 'hostpath' },
  { key: 'windowHandle', label: 'Win32 窗口句柄', kind: 'number' },
  { key: 'projectOptions', label: 'ProjectInterface 选项（JSON 对象）', kind: 'textarea' },
]

export async function prepareMaa(input: Input) {
  const projectPath = optionalText(input.projectPath)
  const controller = optionalText(input.controller) || undefined
  const resource = optionalText(input.resource) || undefined
  const tasks = textList(input.tasks)
  const raw = input.projectOptions
  const projectOptions: MaaRunInput['options'] = typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : typeof raw === 'object' && raw ? raw as MaaRunInput['options'] : undefined
  if (projectOptions && Array.isArray(projectOptions)) throw new Error('PI 选项必须为 JSON 对象')
  const { inspectProject, loadProject, planRun } = await import('./maa/project.ts')
  const schema = await inspectProject(projectPath)
  if (projectOptions) {
    for (const option of schema.options) {
      const values = projectOptions[option.name]
      if (!values || typeof values !== 'object' || Array.isArray(values)) continue
      if (option.inputs.some(input => input.password && Object.hasOwn(values, input.name))) throw new Error('当前版本无法安全保存 MaaFramework 密码选项')
    }
  }
  if (tasks.length || schema.tasks.some(task => task.defaultCheck) || projectOptions) {
    planRun(await loadProject(projectPath), { projectPath, controller, resource, tasks: tasks.length ? tasks : undefined, options: projectOptions })
  }
  return { projectPath, controller, resource, tasks, projectOptions, address: optionalText(input.address) || undefined,
    adbPath: optionalText(input.adbPath) || undefined, windowHandle: input.windowHandle ? Number(input.windowHandle) : undefined }
}

const runMaaProject: Adapter = async (script, config) => {
  const { runMaa } = await import('./maa/index.ts')
  const tasks = script.tasks as string[] | undefined
  await runMaa({ projectPath: optionalText(script.projectPath), controller: optionalText(script.controller) || undefined,
    resource: optionalText(script.resource) || undefined, tasks: tasks?.length ? tasks : undefined,
    adbPath: optionalText(script.adbPath) || undefined, address: optionalText(script.address) || undefined,
    windowHandle: script.windowHandle as number, options: script.projectOptions as MaaRunInput['options'] }, config)
}

export const runtimeAdapters: AdapterSpec[] = [general, {
  id: 'maafw', title: 'MaaFramework', description: '通过官方 Node SDK 运行 ProjectInterface V2 项目。', group: '通用',
  scriptFields: maaFields, usesPlan: true, prepare: prepareMaa, run: runMaaProject,
}]
