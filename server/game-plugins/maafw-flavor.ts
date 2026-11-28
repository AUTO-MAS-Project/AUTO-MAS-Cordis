import { maaFieldsFor, optionalText, prepareMaa, textList, type AdapterSpec } from '../adapters.ts'
import { runMaaSelected } from '../maa/native-runtime.ts'
import { loadProject, planRun, type MaaRunInput } from '../maa/project.ts'
import type { Input } from '../ui.ts'

export type MaaProject = Awaited<ReturnType<typeof loadProject>>
type Selection = Pick<ReturnType<typeof planRun>, 'controller' | 'resource'>
type Decorate = (project: MaaProject, input: MaaRunInput, account: Input, managedGame?: boolean) => MaaRunInput

export function matchesSelection(item: { controller?: string[]; resource?: string[] }, { controller, resource }: Selection) {
  return (!item.controller || item.controller.includes(controller.name)) && (!item.resource || item.resource.includes(resource.name))
}

export function taskForEntry(project: MaaProject, selection: Selection, entry: string) {
  return project.tasks.find(task => task.entry === entry && matchesSelection(task, selection))
}

function runInput(config: Input, plannedTasks?: unknown): MaaRunInput {
  const tasks = textList(plannedTasks ?? config.tasks)
  return {
    projectPath: optionalText(config.projectPath), controller: optionalText(config.controller) || undefined,
    resource: optionalText(config.resource) || undefined, preset: optionalText(config.preset) || undefined, tasks: tasks.length ? tasks : undefined,
    options: config.projectOptions as MaaRunInput['options'], adbPath: optionalText(config.adbPath) || undefined,
    address: optionalText(config.address) || undefined, windowHandle: config.windowHandle as number | undefined,
    adbServerPort: typeof config.adbServerPort === 'number' ? config.adbServerPort : undefined,
    agentPython: optionalText(config.agentPython) || undefined,
    agentNodeRoot: optionalText(config.agentNodeRoot) || undefined,
    nativePython: optionalText(config.nativePython) || undefined, nativeLibraries: optionalText(config.nativeLibraries) || undefined,
  }
}

export function maaFlavorRuntime(id: string, decorate: Decorate): Pick<AdapterSpec, 'usesPlan' | 'scriptFields' | 'prepare' | 'run'> {
  return {
    usesPlan: true,
    scriptFields: maaFieldsFor(id).map(field => field.key === 'tasks' ? {
      ...field, hint: '留空时使用项目预设或默认任务。账号可以通过任务计划覆盖此列表。',
    } : field),
    prepare: async values => {
      const config = await prepareMaa(values)
      const project = await loadProject(config.projectPath)
      decorate(project, runInput(config), {})
      return { ...config, installRoot: project.directory }
    },
    run: async (script, options) => {
      options.signal.throwIfAborted()
      const input = runInput({ ...script, ...script.adapterConfig as Input | undefined }, script.tasks)
      const project = await loadProject(input.projectPath)
      const decorated = decorate(project, { ...input, projectPath: project.path }, script.accountConfig as Input ?? {}, Boolean(script.gameId))
      await runMaaSelected(decorated, options)
    },
  }
}
