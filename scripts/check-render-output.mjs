import { build } from 'vite'

// Inspect the actual production chunks, not the dev server or package list.
// Tests must never ship. A future 3D engine must stay outside the static
// import graph of the application entry, including any shared vendor chunk.
const result = await build({ logLevel: 'error', build: { write: false } })
const chunks = (Array.isArray(result) ? result : [result])
  .flatMap(bundle => bundle.output).filter(item => item.type === 'chunk')
const byName = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
const paths = chunk => Object.keys(chunk.modules).map(path => path.replaceAll('\\', '/'))
const initial = new Set()
function visit(chunk) {
  if (initial.has(chunk)) return
  initial.add(chunk)
  for (const name of chunk.imports) {
    const dependency = byName.get(name)
    if (!dependency) throw new Error('生产入口包含未打包的外部模块 ' + name)
    visit(dependency)
  }
}
for (const chunk of chunks) {
  if (paths(chunk).some(path => /\/tests\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path))) {
    throw new Error('生产构建包含测试模块 ' + chunk.fileName)
  }
  if (chunk.isEntry) visit(chunk)
}
const startup = [...initial].flatMap(paths)
if (!startup.some(path => path.endsWith('/src/appearance/Fairy.tsx'))) {
  throw new Error('未找到预期的显示入口，请核对构建配置')
}
if (startup.some(path => /\/node_modules\/(three|@pixiv\/three-vrm[^/]*|@types\/three)\//.test(path))) {
  throw new Error('三维引擎进入了初始显示路径')
}
console.log('生产构建检查通过，共', chunks.length, '个 JS 块，启动时静态加载', initial.size, '个')
