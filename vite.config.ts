import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv, type Plugin } from 'vite'

function verificationScripts(): Plugin {
  const sources = new Map<string, URL>(['community-sms-verification', 'miyoushe-verification'].map(name =>
    [`/${name}.js`, new URL(`./web/${name}.ts`, import.meta.url)] as const))
  const compile = async (source: URL) => stripTypeScriptTypes(await readFile(source, 'utf8'))
  return {
    name: 'community-verification-scripts',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const source = sources.get(request.url?.split('?')[0] ?? '')
        if (!source || (request.method !== 'GET' && request.method !== 'HEAD')) return next()
        void compile(source).then(script => {
          response.setHeader('content-type', 'text/javascript; charset=utf-8')
          response.end(request.method === 'HEAD' ? undefined : script)
        }, next)
      })
    },
    async generateBundle() {
      for (const [path, source] of sources) {
        this.emitFile({ type: 'asset', fileName: path.slice(1), source: await compile(source) })
      }
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [vue(), verificationScripts()],
    build: { outDir: 'dist/web', license: { fileName: 'THIRD-PARTY-LICENSES.md' } },
    server: {
      proxy: {
        '/api': { target: env.CORDIS_MAS_WEB_BACKEND || 'http://127.0.0.1:5141', ws: true },
      },
    },
  }
})
