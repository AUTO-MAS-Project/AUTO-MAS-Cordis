const colors = [
  '#161b22', '#f2757c', '#72ce95', '#e6c26d', '#80aaff', '#d49aef', '#6acee1', '#dbe2ee',
  '#8c99b1', '#ff999e', '#95e7b0', '#ffe090', '#abc5ff', '#e9baff', '#9de7f2', '#ffffff',
]

const escapeSequences = /(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)|(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c|$)|(?:\x1b\[|\x9b)([0-9:;]*m|[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e])|\x1b[\x20-\x2f]*[\x30-\x7e]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/gu

type LogStyle = {
  foreground?: string; background?: string; bold?: boolean; dim?: boolean
  italic?: boolean; underline?: boolean; reverse?: boolean; strike?: boolean
}
type Span = { start: number; end: number; className: string }

function palette(index: number): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return
  if (index < 16) return colors[index]
  if (index >= 232) {
    const gray = 8 + (index - 232) * 10
    return `rgb(${gray},${gray},${gray})`
  }
  const offset = index - 16
  const steps = [0, 95, 135, 175, 215, 255]
  return `rgb(${steps[Math.floor(offset / 36)]},${steps[Math.floor(offset / 6) % 6]},${steps[offset % 6]})`
}

function extendedColor(mode: number, channels: number[]) {
  if (mode === 5) return palette(channels[0])
  if (mode === 2 && channels.length === 3 && channels.every(value => Number.isInteger(value) && value >= 0 && value <= 255)) {
    return `rgb(${channels.join(',')})`
  }
}

function applyColorSequence(previous: LogStyle, sequence: string): LogStyle {
  let style = previous
  const fields = sequence.split(';')
  for (let index = 0; index < fields.length; index++) {
    const [code, mode, ...channels] = fields[index].split(':').map(Number)
    switch (code) {
      case 0: style = {}; break
      case 1: style.bold = true; break
      case 2: style.dim = true; break
      case 3: style.italic = true; break
      case 4: style.underline = mode !== 0; break
      case 7: style.reverse = true; break
      case 9: style.strike = true; break
      case 22: style.bold = style.dim = false; break
      case 23: style.italic = false; break
      case 24: style.underline = false; break
      case 27: style.reverse = false; break
      case 29: style.strike = false; break
      case 39: style.foreground = undefined; break
      case 49: style.background = undefined; break
      case 38:
      case 48: {
        const colorMode = mode ?? Number(fields[++index])
        const count = colorMode === 2 ? 3 : colorMode === 5 ? 1 : 0
        if (!count) break
        const values = mode === undefined ? fields.slice(index + 1, index + 1 + count).map(Number) : channels.slice(-count)
        if (mode === undefined) index += count
        const color = extendedColor(colorMode, values)
        if (color) style[code === 38 ? 'foreground' : 'background'] = color
        break
      }
      default:
        if (code >= 30 && code <= 37) style.foreground = colors[code - 30]
        else if (code >= 40 && code <= 47) style.background = colors[code - 40]
        else if (code >= 90 && code <= 97) style.foreground = colors[code - 82]
        else if (code >= 100 && code <= 107) style.background = colors[code - 92]
    }
  }
  return style
}

function declarations(style: LogStyle) {
  const foreground = style.reverse ? style.background ?? 'var(--mas-console)' : style.foreground
  const background = style.reverse ? style.foreground ?? 'var(--mas-console-text)' : style.background
  const decoration = [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' ')
  return [
    foreground && `color:${foreground}`, background && `background-color:${background}`,
    style.bold && 'font-weight:700', style.italic && 'font-style:italic', style.dim && 'opacity:0.7',
    decoration && `text-decoration:${decoration}`,
  ].filter(Boolean).join(';')
}

export function decodeLog(source: string) {
  const spans: Span[] = []
  const rules = new Map<string, string>()
  const input = source.replace(/\r\n?/gu, '\n')
  let text = ''
  let end = 0
  let style: LogStyle = {}

  function append(value: string) {
    if (!value) return
    const css = declarations(style)
    if (css) {
      // Class names derive from declarations made only from fixed strings and numeric colors.
      const className = rules.get(css) ?? `mas-ansi-${Array.from(css, character => character.codePointAt(0)!.toString(16)).join('')}`
      rules.set(css, className)
      spans.push({ start: text.length, end: text.length + value.length, className })
    }
    text += value
  }

  for (const match of input.matchAll(escapeSequences)) {
    append(input.slice(end, match.index))
    const command = match[1]
    if (command?.endsWith('m') && /^[0-9:;]*m$/u.test(command)) style = applyColorSequence(style, command.slice(0, -1))
    end = match.index + match[0].length
  }
  append(input.slice(end))
  return { text, spans, css: Array.from(rules, ([rule, name]) => `.mas-log-view .monaco-editor .${name}{${rule}}`).join('\n') }
}
