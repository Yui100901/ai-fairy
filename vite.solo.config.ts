import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  root: 'src/solo',
  publicDir: false,
  base: './',
  build: {
    target: ['es2022', 'safari16'],
    emptyOutDir: true,
    outDir: '../../src-tauri/gen/solo-web',
  },
})
