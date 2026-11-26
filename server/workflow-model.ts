import type { Row } from './storage.ts'

export const workflowCollections = ['workflows', 'workflow-runs'] as const

export type WorkflowInput = { kind: 'literal'; value: unknown } | { kind: 'output'; nodeId: string; pointer: string }
export type WorkflowNode = {
  id: string; label: string; position: { x: number; y: number }; kind: 'script' | 'published'
  scriptId?: string; accountId?: string; nodeId?: string; version?: number; input?: WorkflowInput
  success?: string; failure?: string
}
export type Workflow = Row & {
  name: string; revision: number; entry: string; nodes: WorkflowNode[]
  schedule?: { times: string[]; weekdays: number[]; enabled?: boolean }
}
export type WorkflowContext = { workflowId: string; workflowRunId: string; workflowNodeId: string }
export type WorkflowStep = {
  nodeId: string; label: string; status: 'pending' | 'running' | 'success' | 'error' | 'cancelled' | 'skipped' | 'interrupted'
  runId?: string; started?: string; finished?: string; input?: unknown; output?: unknown; error?: string
}
export type WorkflowRun = Row & {
  workflowId: string; revision: number; name: string; trigger: 'manual' | 'daily'
  status: 'running' | 'success' | 'error' | 'cancelled' | 'interrupted' | 'skipped' | 'blocked'
  started: string; finished?: string; error?: string; steps: WorkflowStep[]
  definition: Workflow
}

export function interruptWorkflowRun(run: WorkflowRun, error: string): WorkflowRun {
  return { ...run, status: 'interrupted', error, finished: new Date().toISOString(),
    steps: run.steps.map(step => ({ ...step, status: step.status === 'running' ? 'interrupted' : step.status === 'pending' ? 'skipped' : step.status })) }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}格式无效`)
  return value as Record<string, unknown>
}

function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 180) throw new Error(`请填写有效的${label}`)
  return value.trim()
}

function id(value: unknown, label: string): string {
  const key = string(value, label)
  if (!/^[\w-]+$/u.test(key)) throw new Error(`${label}标识无效`)
  return key
}

export function encodeWorkflowValue(value: unknown): string {
  const encoded = JSON.stringify(value)
  if (encoded === undefined || Buffer.byteLength(encoded) > 64 * 1024) throw new Error('节点输入必须是 64 KiB 以内的 JSON')
  return encoded
}

const validPointer = /^(?:\/(?:[^~/]|~[01])*)*$/u

export function readWorkflowOutput(output: unknown, pointer: string): unknown {
  for (const part of pointer.split('/').slice(1)) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (!output || typeof output !== 'object' || !Object.hasOwn(output, key) ||
        (Array.isArray(output) && !/^(?:0|[1-9]\d*)$/u.test(key))) throw new Error(`上游输出中找不到路径 ${pointer}`)
    output = (output as Record<string, unknown>)[key]
  }
  if (output === undefined) throw new Error('上游节点没有提供 JSON 输出')
  return output
}

function readInput(value: unknown): WorkflowInput | undefined {
  if (value === undefined) return undefined
  const input = record(value, '节点输入')
  if (input.kind === 'literal') return { kind: 'literal', value: JSON.parse(encodeWorkflowValue(input.value)) }
  if (input.kind !== 'output' || typeof input.pointer !== 'string' || !validPointer.test(input.pointer)) {
    throw new Error('请选择有效的输入来源和 JSON 路径')
  }
  return { kind: 'output', nodeId: id(input.nodeId, '上游节点'), pointer: input.pointer }
}

function readNode(value: unknown): WorkflowNode {
  const row = record(value, '流程节点')
  const label = string(row.label, '节点名称')
  try {
    const position = record(row.position, '节点位置')
    if (typeof position.x !== 'number' || typeof position.y !== 'number' || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
      throw new Error('节点位置无效')
    }
    if (row.kind !== 'script' && row.kind !== 'published') throw new Error('节点类型无效')
    const node: WorkflowNode = { id: id(row.id, '节点'), label, position: { x: position.x, y: position.y }, kind: row.kind }
    if (row.kind === 'script') {
      node.scriptId = id(row.scriptId, '托管')
      if (row.accountId) node.accountId = id(row.accountId, '账号')
    } else {
      node.nodeId = id(row.nodeId, '已发布节点')
      if (typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version < 1) throw new Error('请选择已发布版本')
      node.version = row.version
    }
    if (row.success) node.success = id(row.success, '成功出口')
    if (row.failure) node.failure = id(row.failure, '失败出口')
    const input = readInput(row.input)
    if (input) node.input = input
    return node
  } catch (error) { throw new Error(`${label}：${(error as Error).message}`) }
}

function readSchedule(value: unknown): Workflow['schedule'] {
  if (value === undefined) return undefined
  const schedule = record(value, '定时规则')
  if (!Array.isArray(schedule.times) || !schedule.times.length ||
      schedule.times.some(time => typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time))) {
    throw new Error('请填写有效的定时时刻')
  }
  if (!Array.isArray(schedule.weekdays) || schedule.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error('请选择有效的星期')
  }
  if (schedule.enabled !== undefined && typeof schedule.enabled !== 'boolean') throw new Error('定时规则的启用状态无效')
  return { times: [...new Set<string>(schedule.times)].sort(), weekdays: [...new Set<number>(schedule.weekdays)].sort(),
    ...(schedule.enabled === undefined ? {} : { enabled: schedule.enabled }) }
}

export function readWorkflow(value: unknown): Workflow {
  const row = record(value, '工作流')
  const name = string(row.name, '工作流名称')
  const workflowId = row.id ? id(row.id, '工作流') : ''
  if (typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0) throw new Error('工作流修订无效')
  if (!Array.isArray(row.nodes) || !row.nodes.length || row.nodes.length > 100) throw new Error('工作流须包含 1 到 100 个节点')
  const entry = id(row.entry, '起点')
  const nodes = row.nodes.map(readNode)
  const byId = new Map(nodes.map(node => [node.id, node]))
  if (byId.size !== nodes.length) throw new Error('工作流包含重复的节点 ID')
  if (!byId.has(entry)) throw new Error('请选择有效的起点')
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (node: WorkflowNode) => {
    if (visiting.has(node.id)) throw new Error(`${node.label}：工作流存在环路`)
    if (visited.has(node.id)) return
    visiting.add(node.id)
    for (const edge of [node.success, node.failure]) {
      if (!edge) continue
      const next = byId.get(edge)
      if (!next) throw new Error(`${node.label}：出口指向不存在的节点`)
      visit(next)
    }
    visiting.delete(node.id)
    visited.add(node.id)
  }
  visit(byId.get(entry)!)
  const unreachable = nodes.find(node => !visited.has(node.id))
  if (unreachable) throw new Error(`${unreachable.label}：从起点无法到达此节点`)
  const predecessors = (from: WorkflowNode, target: string, seen: Set<string>): boolean => {
    if (seen.has(from.id)) return false
    seen.add(from.id)
    return [from.success, from.failure].some(edge => edge && (edge === target || predecessors(byId.get(edge)!, target, seen)))
  }
  for (const node of nodes) {
    if (node.input?.kind !== 'output') continue
    const source = byId.get(node.input.nodeId)
    if (!source || !predecessors(source, node.id, new Set())) throw new Error(`${node.label}：输入须引用前序节点的输出`)
  }
  return { id: workflowId, name, revision: row.revision, entry, nodes, schedule: readSchedule(row.schedule) }
}
