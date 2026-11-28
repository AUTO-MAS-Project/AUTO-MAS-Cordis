import type { FileHandle } from 'node:fs/promises'

const downloadFile = Symbol.for('auto-masc.download-file')

export class DownloadFile {
  readonly [downloadFile] = true
  path: string
  name: string
  open?: () => Promise<FileHandle>
  constructor(path: string, name: string, open?: () => Promise<FileHandle>) {
    this.path = path
    this.name = name
    this.open = open
  }

  static is(value: unknown): value is DownloadFile {
    return !!value && typeof value === 'object' && (value as DownloadFile)[downloadFile] === true
  }
}
