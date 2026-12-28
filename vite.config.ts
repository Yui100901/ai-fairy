import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    host: 'localhost',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  // macOS 13 ships with Safari 16. Avoid shipping syntax newer than its WebView.
  build: { target: ['es2022', 'safari16'] },
})
