// Pure TypeScript ISO/IEC 18004 QR Code encoder (Byte mode, EC level M, Versions 1-16).

type VersionSpec = {
  version: number
  ecPerBlock: number
  g1Blocks: number
  g1Data: number
  g2Blocks: number
  g2Data: number
  alignments: readonly number[]
}

const VERSIONS: readonly VersionSpec[] = [
  { version: 1, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignments: [] },
  { version: 2, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignments: [6, 18] },
  { version: 3, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignments: [6, 22] },
  { version: 4, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignments: [6, 26] },
  { version: 5, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignments: [6, 30] },
  { version: 6, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignments: [6, 34] },
  { version: 7, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignments: [6, 22, 38] },
  { version: 8, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignments: [6, 24, 42] },
  { version: 9, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignments: [6, 26, 46] },
  { version: 10, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignments: [6, 28, 50] },
  { version: 11, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, alignments: [6, 30, 54] },
  { version: 12, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, alignments: [6, 32, 58] },
  { version: 13, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38, alignments: [6, 34, 62] },
  { version: 14, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41, alignments: [6, 26, 46, 66] },
  { version: 15, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42, alignments: [6, 26, 48, 70] },
  { version: 16, ecPerBlock: 28, g1Blocks: 7, g1Data: 45, g2Blocks: 3, g2Data: 46, alignments: [6, 26, 50, 74] },
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let value = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = value
    GF_LOG[value] = i
    value = value << 1
    if (value & 0x100) value ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], root)
    }
    poly = next
  }
  return poly
}

function rsEncode(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount)
  const remainder = new Uint8Array(ecCount)
  for (const byte of data) {
    const factor = byte ^ remainder[0]
    remainder.copyWithin(0, 1)
    remainder[ecCount - 1] = 0
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) remainder[i] ^= gfMul(gen[i + 1], factor)
    }
  }
  return remainder
}

function dataCapacity(spec: VersionSpec): number {
  return spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSIONS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const maxDataBytes = Math.floor((dataCapacity(spec) * 8 - 4 - countBits) / 8)
    if (byteLength <= maxDataBytes) return spec
  }
  throw new Error('二维码内容过长，超出支持的容量上限')
}

function buildCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const capacity = dataCapacity(spec)
  const bits: number[] = []
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i--) bits.push((value >>> i) & 1)
  }
  pushBits(0b0100, 4) // Byte mode
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const byte of bytes) pushBits(byte, 8)
  const totalBits = capacity * 8
  const terminator = Math.min(4, totalBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)
  const data = new Uint8Array(capacity)
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b]
    data[i] = byte
  }
  const padBytes = [0xec, 0x11]
  for (let i = bits.length / 8, p = 0; i < capacity; i++, p = 1 - p) data[i] = padBytes[p]

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let i = 0; i < spec.g1Blocks; i++) {
    const block = data.subarray(offset, offset + spec.g1Data)
    dataBlocks.push(block)
    ecBlocks.push(rsEncode(block, spec.ecPerBlock))
    offset += spec.g1Data
  }
  for (let i = 0; i < spec.g2Blocks; i++) {
    const block = data.subarray(offset, offset + spec.g2Data)
    dataBlocks.push(block)
    ecBlocks.push(rsEncode(block, spec.ecPerBlock))
    offset += spec.g2Data
  }

  const maxData = Math.max(spec.g1Data, spec.g2Data)
  const interleaved = new Uint8Array(capacity + (spec.g1Blocks + spec.g2Blocks) * spec.ecPerBlock)
  let cursor = 0
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) interleaved[cursor++] = block[i]
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) interleaved[cursor++] = block[i]
  }
  return interleaved
}

function formatBits(mask: number): number {
  const data = (0b00 << 3) | (mask & 7) // EC level M = 00
  let rem = data << 10
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x537 << (bit - 10)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version: number): number {
  let rem = version << 12
  for (let bit = 17; bit >= 12; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x1f25 << (bit - 12)
  }
  return (version << 12) | rem
}

function maskBit(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0
    case 1: return row % 2 === 0
    case 2: return col % 3 === 0
    case 3: return (row + col) % 3 === 0
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
  }
}

