export type WorkflowInput = { kind: 'literal'; value: unknown } | { kind: 'output'; nodeId: string; pointer: string }

export type WorkflowNode = {
  id: string
  label: string
  position: { x: number; y: number }
  kind: 'script' | 'published'
  scriptId?: string
  accountId?: string
  nodeId?: string
  version?: number
  input?: WorkflowInput
  success?: string
  failure?: string
}

export type Workflow = {
  id: string
  name: string
  revision: number
  entry: string
  nodes: WorkflowNode[]
  schedule?: { times: string[]; weekdays: number[]; enabled?: boolean }
}

export type WorkflowSources = {
  scripts: { id: string; name: string; adapter: string; accounts: { id: string; name: string }[]; requiresAccount: boolean }[]
  published: { id: string; name: string; versions: number[] }[]
}

export type WorkflowStep = {
  nodeId: string
  label: string
  status: 'pending' | 'running' | 'success' | 'error' | 'cancelled' | 'skipped' | 'interrupted'
  runId?: string
  started?: string
  finished?: string
  input?: unknown
  output?: unknown
  error?: string
}

export type WorkflowRun = {
  id: string
  workflowId: string
  revision: number
  name: string
  trigger: 'manual' | 'daily'
  status: WorkflowStep['status'] | 'blocked'
  started: string
  finished?: string
  error?: string
  steps: WorkflowStep[]
}

export type WorkflowBranch = 'success' | 'failure'

export const workflowRoot = '/scheduler/workflows'
export const workflowHref = (id: string) => `${workflowRoot}/${encodeURIComponent(id)}`
export const workflowRunHref = (id: string) => `${workflowRoot}/runs/${encodeURIComponent(id)}`

export const workflowStates = {
  pending: { label: '待执行', type: 'info' },
  running: { label: '执行中', type: 'primary' },
  success: { label: '成功', type: 'success' },
  error: { label: '失败', type: 'danger' },
  cancelled: { label: '已取消', type: 'info' },
  skipped: { label: '未执行', type: 'info' },
  interrupted: { label: '已中断', type: 'warning' },
  blocked: { label: '执行受阻', type: 'warning' },
} as const

export const weekdays = [
  { value: 1, label: '周一' }, { value: 2, label: '周二' }, { value: 3, label: '周三' },
  { value: 4, label: '周四' }, { value: 5, label: '周五' }, { value: 6, label: '周六' }, { value: 0, label: '周日' },
]

export function newWorkflow(): Workflow {
  return { id: '', name: '新工作流', revision: 0, entry: '', nodes: [] }
}

export function newWorkflowNode(index: number): WorkflowNode {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('')
  return { id, label: `节点 ${index + 1}`, kind: 'script', position: { x: 36 + index % 3 * 255, y: 44 + Math.floor(index / 3) * 135 } }
}

export function workflowNodeName(node: WorkflowNode) {
  return node.label.trim() || '未命名节点'
}
