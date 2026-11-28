import { link, mkdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { AdapterSpec } from '../adapters.ts'
import type { Input } from '../ui.ts'
import { configName, executableField, existingPath, nativeAdapter, optionalText, prepareExecutable, requiredText, windowsOnly } from './native.ts'
import { profileOption, profilesIn } from './profile-options.ts'
import { baahRecommended } from './baah-recommended.ts'

const baahProgram = (input: Input) => prepareExecutable(input, 'BAAH.exe', ['baah.exe'])
const configDirectory = (root: string) => join(root, 'BAAH_CONFIGS')

export async function baahProfiles(input: Input) { return profilesIn(configDirectory((await baahProgram(input)).installRoot)) }

export async function createBaahRecommended(input: Input) {
  const directory = configDirectory((await baahProgram(input)).installRoot)
  await mkdir(directory, { recursive: true })
  if ((await realpath(directory)).toLowerCase() !== directory.toLowerCase()) throw new Error('BAAH_CONFIGS 指向其他目录，请检查 BAAH 安装')
  const temporary = join(directory, `.mas-${randomUUID()}.tmp`)
  await writeFile(temporary, JSON.stringify(baahRecommended, null, 4) + '\n', { flag: 'wx', mode: 0o600 })
  try {
    for (let index = 1; ; index++) {
      const name = index === 1 ? '推荐配置' : `推荐配置_${index}`
      try {
        await link(temporary, join(directory, `${name}.json`))
        return name
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  } finally { await unlink(temporary) }
}

export async function blueArchiveLaunch(config: Input, account: Input) {
  const command = requiredText(config, 'command', 'BAAH.exe')
  const cwd = requiredText(config, 'installRoot', 'BAAH 安装目录')
  const profile = configName((optionalText(account, 'profile') || optionalText(config, 'profile')).replace(/\.json$/iu, ''), 'BAAH 配置')
  const filename = `${profile}.json`
  await existingPath(join(configDirectory(cwd), filename), 'BAAH 配置文件')
  return { command, cwd, args: [filename], logs: {
    directory: join(cwd, 'DATA', 'LOGS'), filenames: /^log_\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.txt$/u,
    success: /所有任务结束|All tasks are finished/u, failure: /运行出错:|Error occurred:/u, successClearsFailure: true,
  } }
}

export const baah: AdapterSpec = {
  id: 'baah', title: '蔚蓝档案 · BAAH 原生配置', group: '游戏专项', supports: windowsOnly,
  description: '运行 BAAH_CONFIGS 内的配置。用 BAAH 设置模拟器、任务和结束后自动退出。',
  scriptFields: [executableField('BAAH.exe'), profileOption('profile', '默认配置名称', 'baah.profiles', 'command', true)],
  accountFields: [profileOption('profile', 'BAAH 配置名称覆盖（可选）', 'baah.profiles', 'scriptId')],
  detailComponents: script => [{ type: 'form', title: '生成 BAAH 推荐配置', action: 'baah.recommended',
    fixed: { command: (script.adapterConfig as Input | undefined)?.command }, result: true, submitLabel: '生成推荐配置' }],
  prepare: async input => {
    const paths = await baahProgram(input)
    const config = { ...paths, profile: requiredText(input, 'profile', 'BAAH 配置名称') }
    await blueArchiveLaunch(config, {})
    return config
  },
  async validateRun(script) { await blueArchiveLaunch(script.adapterConfig as Input ?? {}, script.accountConfig as Input ?? {}) },
  run: nativeAdapter(blueArchiveLaunch),
}
