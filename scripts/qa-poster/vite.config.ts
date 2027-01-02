// Test build only. Leave the shipped solo entry point, adapters and IPC intact.
import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig, normalizePath } from 'vite'
import solo from '../../vite.solo.config'

const caller = normalizePath(fileURLToPath(new URL('../../src/appearance/video.ts', import.meta.url)))
const observer = normalizePath(fileURLToPath(new URL('./observe.ts', import.meta.url)))

export default mergeConfig(solo, defineConfig({
  plugins: [{
    name: 'qa-poster-delivery',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === '@tauri-apps/api/core' && importer && normalizePath(importer) === caller)
        return observer
    },
  }],
}))
