import { mcp } from '../mcp.ts'
import type { Feature } from '../features.ts'

export default function createFeature(): Feature {
  return { id: 'mcp', name: 'MCP 工具', description: '公开已配置的托管、队列和运行记录', component: { inject: ['mas.ui'], apply: mcp } }
}
