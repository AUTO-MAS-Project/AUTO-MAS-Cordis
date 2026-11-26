import { field, text, ui } from '../features.ts'
import type { Input } from '../ui.ts'
import type { Feature } from '../features.ts'

export default function createFeature(): Feature {
  return { id: 'maafw-projects', name: 'MaaFramework 项目预览', description: '查看项目支持的控制器、资源、任务和选项', component: { inject: ['mas.ui'], apply(ctx) {
    const inspect = async (input: Input) => (await import('../maa/index.ts')).inspectProject(text(input, 'projectPath', '项目目录'))
    ui(ctx).panel(ctx, 'maafw-projects', [
      { type: 'form', title: '预览 ProjectInterface 项目', action: 'maafw.inspect', result: true,
        fields: [field('projectPath', '后端主机上的项目目录', { required: true, kind: 'hostpath', directory: true })] },
    ], { 'maafw.inspect': inspect }, { 'maafw.inspect': inspect })
  } } }
}
