import type { Field, Input } from '../ui.ts'
import { srcStages } from './src-stages.ts'

const inherit = { value: '', label: '沿用原生配置' }
const disabled = { value: '-', label: '停用' }
const choices = {
  channel: [{ value: 'relic', label: '遗器' }, { value: 'material', label: '材料' }, { value: 'ornament', label: '饰品' }],
  relic: stageOptions('Cavern_of_Corrosion_'),
  material: stageOptions('Calyx_Golden_', 'Calyx_Crimson_', 'Stagnant_Shadow_'),
  ornament: stageOptions('Divergent_Universe_'),
  weekly: [disabled, ...stageOptions('Echo_of_War_')],
  universe: [disabled, ...stageOptions('Simulated_Universe_World_')],
  reservePower: [{ value: 'on', label: '启用' }, { value: 'off', label: '停用' }],
  useFuel: [{ value: 'on', label: '启用' }, { value: 'off', label: '停用' }],
}

function stageOptions(...prefixes: string[]) {
  return srcStages.filter(([key]) => prefixes.some(prefix => key.startsWith(prefix))).map(([value, label]) => ({ value, label }))
}

function option(key: keyof typeof choices, label: string): Field {
  return { key, label, kind: 'select', options: [inherit, ...choices[key]] }
}

export const srcSettingsFields: Field[] = [
  option('channel', '每日副本刷取类型'),
  option('relic', '遗器关卡'),
  option('material', '材料关卡'),
  option('ornament', '饰品关卡'),
  option('weekly', '历战余响'),
  option('universe', '模拟宇宙'),
  option('reservePower', '使用储备开拓力'),
  option('useFuel', '使用燃料'),
  { key: 'fuelReserve', label: '保留燃料数量', kind: 'number', hint: '留空沿用原生配置。' },
]

function object(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('SRC 原生配置结构无法识别')
  return value as Input
}

function section(parent: Input, key: string) {
  if (!Object.hasOwn(parent, key)) parent[key] = {}
  return object(parent[key])
}

export function updateSrcSettings(raw: string, input: Input) {
  const config = object(JSON.parse(raw.replace(/^\uFEFF/u, '')))
  const selected: Partial<Record<keyof typeof choices, string>> = {}
  for (const [key, options] of Object.entries(choices) as [keyof typeof choices, { value: string }[]][]) {
    const value = input[key]
    if (value === undefined || value === '') continue
    if (typeof value !== 'string' || !options.some(option => option.value === value)) throw new Error('SRC 配置包含无效的选项')
    selected[key] = value
  }
  const fuelReserve = input.fuelReserve
  if (fuelReserve !== undefined && (typeof fuelReserve !== 'number' || !Number.isInteger(fuelReserve) || fuelReserve < 0 || fuelReserve > 9999)) {
    throw new Error('保留燃料数量必须是 0–9999 之间的整数')
  }
  if (Object.keys(selected).length === 0 && fuelReserve === undefined) throw new Error('请选择要修改的 SRC 原生选项')

  const { relic, material, ornament, weekly, universe, reservePower, useFuel } = selected
  const selectedStages = [relic && 'relic', material && 'material', ornament && 'ornament'].filter(Boolean)
  const channel = selected.channel || (selectedStages.length === 1 ? selectedStages[0] : undefined)
  if (material?.startsWith('Stagnant_Shadow_') && channel !== 'material') {
    throw new Error('凝滞虚影只适用于日常材料副本，请将每日副本刷取类型设为材料')
  }
  if (channel || relic || material || ornament) {
    const dungeon = section(config, 'Dungeon')
    const settings = section(dungeon, 'Dungeon')
    const ornamentConfig = section(config, 'Ornament')
    const ornamentSettings = section(ornamentConfig, 'Ornament')
    if (channel) {
      section(dungeon, 'Scheduler').Enable = true
      ornamentSettings.UseStamina = channel === 'ornament'
      if (channel === 'ornament') section(ornamentConfig, 'Scheduler').Enable = true
    }
    const main = channel === 'relic' ? relic : channel === 'material' ? material : undefined
    if (main) settings.Name = main
    if (relic) settings.NameAtDoubleRelic = relic
    if (material && !material.startsWith('Stagnant_Shadow_')) settings.NameAtDoubleCalyx = material
    if (ornament) ornamentSettings.Dungeon = ornament
  }
  if (weekly) {
    const task = section(config, 'Weekly')
    section(task, 'Scheduler').Enable = weekly !== '-'
    if (weekly !== '-') section(task, 'Weekly').Name = weekly
  }
  if (universe) {
    const task = section(config, 'Rogue')
    section(task, 'Scheduler').Enable = universe !== '-'
    if (universe !== '-') section(task, 'RogueWorld').World = universe
  }
  if (reservePower || useFuel || fuelReserve !== undefined) {
    for (const kind of ['Dungeon', 'Ornament']) {
      const power = section(section(config, kind), 'TrailblazePower')
      if (reservePower) power.ExtractReservedTrailblazePower = reservePower === 'on'
      if (useFuel) power.UseFuel = useFuel === 'on'
      if (fuelReserve !== undefined) power.FuelReserve = fuelReserve
    }
  }
  return JSON.stringify(config, null, 2) + '\n'
}
