// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as catalog from '../appearance/catalog'
import type { ActionLibrary, AtomicAction, CompositeAction } from '../appearance/actionProtocol'
import { defaults, type Profile } from '../profiles/model'
import { DemoLibrary, useDemoDirectory } from './DemoLibrary'
import { demoQuery, initialFilters, registered } from './demoCatalog'
import { stories } from './duets'
import { shortcutIds } from '../pet/Play'

const cast = defaults().pets
const ear: AtomicAction = {
  id: 'sample:ear', name: '摇耳朵', durationMs: 900, tags: ['招呼'], entries: ['demo'], markers: [],
  fallback: 'core:happy', broadcast: true,
}
const published: catalog.CatalogItem = {
  sourceId: 'sample', sourceKind: 'library', version: 2, actionId: ear.id, name: ear.name,
  tags: ear.tags, entries: ear.entries, slots: 1, broadcast: true, kind: 'atom', atom: ear,
}
const snapshot = { revision: 10, items: [published, published] }
const book: ActionLibrary = {
  format: 'ai-fairy-actions', version: 1, revision: 2, id: 'sample',
  atoms: [ear, { ...ear, id: 'core:happy', name: '开心', fallback: undefined }],
  composites: [], rules: [],
}
const stage = vi.fn()
function Library({ pets = cast }: { pets?: Profile[] }) {
  const identity = JSON.stringify(pets)
  const directory = useDemoDirectory(identity)
  return <DemoLibrary directory={directory} cast={pets} identity={identity} ready linked={false}
    control={e => e.label} stage={stage}>常用入口</DemoLibrary>
}

function mock() {
  let changed = (_change: catalog.CatalogChange) => {}
  const release = vi.fn()
  vi.spyOn(catalog, 'onCatalogChanged').mockImplementation(async listener => { changed = listener; return release })
  const query = vi.spyOn(catalog, 'queryCatalog').mockResolvedValue(snapshot)
  const read = vi.spyOn(catalog, 'readLibrary').mockResolvedValue(book)
  return { query, read, release, change: () => changed({ revision: 11 }) }
}
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
const button = (name: string) => screen.getByRole('button', { name })
afterEach(() => { cleanup(); vi.restoreAllMocks(); stage.mockReset(); localStorage.clear() })

it('recognizes old favorites after reload and stores each canonical controller only once', async () => {
  mock()
  const store = 'ai-fairy:favorite-demos:v1'
  localStorage.setItem(store, JSON.stringify(['host/toy-ball', 'host/shortcut:ball', 'host/story-duet-give-duet-open',
    'published/independent/shortcut:ball']))
  render(<Library />)
  await act(async () => {})
  search('shortcut:ball')
  expect(button('收藏抛球').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(button('收藏抛球'))
  search('story:give-open')
  expect(button('收藏包裹到了').getAttribute('aria-pressed')).toBe('true')
  expect(JSON.parse(localStorage.getItem(store)!)).toEqual(['host/story:give-open', 'published/independent/shortcut:ball'])
})

it('lists published demo entries once, filters by metadata, remembers favorites and removes a rule-only update', async () => {
  const { query, read, change, release } = mock()
  const ui = render(<Library />)
  await act(async () => {})
  search('招呼')
  expect(button('摇耳朵')).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(button('收藏摇耳朵'))
  fireEvent.click(screen.getByLabelText('仅收藏'))
  fireEvent.change(screen.getByLabelText('人数'), { target: { value: '2' } })
  fireEvent.change(screen.getByLabelText('来源'), { target: { value: 'library' } })
  expect(button('摇耳朵')).toBeTruthy()
  expect(query).toHaveBeenCalledExactlyOnceWith({ entry: 'demo' })
  query.mockResolvedValue({ revision: 11, items: [{ ...published, entries: ['rule'] }] })
  await act(async () => change())
  expect(screen.queryByRole('button', { name: ear.name })).toBeNull()
  ui.unmount()
  expect(release).toHaveBeenCalledOnce()
})

it('keeps a read-only snapshot until a retry reaches the notified revision', async () => {
  const { query, read, change } = mock()
  render(<Library />)
  await act(async () => {})
  search('摇耳朵')
  expect((button('摇耳朵') as HTMLButtonElement).disabled).toBe(false)
  query.mockRejectedValueOnce(new Error('private diagnostic'))
  await act(async () => change())
  expect(screen.getByRole('alert').textContent).toContain('仅供查看')
  expect(screen.queryByText(/private diagnostic/)).toBeNull()
  expect((button('摇耳朵') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(button('摇耳朵'))
  expect(read).not.toHaveBeenCalled()
  // A late but valid response to a manual retry still predates the change.
  await act(async () => { fireEvent.click(button('刷新目录')) })
  expect((button('摇耳朵') as HTMLButtonElement).disabled).toBe(true)
  search('击掌')
  expect((button('击掌') as HTMLButtonElement).disabled).toBe(false)
  query.mockResolvedValue({ revision: 11, items: [] })
  await act(async () => { fireEvent.click(button('刷新目录')) })
  search('摇耳朵')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '摇耳朵' })).toBeNull()
  expect(stage).not.toHaveBeenCalled()
})

