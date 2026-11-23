import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4317,
    proxy: {
      '/api': `http://127.0.0.1:${process.env.STORYBOARD_SERVICE_PORT || 4318}`, // the same variable as server/index.mjs
      '/ai': 'http://127.0.0.1:4319', // local AI service (ai/server.py)
    },
  },
  build: {
    rollupOptions: {
      input: { main: resolve(import.meta.dirname, 'index.html'), lab: resolve(import.meta.dirname, 'lab.html') },
    },
  },
})
