import { createHash } from 'node:crypto'
import { create } from 'tar'

export async function npmPackageArchive(directory, entries = ['package.json', 'dist']) {
  const stream = create({ cwd: directory, gzip: true, prefix: 'package', portable: true, mtime: new Date(0) }, entries)
  const chunks = []
  const hash = createHash('sha512')
  for await (const chunk of stream) {
    chunks.push(chunk)
    hash.update(chunk)
  }
  const archive = Buffer.concat(chunks)
  return { archive, integrity: `sha512-${hash.digest('base64')}`, bytes: archive.length }
}
