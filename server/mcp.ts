import type { Context } from 'cordis'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import app from '../package.json' with { type: 'json' }
import { UiRegistry, type Input } from './ui.ts'

const tools = [
  { name: 'list_scripts', description: '列出可用脚本托管', operation: 'scripts.list', mutation: false },
  { name: 'list_queues', description: '列出调度队列', operation: 'queues.list', mutation: false },
  { name: 'list_history', description: '查看最近运行结果', operation: 'history.list', mutation: false },
  { name: 'get_run_logs', description: '按运行 ID 查看任务日志', operation: 'runs.logs', mutation: false, id: true },
  { name: 'run_script', description: '启动一个已配置的托管', operation: 'scripts.run', mutation: true, id: true },
  { name: 'run_queue', description: '启动一个已配置的调度队列', operation: 'queues.run', mutation: true, id: true },
  { name: 'stop_run', description: '停止指定 ID 的运行', operation: 'runs.stop', mutation: true, id: true },
]

export function mcp(ctx: Context) {
  const ui = ctx.get('mas.ui') as UiRegistry
  const handlerFor = (tool: typeof tools[number]) => (tool.mutation ? ui.actions : ui.queries).get(tool.operation)
  ui.route(ctx, '/mcp', async (request, response, input) => {
    const server = new Server({ name: 'cordis-mas', version: app.version }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.filter(tool => handlerFor(tool)).map(tool => ({
        name: tool.name, description: tool.description,
        inputSchema: { type: 'object', properties: tool.id ? { id: { type: 'string' } } : {}, required: tool.id ? ['id'] : [], additionalProperties: false },
      })),
    }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      const tool = tools.find(tool => tool.name === params.name)
      const handler = tool && handlerFor(tool)
      try {
        if (!tool || !handler) throw new Error('工具不可用')
        const args = (params.arguments ?? {}) as Input
        if (tool.id && (typeof args.id !== 'string' || !args.id.trim())) throw new Error('操作需要有效 ID')
        const value = await handler(tool.id ? { id: args.id } : {})
        return { content: [{ type: 'text', text: JSON.stringify(value ?? null) }] }
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] }
      }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once('close', () => { void server.close() })
    await server.connect(transport)
    await transport.handleRequest(request, response, input)
  })
}
