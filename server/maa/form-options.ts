import type { Context } from 'cordis'
import { text, ui } from '../features.ts'
import type { SchemaNode } from '../schema.ts'
import type { Input } from '../ui.ts'
import { inspectProject } from './project.ts'

type ChoiceKind = 'controllers' | 'resources' | 'tasks' | 'presets'
type ProjectPreview = Awaited<ReturnType<typeof inspectProject>>

function selected(project: ProjectPreview, input: Input, allowWin32Only: boolean) {
  const controllers = project.controllers.filter(item => item.supported && (!allowWin32Only || item.type === 'Win32'))
  const controller = typeof input.controller === 'string' && input.controller ? controllers.find(item => item.name === input.controller) : controllers[0]
  const resources = controller ? project.resources.filter(item => !item.controllers || item.controllers.includes(controller.name)) : []
  const resource = typeof input.resource === 'string' && input.resource ? resources.find(item => item.name === input.resource) : resources[0]
  return { controllers, controller, resources, resource }
}

export async function maaChoices(input: Input, kind: ChoiceKind, allowWin32Only = false) {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controllers, controller, resources, resource } = selected(project, input, allowWin32Only)
  if (kind === 'controllers') return controllers.map(item => ({ label: `${item.label} · ${item.type}`, value: item.name }))
  if (kind === 'resources') return resources.map(item => ({ label: item.label, value: item.name }))
  if (!controller || !resource) return []
  return project[kind].filter(item => (!item.controllers || item.controllers.includes(controller.name)) && (!item.resources || item.resources.includes(resource.name)))
    .map(item => ({ label: item.label, value: item.name }))
}

const safeKey = (name: string) => !['__proto__', 'constructor', 'prototype'].includes(name)

export async function maaOptionSchema(input: Input, allowWin32Only = false): Promise<SchemaNode> {
  const project = await inspectProject(text(input, 'projectPath', '项目目录'))
  const { controller, resource } = selected(project, input, allowWin32Only)
  const dict: Record<string, SchemaNode> = Object.create(null)
  for (const option of project.options) {
    if (!safeKey(option.name) || option.controllers && (!controller || !option.controllers.includes(controller.name)) ||
      option.resources && (!resource || !option.resources.includes(resource.name))) continue
    if (option.type === 'input') {
      const entries: [string, SchemaNode][] = option.inputs.filter(item => !item.password && safeKey(item.name)).map(item => [item.name,
        { type: 'string', meta: { title: item.label, default: item.default } }])
      if (entries.length) dict[option.name] = { type: 'object', dict: Object.fromEntries(entries), meta: { title: option.label } }
      continue
    }
    if (!['select', 'switch', 'checkbox'].includes(option.type) || !option.cases.length) continue
    const cases: SchemaNode = { type: 'union', list: option.cases.map(item => ({ type: 'const', value: item.name, meta: { description: item.label } })) }
    const meta = { title: option.label, default: option.defaultCase }
    dict[option.name] = option.type === 'checkbox' ? { type: 'array', inner: cases, meta } : { ...cases, meta }
  }
  return { type: 'object', dict }
}

export function registerMaaChoices(ctx: Context, id: string) {
  ctx.inject(['mas.ui'], scope => {
    const kinds: ChoiceKind[] = ['controllers', 'resources', 'tasks', 'presets']
    ui(scope).scope(scope, undefined, {
      ...Object.fromEntries(kinds.map(kind => [`${id}.${kind}`, (input: Input) => maaChoices(input, kind, id === 'mss')])),
      [`${id}.options`]: input => maaOptionSchema(input, id === 'mss'),
    })
  })
}
