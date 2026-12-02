import { createBlocklyProjects, createPublishedNodes } from '../blockly.ts'
import { store, ui, type Feature, type FeatureRuntime } from '../features.ts'

export default function createFeature({ dataDir }: FeatureRuntime): Feature {
  return { id: 'blockly', name: 'Blockly 节点编辑器', description: '编排可复用节点，发布后可加入工作流。',
    component: { inject: ['mas.storage-core', 'mas.ui'], apply(ctx) {
      const database = store(ctx)
      const editor = createBlocklyProjects(database)
      const published = createPublishedNodes(database, dataDir)
      ui(ctx).scope(ctx, { id: 'blockly', path: '/blockly', view: 'builtin:blockly', title: 'Blockly 节点编辑器', icon: 'blockly', components: [] }, {
        'blockly.projects': () => editor.list(),
        'blockly.project': input => editor.get(input.id),
        'blockly.preview': input => editor.preview(input.workspace),
        'blockly.artifacts': () => published.list(),
      }, {
        'blockly.save': input => editor.save(input),
        'blockly.publish': input => editor.publish(input),
      })
    } },
  }
}
