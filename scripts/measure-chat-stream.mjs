// Run from repository root with node --expose-gc. Actual hook, History and
// React Profiler. Only the chat transport, scheduling and layout are simulated.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import React, { act, createElement, Profiler } from 'react'
import { createRoot } from 'react-dom/client'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const { window } = new JSDOM('<div id="root"></div>')
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
const mount = document.getElementById('root')
const now = () => performance.now()
const heap = () => process.memoryUsage().heapUsed / 1024 ** 2
const pet = { name: '模拟', id: 'codex' }
const binding = { petId: 'codex', runtime: 'codex', generation: 1, accountRef: null }
const timeout = window.setTimeout.bind(window)
let metrics
let frames
window.setTimeout = (f, ms) => {
  if (ms === 90000) metrics.deadlines++
  if (ms === 100) metrics.fallbacks++
  return timeout(f, ms)
}
window.requestAnimationFrame = f => { frames.add(f); return f }
window.cancelAnimationFrame = f => frames.delete(f)
Object.defineProperty(window.HTMLElement.prototype, 'scrollHeight', {
  get() { metrics.layoutReads++; return 1000 },
})

function seed() {
  return Array.from({ length: 100 }, (_, i) => ({ id: String(i), prompt: '问题' + i, reply: '答'.repeat(256) + i }))
}

function load(ref) {
  const modules = {
    'react/jsx-runtime': jsx,
    react: {
      ...React,
      useState(value) {
        // Seed only the transcript and count its setter, not draft or pending.
        const old = Array.isArray(value)
        if (!old && !Array.isArray(value?.turns)) return React.useState(value)
        const [state, set] = React.useState(() => old ? seed() : { turns: seed() })
        return [state, next => { metrics.stateRequests++; set(next) }]
      },
    },
  }
  function compile(file) {
    const path = 'src/panels/chat/' + file
    const source = ref ? execFileSync('git', ['show', ref + ':' + path], { encoding: 'utf8' }) : readFileSync(path, 'utf8')
    const { outputText } = ts.transpileModule(source, {
      fileName: file, compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
      },
    })
    const exports = {}
    new Function('exports', 'require', outputText)(exports, name => modules[name] ?? {})
    return exports
  }
  modules['./useConversation'] = compile('useConversation.ts')
  return { ...modules['./useConversation'], ...compile('History.tsx') }
}

async function measure({ useConversation, History }) {
  frames = new Set()
  metrics = { stateRequests: 0, deadlines: 0, fallbacks: 0, layoutReads: 0, commits: 0 }
  let thread, delta, finish, firstAt, lastAt, first, last
  const client = {
    send: (_, __, emit) => new Promise(resolve => { delta = emit; finish = resolve }),
  }
  function App() {
    thread = useConversation(binding, client)
    const onRender = () => {
      metrics.commits++
      const length = (thread.active ?? thread.turns.at(-1))?.reply.length
      if (length === 1 && !first) first = now() - firstAt
      if (length === 1000 && !last) last = now() - lastAt
    }
    return createElement(Profiler, { id: 'chat', onRender },
      createElement(History, { ...thread, pet, disabled: false }))
  }
  global.gc()
  const before = heap()
  const root = createRoot(mount)
  act(() => root.render(createElement(App)))
  global.gc()
  const mounted = heap()
  metrics.commits = metrics.layoutReads = 0
  const start = now()
  act(() => thread.submitAddress('合成问题'))
  const opened = now()
  firstAt = now()
  act(() => delta('a'))
  const seen = now()
  act(() => {
    for (let i = 1; i < 1000; i++) {
      lastAt = now()
      delta('a')
    }
  })
  const emitted = now()
  const pending = heap()
  await act(async () => finish())
  const done = now()
  const endHeap = heap()
  assert.equal(thread.turns.length, 101)
  assert.equal(thread.turns.at(-1).reply, 'a'.repeat(1000))
  assert.equal(frames.size, 0)
  assert.ok(first >= 0 && last >= 0)
  const times = { first, last, total: done - start,
    longestAct: Math.max(opened - start, seen - opened, emitted - seen, done - emitted),
    historyMiB: mounted - before, sampledPeakMiB: Math.max(mounted, pending, endHeap) - before }
  act(() => root.unmount())
  return { ...metrics, ...times }
}

function distribution(values) {
  values.sort((a, b) => a - b)
  return [0.5, 0.95, 1].map(p => +values[Math.ceil(p * values.length) - 1].toFixed(3))
}

if (!global.gc) throw Error('Run with --expose-gc')
console.log(process.version, process.platform, process.arch, React.version, '[p50, p95, max] in ms or MiB')
const series = [[], []]
const sources = [load('fac1559'), load()]
for (let i = -3; i < 20; i++) {
  for (const [j, source] of sources.entries()) {
    const run = await measure(source)
    assert.equal(run.stateRequests, j ? 3 : 1001)
    assert.equal(run.deadlines, j ? 1 : 1001)
    if (i >= 0) series[j].push(run)
  }
}
for (const [index, runs] of series.entries()) {
  console.log(index ? 'candidate' : 'fac1559', Object.fromEntries(
    Object.keys(runs[0]).map(key => [key, distribution(runs.map(run => run[key]))])))
}
window.close()
