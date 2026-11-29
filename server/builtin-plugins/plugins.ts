import { field, text, ui } from '../features.ts'
import type { Row } from '../storage.ts'
import type { Feature } from '../features.ts'

type PluginManager = {
  list(): Row[]; toggle(id: string, enabled?: boolean): Promise<unknown>;
  detail(id: string): Promise<unknown>; save(id: string, config: unknown): Promise<unknown>;
  inspect(id: string): Promise<unknown>;
  install(name: string, source: string): Promise<unknown>; uninstall(id: string): Promise<void>;
  workspaceOptions?: () => Promise<{ value: string; label: string }[]>;
  installWorkspace?: (folder: string) => Promise<unknown>;
  useVersion(id: string, version: string, archive?: string): Promise<unknown>; resetVersion(id: string): unknown;
}

export default function createFeature(): Feature {
  return { id: 'plugins', name: '插件中心', description: '控制当前发行版的 Cordis 组件', required: true, component: { inject: ['mas.ui', 'mas.plugins'], apply(ctx) {
    const manager = ctx.get('mas.plugins') as PluginManager
    ui(ctx).scope(ctx, { id: 'plugins', title: '插件配置', icon: 'plugins', description: '按分组管理插件、运行状态与配置', components: [
      { type: 'plugin-manager', title: '插件配置' },
      ...(manager.workspaceOptions ? [{
        type: 'form' as const, title: '登记工作区插件', action: 'plugins.workspace-register',
        fields: [
          field('folder', '工作区插件', { kind: 'select', source: 'plugins.workspace-options', required: true }),
          field('trusted', '信任此插件在后端执行', { kind: 'boolean' }),
        ],
        submitLabel: '登记插件',
      }] : []),
      { type: 'form', title: '登记本地插件', action: 'plugins.install', initial: { name: '新本地插件' }, fields: [field('name', '显示名称', { required: true }), field('source', '插件模块', { kind: 'hostpath', required: true, hint: '选择 JavaScript 或 Node.js 可直接运行的 TypeScript 模块。插件安装后初始停用。' }), field('trusted', '信任此模块在后端执行', { kind: 'boolean' })] },
      { type: 'form', title: '卸载本地插件', action: 'plugins.uninstall', fields: [field('id', '插件', { kind: 'select', source: 'plugins.externalOptions', required: true })] },
    ] }, {
      'plugins.list': () => manager.list(),
      'plugins.detail': input => manager.detail(text(input, 'id', '插件 ID')),
      ...(manager.workspaceOptions && { 'plugins.workspace-options': manager.workspaceOptions }),
      'plugins.externalOptions': () => manager.list().filter(plugin => plugin.group === 'external' || plugin.id.startsWith('local:workspace:'))
        .map(plugin => ({ value: plugin.id, label: `${plugin.packageName} · ${plugin.name}` })),
    }, {
      'plugins.toggle': input => manager.toggle(text(input, 'id', '插件 ID'), typeof input.enabled === 'boolean' ? input.enabled : undefined),
      'plugins.save': input => manager.save(text(input, 'id', '插件 ID'), input.config),
      'plugins.inspect': input => manager.inspect(text(input, 'id', '插件 ID')),
      'plugins.release-use': input => {
        if (input.confirmed !== true) throw new Error('请确认更换插件版本')
        return manager.useVersion(text(input, 'id', '插件 ID'), text(input, 'version', '版本号'),
          input.archive === undefined ? undefined : text(input, 'archive', '插件归档'))
      },
      'plugins.release-reset': input => manager.resetVersion(text(input, 'id', '插件 ID')),
      'plugins.install': input => {
        if (input.trusted !== true) throw new Error('请确认信任此插件')
        return manager.install(text(input, 'name', '名称'), text(input, 'source', '模块路径'))
      },
      'plugins.workspace-register': input => {
        if (input.trusted !== true) throw new Error('请确认信任此插件')
        if (!manager.installWorkspace) throw new Error('当前宿主未启用插件工作区')
        return manager.installWorkspace(text(input, 'folder', '插件目录'))
      },
      'plugins.uninstall': input => manager.uninstall(text(input, 'id', '插件 ID')),
    })
  } } }
}
