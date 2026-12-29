// Check the Git index, including force-added files, without walking local asset directories.
import { execFileSync } from 'node:child_process'
import { TextDecoder } from 'node:util'

const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 })
process.chdir(git('rev-parse', '--show-toplevel').toString().trimEnd())
const deniedDir = /(^|\/)(assets|characters|skins|pets|packs|models|recordings|screenshots|resources|icons|\.ai-fairy|node_modules|target|dist)(\/|$)/i
const deniedExt = /\.(png|jpe?g|webp|apng|avif|gif|svgz?|bmp|ico|icns|tiff?|psd|webm|mov|mp4|mkv|avi|wav|mp3|aac|flac|ogg|m4a|opus|woff2?|ttf|otf|onnx|safetensors|gguf|glb|gltf|vrm|bin|pt|pth|tflite|model|zip|tar|gz|xz|rar|7z|dmg|appimage|exe|msi|rpm|deb|dll|dylib|so|db|sqlite3?|log|pdf)$/i
const inline = /data:[^,\s]{0,150};base64,|<svg(?:\s|>)|^version https:\/\/git-lfs\.github\.com\/spec\/v1|[A-Za-z0-9+/]{4096}/im
const utf8 = new TextDecoder('utf-8', { fatal: true })
const entries = git('ls-files', '--stage', '-z').toString().split('\0').filter(Boolean)
let violations = 0
const modules = new Map()
function check(entry) {
  const sep = entry.indexOf('\t')
  const [mode, hash, stage] = entry.slice(0, sep).split(' ')
  const path = entry.slice(sep + 1)
  const fail = msg => { console.error(path, msg); violations++ }
  if (stage !== '0' || !['100644', '100755'].includes(mode)) return fail('仅接受无冲突的普通文件')
  // On a case-insensitive filesystem TypeScript probes .ts before .tsx.
  // An extensionless import of a component can silently pick a different module.
  if (/\.tsx?$/i.test(path)) {
    const key = path.toLowerCase().replace(/\.tsx?$/, '')
    if (modules.has(key)) fail('Windows 上的 TypeScript 模块名冲突，另一个文件为 ' + modules.get(key))
    modules.set(key, path)
  }
  // Only the Rust source namespace is exempt from the packs directory rule.
  const checked = path.endsWith('.rs') ? path.replace(/^src-tauri\/src\/packs\//, 'src-tauri/src/') : path
  if (deniedDir.test(checked) || deniedExt.test(path)) return fail('素材、模型、缓存和打包文件请移至仓库外')
  const bytes = git('cat-file', 'blob', hash)
  if (bytes.includes(0)) return fail('禁止二进制内容')
  let content
  try { content = utf8.decode(bytes) } catch { return fail('仅接受 UTF-8 文本') }
  if (inline.test(content)) fail('检测到内嵌素材、长编码块或 LFS 指针')
}
for (const entry of entries) check(entry)
if (violations) process.exitCode = 1
else console.log('AI Fairy 资源检查通过，共检查', entries.length, '个暂存文件')
