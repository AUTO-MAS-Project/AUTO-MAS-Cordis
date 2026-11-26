const downloadFile = Symbol.for('auto-masc.download-file')

export class DownloadFile {
  readonly [downloadFile] = true
  path: string
  name: string
  constructor(path: string, name: string) { this.path = path; this.name = name }

  static is(value: unknown): value is DownloadFile {
    return !!value && typeof value === 'object' && (value as DownloadFile)[downloadFile] === true
  }
}
