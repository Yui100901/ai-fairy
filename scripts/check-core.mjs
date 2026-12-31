// Check the Git index, including force-added files, without walking local asset directories.
import { execFileSync } from 'node:child_process'
import { TextDecoder } from 'node:util'

const limit = 32 * 1024 * 1024
const batchSize = 2 * 1024 * 1024
const git = (args, options) => execFileSync('git', args, { maxBuffer: limit, ...options })
process.chdir(git(['rev-parse', '--show-toplevel']).toString().trimEnd())
const deniedDir = /(^|\/)(assets|characters|skins|pets|packs|models|recordings|screenshots|resources|icons|\.ai-fairy|node_modules|target|dist)(\/|$)/i
const deniedExt = /\.(png|jpe?g|webp|apng|avif|gif|svgz?|bmp|ico|icns|tiff?|psd|webm|mov|mp4|mkv|avi|wav|mp3|aac|flac|ogg|m4a|opus|woff2?|ttf|otf|onnx|safetensors|gguf|glb|gltf|vrm|bin|pt|pth|tflite|model|zip|tar|gz|xz|rar|7z|dmg|appimage|exe|msi|rpm|deb|dll|dylib|so|db|sqlite3?|log|pdf)$/i
const inline = /data:[^,\s]{0,150};base64,|<svg(?:\s|>)|^version https:\/\/git-lfs\.github\.com\/spec\/v1|[A-Za-z0-9+/]{4096}/im
const utf8 = new TextDecoder('utf-8', { fatal: true })
const entries = utf8.decode(git(['ls-files', '--stage', '-z'])).split('\0')
if (entries.pop() !== '') throw Error('Git 索引读取不完整')
let violations = 0
const modules = new Map()
function check(entry) {
  const sep = entry.indexOf('\t')
  const [mode, hash, stage] = entry.slice(0, sep).split(' ')
  const path = entry.slice(sep + 1)
  const fail = msg => { console.error(path, msg); violations++ }
  if (stage !== '0' || !['100644', '100755'].includes(mode)) return fail('仅接受无冲突的普通文件')
  if (sep < 0 || !path || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash)) return fail('暂存条目信息无效')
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
  return { hash, path, fail }
}
function checkContent(bytes, fail) {
  if (bytes.includes(0)) return fail('禁止二进制内容')
  let content
  try { content = utf8.decode(bytes) } catch { return fail('仅接受 UTF-8 文本') }
  if (inline.test(content)) fail('检测到内嵌素材、长编码块或 LFS 指针')
}

function batch(mode, files, maxBuffer = limit) {
  const input = files.map(file => file.hash + '\n').join('')
  // Local replacement refs must not substitute different bytes for a staged ID.
  try {
    return git(['--no-replace-objects', 'cat-file', mode], { input, maxBuffer })
  } catch {
    // Do not echo a partial stdout buffer containing staged data.
    throw Error('批量读取暂存对象失败')
  }
}

function read(files, expected) {
  if (!files.length) return
  const data = batch('--batch', files, expected)
  if (data.length !== expected) throw Error('批量读取暂存内容时长度不符')
  let offset = 0
  for (const { header, size, path, fail } of files) {
    const start = offset + header.length
    const end = start + size
    if (data.toString('latin1', offset, start) !== header || data[end] !== 10)
      throw Error('批量读取暂存内容时对象或分隔符不符：' + path)
    checkContent(data.subarray(start, end), fail)
    offset = end + 1
  }
}

// Check sizes before requesting any content. Bound each response by its
// exact wire length; an allowed blob larger than the group budget runs alone.
function scan(files) {
  if (!files.length) return
  const headers = batch('--batch-check', files).toString('latin1').split('\n')
  if (headers.pop() !== '' || headers.length !== files.length) throw Error('批量读取暂存对象信息不完整')
  let group = [], expected = 0
  for (const [index, file] of files.entries()) {
    const header = headers[index] + '\n'
    const match = /^([0-9a-f]+) blob (0|[1-9][0-9]*)$/.exec(headers[index])
    if (!match || match[1] !== file.hash) {
      file.fail('无法核验暂存对象的编号、类型或大小')
      continue
    }
    const size = Number(match[2])
    if (size > limit) {
      file.fail('暂存文件超过 32 MiB 检查上限')
      continue
    }
    const length = header.length + size + 1
    if (expected + length > batchSize) {
      read(group, expected)
      group = []
      expected = 0
    }
    group.push({ ...file, header, size })
    expected += length
  }
  read(group, expected)
}

scan(entries.map(check).filter(Boolean))
if (violations) process.exitCode = 1
else console.log('AI Fairy 资源检查通过，共检查', entries.length, '个暂存文件')
