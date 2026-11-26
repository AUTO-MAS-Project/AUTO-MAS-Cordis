export const runStatuses = {
  running: { label: '运行中', type: 'primary' },
  success: { label: '成功', type: 'success' },
  error: { label: '失败', type: 'danger' },
  cancelled: { label: '已取消', type: 'info' },
} as const

export type RunStatus = keyof typeof runStatuses
export type RunSummary = { id: string; name: string; status: RunStatus; started: string; finished?: string; error?: string }

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' })

export function formatRunDate(value: string) {
  return Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : value
}
