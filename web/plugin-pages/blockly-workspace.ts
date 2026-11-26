import * as Blockly from 'blockly'
import * as zhHans from 'blockly/msg/zh-hans'

export type WorkspaceState = Record<string, unknown>

const blocks = [
  { type: 'mas_input', message0: '节点输入', output: null, colour: 207, tooltip: '读取调用本节点时传入的 JSON 值。' },
  { type: 'mas_path', message0: '读取 %1 路径 %2', args0: [
    { type: 'input_value', name: 'VALUE' }, { type: 'field_input', name: 'PATH', text: 'value' },
  ], inputsInline: true, output: null, colour: 207, tooltip: '用点分隔键名。未连接输入值时，从节点输入读取。' },
  { type: 'mas_json', message0: 'JSON %1', args0: [
    { type: 'field_input', name: 'JSON', text: '{}' },
  ], output: null, colour: 207, tooltip: '将填写的 JSON 解析为值。' },
  { type: 'mas_object', message0: '对象 %1 添加键 %2 值 %3', args0: [
    { type: 'input_value', name: 'BASE' }, { type: 'field_input', name: 'KEY', text: 'result' },
    { type: 'input_value', name: 'VALUE' },
  ], inputsInline: true, output: null, colour: 207, tooltip: '在对象中添加一个键值。未连接对象时从空对象开始。' },
  { type: 'mas_log', message0: '输出日志 %1', args0: [{ type: 'input_value', name: 'VALUE' }],
    previousStatement: null, nextStatement: null, colour: 152 },
  { type: 'mas_return', message0: '返回结果 %1', args0: [{ type: 'input_value', name: 'VALUE' }],
    previousStatement: null, colour: 152 },
  { type: 'mas_fail', message0: '以错误结束 %1', args0: [{ type: 'input_value', name: 'VALUE' }],
    previousStatement: null, colour: 11 },
]

const blockItems = (types: string[]) => types.map(type => ({ kind: 'block' as const, type }))
const toolbox = {
  kind: 'categoryToolbox' as const,
  contents: [
    { kind: 'category' as const, name: '节点输入与输出', colour: '#386b91',
      contents: blockItems(['mas_input', 'mas_path', 'mas_object', 'mas_log', 'mas_return', 'mas_fail']) },
    { kind: 'category' as const, name: '数据', colour: '#527d70',
      contents: blockItems(['text', 'math_number', 'logic_boolean', 'logic_null', 'mas_json', 'lists_create_with']) },
    { kind: 'category' as const, name: '运算与分支', colour: '#705b9c',
      contents: blockItems(['math_arithmetic', 'logic_compare', 'controls_if']) },
  ],
}

export function exampleState(): WorkspaceState {
  return { blocks: { languageVersion: 0, blocks: [{
    type: 'mas_log', x: 28, y: 32,
    inputs: { VALUE: { block: { type: 'text', fields: { TEXT: 'Blockly 示例开始执行' } } } },
    next: { block: { type: 'mas_return', inputs: { VALUE: { block: { type: 'mas_input' } } } } },
  }] } }
}

function themeColors() {
  const style = getComputedStyle(document.documentElement)
  const token = (key: string, fallback: string) => style.getPropertyValue(`--mas-${key}`).trim() || fallback
  return {
    workspaceBackgroundColour: token('background', '#f4f6fb'),
    toolboxBackgroundColour: token('surface', '#ffffff'),
    toolboxForegroundColour: token('text', '#17233c'),
    flyoutBackgroundColour: token('surface', '#ffffff'),
    flyoutForegroundColour: token('text', '#17233c'),
    scrollbarColour: token('muted', '#5e6c84'),
    insertionMarkerColour: token('focus', '#7885fc'),
    cursorColour: token('focus', '#7885fc'),
  }
}

export function createBlocklyWorkspace(host: HTMLElement, onChange: () => void) {
  Blockly.setLocale(Object.fromEntries(Object.entries(zhHans).filter((entry): entry is [string, string] => typeof entry[1] === 'string')))
  Blockly.common.defineBlocksWithJsonArray(blocks.filter(block => !Blockly.Blocks[block.type]))
  let colours = themeColors()
  const theme = () => Blockly.Theme.defineTheme('masc-workspace', { name: 'masc-workspace',
    base: Blockly.Themes.Classic, componentStyles: colours })
  const workspace = Blockly.inject(host, {
    toolbox,
    theme: theme(),
    media: import.meta.url.includes('/api/ui/v1/views/') ? new URL(/* @vite-ignore */ 'media/', import.meta.url).href : '/blockly-media/',
    sounds: false,
    trashcan: false,
    maxBlocks: 300,
    zoom: { controls: false, wheel: false, pinch: true, minScale: 0.45, maxScale: 1.6, startScale: 0.85 },
    move: { scrollbars: true, drag: true, wheel: true },
    grid: { spacing: 24, length: 2, colour: colours.scrollbarColour, snap: false },
  })
  const change: Parameters<Blockly.WorkspaceSvg['addChangeListener']>[0] = event => {
    if (!event.isUiEvent) onChange()
  }
  workspace.addChangeListener(change)
  const resized = new ResizeObserver(() => Blockly.svgResize(workspace))
  resized.observe(host)
  const appearance = new MutationObserver(() => {
    const next = themeColors()
    if (JSON.stringify(colours) !== JSON.stringify(next)) {
      colours = next
      workspace.setTheme(theme())
    }
  })
  appearance.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-mas-mode'] })
  return {
    state: () => Blockly.serialization.workspaces.save(workspace) as WorkspaceState,
    size: () => workspace.getAllBlocks(false).length,
    zoom: (direction: number) => workspace.zoomCenter(direction),
    fit: () => workspace.zoomToFit(),
    load(state: WorkspaceState, recordUndo = false) {
      Blockly.serialization.workspaces.load(state, workspace, { recordUndo })
      if (!recordUndo) workspace.clearUndo()
      workspace.scrollCenter()
    },
    dispose() {
      appearance.disconnect()
      resized.disconnect()
      workspace.removeChangeListener(change)
      workspace.dispose()
    },
  }
}
