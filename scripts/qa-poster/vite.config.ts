// Test build only. Leave the shipped solo entry point, adapters and IPC intact.
import { fileURLToPath } from 'node:url'
import { defineConfig, mergeConfig, normalizePath } from 'vite'
import solo from '../../vite.solo.config'

const caller = normalizePath(fileURLToPath(new URL('../../src/appearance/video.ts', import.meta.url)))
const surface = normalizePath(fileURLToPath(new URL('../../src/appearance/RenderSurface.tsx', import.meta.url)))
const query = "const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')"
const observer = normalizePath(fileURLToPath(new URL('./observe.ts', import.meta.url)))

export default mergeConfig(solo, defineConfig({
  plugins: [{
    name: 'qa-poster-delivery',
    enforce: 'pre',
    transform(code, id) {
      if (normalizePath(id) !== surface) return
      if (code.split(query).length !== 2) throw Error('unexpected preference lookup')
      return "import { preference as qaPreference733 } from '../../scripts/qa-poster/preference'\n"
        + code.replace(query, 'const reduced = qaPreference733')
    },
    resolveId(source, importer) {
      if (source === '@tauri-apps/api/core' && importer && normalizePath(importer) === caller)
        return observer
    },
  }],
}))