function createBaseMatrix(spec: VersionSpec) {
  const size = spec.version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const reserved: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const set = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return
    modules[r][c] = dark
    reserved[r][c] = true
  }

  const finder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const border = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const center = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        set(top + dr, left + dc, inside && (border || center))
      }
    }
  }
  finder(0, 0)
  finder(0, size - 7)
  finder(size - 7, 0)

  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  for (const r of spec.alignments) {
    for (const c of spec.alignments) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 8) || (r >= size - 8 && c <= 8)) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1)
        }
      }
    }
  }

  // Reserve format info strips and dark module.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      reserved[8][i] = true
      reserved[i][8] = true
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = true
    reserved[size - 1 - i][8] = true
  }
  set(spec.version * 4 + 9, 8, true)

  if (spec.version >= 7) {
    const bits = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = Boolean((bits >>> i) & 1)
      const a = Math.floor(i / 3)
      const b = size - 11 + (i % 3)
      set(a, b, dark)
      set(b, a, dark)
    }
  }

  return { size, modules, reserved }
}

function writeFormat(modules: boolean[][], mask: number) {
  const size = modules.length
  const bits = formatBits(mask)
  const bit = (i: number) => Boolean((bits >>> i) & 1)
  for (let i = 0; i <= 5; i++) modules[8][i] = bit(14 - i)
  modules[8][7] = bit(8)
  modules[8][8] = bit(7)
  modules[7][8] = bit(6)
  for (let i = 0; i <= 5; i++) modules[5 - i][8] = bit(5 - i)
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i)
  for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = bit(14 - i)
}

function placeData(modules: boolean[][], reserved: boolean[][], codewords: Uint8Array, mask: number) {
  const size = modules.length
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--
    for (let offset = 0; offset < size; offset++) {
      const row = upward ? size - 1 - offset : offset
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc
        if (reserved[row][c]) continue
        let dark = false
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3]
          dark = Boolean((byte >>> (7 - (bitIndex & 7))) & 1)
          bitIndex++
        }
        modules[row][c] = maskBit(mask, row, c) ? !dark : dark
      }
    }
    upward = !upward
  }
}

function penalty(modules: boolean[][]): number {
  const size = modules.length
  let score = 0
  const finderA = [true, false, true, true, true, false, true, false, false, false, false]
  const finderB = [false, false, false, false, true, false, true, true, true, false, true]

  const linePenalty = (line: boolean[]) => {
    let runColor = line[0]
    let runLen = 1
    for (let i = 1; i < size; i++) {
      if (line[i] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = line[i]
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
    for (let i = 0; i <= size - 11; i++) {
      let matchA = true
      let matchB = true
      for (let k = 0; k < 11; k++) {
        if (line[i + k] !== finderA[k]) matchA = false
        if (line[i + k] !== finderB[k]) matchB = false
        if (!matchA && !matchB) break
      }
      if (matchA || matchB) score += 40
    }
  }

  for (let r = 0; r < size; r++) linePenalty(modules[r])
  for (let c = 0; c < size; c++) {
    const col = Array.from({ length: size }, (_, r) => modules[r][c])
    linePenalty(col)
  }

  let darkCount = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) darkCount++
      if (r < size - 1 && c < size - 1) {
        const v = modules[r][c]
        if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) score += 3
      }
    }
  }
  const percent = (darkCount * 100) / (size * size)
  const deviation = Math.floor(Math.abs(percent - 50) / 5)
  return score + deviation * 10
}

export function encodeQrMatrix(text: string): boolean[][] {
  if (!text) throw new Error('二维码内容不能为空')
  const bytes = Buffer.from(text, 'utf8')
  const spec = selectVersion(bytes.length)
  const codewords = buildCodewords(bytes, spec)
  const base = createBaseMatrix(spec)
  let bestMatrix: boolean[][] | undefined
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.modules.map(row => row.slice())
    placeData(candidate, base.reserved, codewords, mask)
    writeFormat(candidate, mask)
    const score = penalty(candidate)
    if (score < bestScore) {
      bestScore = score
      bestMatrix = candidate
    }
  }
  return bestMatrix!
}

export function renderQrSvgDataUrl(text: string, quietZone = 4): string {
  const matrix = encodeQrMatrix(text)
  const size = matrix.length
  const total = size + quietZone * 2
  const paths: string[] = []
  for (let r = 0; r < size; r++) {
    let c = 0
    while (c < size) {
      if (!matrix[r][c]) {
        c++
        continue
      }
      const start = c
      while (c < size && matrix[r][c]) c++
      paths.push(`M${start + quietZone} ${r + quietZone}h${c - start}v1h-${c - start}z`)
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path fill="#000000" d="${paths.join('')}"/></svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}
