import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/write/',
  plugins: [react()],
  build: { sourcemap: false, chunkSizeWarningLimit: 1500 },
})
