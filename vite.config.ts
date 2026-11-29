import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, join } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv, type Plugin } from 'vite'

function blocklyMedia(): Plugin {
  const media = join(dirname(createRequire(import.meta.url).resolve('blockly')), 'media')
  const contentTypes: Record<string, string> = {
    '.svg': 'image/svg+xml', '.cur': 'image/x-icon', '.png': 'image/png', '.gif': 'image/gif',
  }
  return {
    name: 'blockly-media',
    configureServer(server) {
      server.middlewares.use('/blockly-media', (request, response, next) => {
        const name = request.url?.split('?')[0]?.slice(1) ?? ''
        const contentType = contentTypes[extname(name)]
        if (!/^[\w.-]+$/u.test(name) || !contentType) return next()
        void readFile(join(media, name)).then(bytes => {
          response.setHeader('content-type', contentType)
          response.end(bytes)
        }, () => next())
      })
    },
    async generateBundle() {
      for (const name of await readdir(media)) {
        if (!contentTypes[extname(name)]) continue
        this.emitFile({ type: 'asset', fileName: `blockly-media/${name}`, source: await readFile(join(media, name)) })
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [vue(), blocklyMedia()],
    build: { outDir: 'dist/web', license: { fileName: 'THIRD-PARTY-LICENSES.md' } },
    server: {
      proxy: {
        '/api': { target: env.CORDIS_MAS_WEB_BACKEND || 'http://127.0.0.1:5141', ws: true },
      },
    },
  }
})
