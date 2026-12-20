import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }
const gitCommit = process.env.VITE_GIT_COMMIT?.trim() ||
  execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()
const gitDirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { encoding: 'utf8' }).trim().length > 0

export default defineConfig({
  base: '/PWA_Finance/',
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
    __GIT_COMMIT__: JSON.stringify(gitCommit),
    __GIT_DIRTY__: JSON.stringify(gitDirty),
  },

  server: {
    proxy: {
      // Dev only: /db-api -> n8n webhook (avoids CORS while developing locally).
      '/db-api': {
        target: 'https://cortex.tkme.eu',
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(/^\/db-api/, '/webhook/db-api'),
      },
    },
  },

  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        theme_color: '#ffffff',
        background_color: '#ffffff',
      },
    })
  ]
})