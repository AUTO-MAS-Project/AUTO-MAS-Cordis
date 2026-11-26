import vue from '@vitejs/plugin-vue'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  return {
    plugins: [vue()],
    build: { outDir: 'dist/web' },
    server: {
      proxy: {
        '/api': { target: env.CORDIS_MAS_WEB_BACKEND || 'http://127.0.0.1:5141', ws: true },
      },
    },
  }
})
