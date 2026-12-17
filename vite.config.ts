import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: '/PWA_Finance/',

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