it('retains search and keyboard focus on return and requires fresh authorization at start', async () => {
  const { query } = mock()
  render(<Library />)
  await act(async () => {})
  search('摇耳朵')
  await act(async () => { fireEvent.click(button('摇耳朵')) })
  expect(screen.getByText('可替代')).toBeTruthy()
  fireEvent.keyDown(button('返回动作库'), { key: 'Escape' })
  expect(document.activeElement).toBe(button('摇耳朵'))
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('摇耳朵')
  await act(async () => { fireEvent.click(button('摇耳朵')) })
  query.mockResolvedValue({ revision: 11, items: [] })
  await act(async () => { fireEvent.click(button('确认替代并预演')) })
  expect(screen.getByText('待复核')).toBeTruthy()
  expect(stage).not.toHaveBeenCalled()
})

it('cancels a whole-scene replacement and never starts a confirmed take for a different actor', async () => {
  const { read, query } = mock()
  const group = (name: string, action: AtomicAction, id: CompositeAction['id']): CompositeAction => ({
    id, name, entries: ['demo'], slots: 2, tags: [], segments: [{ id: 'scene', startMs: 0, durationMs: 900,
      steps: [0, 1].map(slot => ({ id: 'slot' + slot, atMs: 0, durationMs: 900, action: action.id, slot, kind: 'body' })) }],
  })
  const ride = group('搭乘', ear, 'sample:ride')
  const fly = group('伴飞', book.atoms[1]!, 'sample:fly')
  ride.fallback = fly.id
  const source = { ...book, atoms: [{ ...ear, fallback: undefined }, book.atoms[1]!], composites: [ride, fly] }
  read.mockResolvedValue(source)
  query.mockResolvedValue({ revision: 11, items: [{ ...published, name: ride.name, actionId: ride.id, slots: 2,
    kind: 'composite', composite: ride, atom: undefined, broadcast: false }] })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const ui = render(<Library />)
  await act(async () => {})
  search('搭乘')
  await act(async () => { fireEvent.click(button('搭乘')) })
  expect(screen.getByText(/整段替代为「伴飞」/)).toBeTruthy()
  await act(async () => { fireEvent.click(button('确认替代并预演')) })
  expect(confirm).toHaveBeenCalledOnce()
  expect(stage).not.toHaveBeenCalled()
  confirm.mockReturnValue(true)
  let settle!: (value: ActionLibrary) => void
  read.mockReturnValueOnce(new Promise(resolve => { settle = resolve }))
  fireEvent.click(button('确认替代并预演'))
  ui.rerender(<Library pets={[...cast].reverse()} />)
  await act(async () => settle(source))
  expect(stage).not.toHaveBeenCalled()
  expect(confirm).toHaveBeenCalledOnce()
})

it('discards an old query after a wardrobe change and maps all registered games and 16 scripts', async () => {
  const { query } = mock()
  let settle!: (value: catalog.CatalogSnapshot) => void
  query.mockReturnValueOnce(new Promise(resolve => { settle = resolve }))
  query.mockResolvedValue({ revision: 12, items: [] })
  const ui = render(<Library />)
  await act(async () => {})
  expect(query).toHaveBeenCalledOnce()
  ui.rerender(<Library pets={cast.map(p => ({ ...p, packId: 'new' }))} />)
  await act(async () => settle(snapshot))
  search('摇耳朵')
  expect(screen.queryByRole('button', { name: ear.name })).toBeNull()
  expect(registered.filter(e => e.controller?.kind === 'toy')).toHaveLength(shortcutIds.length)
  const scripts = registered.filter(e => e.controller?.kind === 'duet' && e.controller.story !== undefined)
  expect(scripts.map(e => e.label)).toEqual(stories.map(s => s[0]))
  expect(new Set(registered.map(e => e.key)).size).toBe(registered.length)
  const one = demoQuery(snapshot, { revision: 10, cast: [cast[0]!], entry: 'demo', favorites: new Set(),
    checked: new Map(), linked: false, filters: { ...initialFilters, search: '传纸团' } })
  expect(one[0]?.support).toBe('unavailable')
  search('叫大家过来')
  fireEvent.click(button('叫大家过来'))
  expect(within(document.body).getByRole('heading', { name: '叫大家过来' })).toBeTruthy()
})
