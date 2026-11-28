import { delimiter, join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { directoryField, existingPath, nativeAdapter, requiredText, windowsOnly } from './native.ts'
import { nativeConfigurationComponents, type NativeConfigurationSource } from './native-config.ts'

async function whimboxLaunch(config: Input) {
  const cwd = requiredText(config, 'installRoot', '奇想盒安装目录')
  const pythonRoot = join(cwd, 'python-embedded')
  const command = await existingPath(join(pythonRoot, 'python.exe'), '奇想盒内置 Python')
  return {
    command, cwd, args: ['-s', '-m', 'whimbox.main', 'startOneDragon'],
    env: { PYTHONHOME: pythonRoot, PATH: `${pythonRoot}${delimiter}${process.env.PATH ?? ''}` },
    logs: { directory: join(cwd, 'logs'), filenames: /^whimbox-\d{4}-\d{2}-\d{2}\.log$/u,
      success: /任务结果如下[：:]/u, terminal: /任务结束，程序退出/u, failure: /请用管理员权限运行/u },
  }
}

export async function whimboxNativeConfiguration(input: Input): Promise<NativeConfigurationSource> {
  const root = await existingPath(requiredText(input, 'installRoot', '奇想盒安装目录'), '奇想盒安装目录', true)
  const backend = await whimboxLaunch({ installRoot: root })
  const command = await existingPath(join(root, 'whimbox_app.exe'), '奇想盒应用 whimbox_app.exe')
  return { root, directory: join(root, 'configs'), file: 'config.json', command, additionalPrograms: [backend.command], confirmOpen: true }
}

export const whimbox: AdapterSpec = {
  id: 'whimbox', title: '无限暖暖 · 奇想盒无头一条龙', group: '游戏专项', supports: windowsOnly,
  description: '用奇想盒内置 Python 启动原生一条龙。游戏、任务与账号在奇想盒配置，执行进程需管理员权限。',
  scriptFields: [directoryField('installRoot', '奇想盒安装目录')],
  detailComponents: script => nativeConfigurationComponents('whimbox', script, { confirmOpen: '允许奇想盒按原生设置启动，原生自启动配置可能直接开始一条龙' }),
  prepare: async input => {
    const config = { installRoot: await existingPath(requiredText(input, 'installRoot', '奇想盒安装目录'), '奇想盒安装目录', true) }
    await whimboxLaunch(config)
    return config
  },
  run: nativeAdapter(whimboxLaunch),
}
