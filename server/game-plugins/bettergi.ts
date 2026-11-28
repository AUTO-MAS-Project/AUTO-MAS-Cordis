import { join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { configName, executableField, existingPath, nativeAdapter, optionalText, prepareExecutable, requiredText, windowsOnly } from './native.ts'
import { profileOption, profilesIn } from './profile-options.ts'

const betterGiProgram = (input: Input) => prepareExecutable(input, 'BetterGI.exe', ['bettergi.exe'])
const profilesDirectory = (path: string) => join(path, 'User', 'OneDragon')

export async function betterGiProfiles(input: Input) { return profilesIn(profilesDirectory((await betterGiProgram(input)).installRoot)) }

export async function betterGiLaunch(config: Input, account: Input) {
  const command = requiredText(config, 'command', 'BetterGI.exe')
  const cwd = requiredText(config, 'installRoot', 'BetterGI 安装目录')
  const profile = configName(optionalText(account, 'profile') || optionalText(config, 'profile'), '一条龙配置')
  // Upstream silently uses its selected profile if a supplied name is missing.
  await existingPath(join(profilesDirectory(cwd), `${profile}.json`), 'BetterGI 一条龙配置文件')
  return { command, cwd, args: ['startOneDragon', profile], logs: {
    directory: join(cwd, 'log'), filenames: /^better-genshin-impact\d{8}\.log$/u,
    success: /一条龙和配置组任务结束/u, closeOnCompletion: true,
  } }
}

export const bettergi: AdapterSpec = {
  id: 'bettergi', title: '原神 · BetterGI 原生一条龙', group: '游戏专项', supports: windowsOnly,
  description: '调用 BetterGI 0.45.3 以上的命名一条龙入口。请在 BetterGI 中设置任务及结束后退出。',
  scriptFields: [executableField('BetterGI.exe'), profileOption('profile', '默认一条龙配置名称', 'bettergi.profiles', 'command', true)],
  accountFields: [profileOption('profile', '一条龙配置名称覆盖（可选）', 'bettergi.profiles', 'scriptId')],
  prepare: async input => {
    const paths = await betterGiProgram(input)
    const config = { ...paths, profile: requiredText(input, 'profile', '一条龙配置名称') }
    await betterGiLaunch(config, {})
    return config
  },
  validateRun: async script => {
    const launch = await betterGiLaunch(script.adapterConfig as Input ?? {}, script.accountConfig as Input ?? {})
    await existingPath(launch.command, 'BetterGI.exe')
  },
  run: nativeAdapter(betterGiLaunch),
}
