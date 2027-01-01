// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import entry from '../index.html?raw'

const host = vi.hoisted(() => ({ label: 'main', visual: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => host }))
vi.mock('../src/desktop', () => ({ desktop: { profiles: { visual: host.visual } } }))
vi.mock('../src/App', () => ({ FloatingPet: () => null, Workbench: () => null }))
vi.mock('../src/panels/quota/QuotaStrip', () => ({ QuotaStrip: () => null }))
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render() {} }) }))

afterEach(() => {
  vi.resetModules()
  host.visual.mockReset()
  history.replaceState(null, '', '/')
  document.documentElement.removeAttribute('class')
  document.head.replaceChildren()
  document.body.replaceChildren()
})

it.each([
  ['main', '/'],
  ['pet-window', '/?pet=codex'],
  ['quota-fairy-view-1', '/?quota=codex&revision=1'],
] as const)('starts transparent before the native window role resolves for %s', async (label, path) => {
  host.label = label
  host.visual.mockResolvedValue({ id: 'codex', name: 'QA', app: 'codex' })
  history.replaceState(null, '', path)
  const html = new DOMParser().parseFromString(entry, 'text/html')
  document.documentElement.className = html.documentElement.className
  document.body.replaceChildren(...html.body.children)
  const style = document.createElement('style')
  style.textContent = readFileSync('src/style.css', 'utf8')
  document.head.append(style)
  const transparent = () => getComputedStyle(document.documentElement).backgroundColor === 'rgba(0, 0, 0, 0)'
  expect(transparent()).toBe(true)

  await import('../src/main')
  expect(transparent()).toBe(label !== 'main')
  expect(host.visual).toHaveBeenCalledTimes(label === 'pet-window' ? 1 : 0)
})
