// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PrivateEditor } from './Editor'
import { load, save, type Fact, type PrivateProfile } from './api'

vi.mock('./api', () => ({ load: vi.fn(), save: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const empty: PrivateProfile = {
  petId: 'codex', sessionOnly: false, revision: 0, personaRevision: 0, memoryRevision: 0,
  spaceId: '', enabled: false, facts: [],
  persona: { address: '', relationship: '', personality: '', style: '', boundaries: '', instructions: '', examples: '' },
}
const fact: Fact = {
  id: 'tea', topic: '饮料', text: '无糖茶', tags: ['偏好'], pinned: false, source: 'user',
  expiresAt: null, updatedAt: 100,
}
const withFact = { ...empty, enabled: true, memoryRevision: 2, revision: 2, facts: [fact] }
const click = (text: string) => fireEvent.click(screen.getByText(text))
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const read = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value

async function open(data = empty) {
  vi.mocked(load).mockResolvedValue(data)
  const result = render(<form><PrivateEditor petId="codex" preview={false} /></form>)
  expect(load).not.toHaveBeenCalled()
  click('人设与长期记忆')
  await screen.findByLabelText('如何称呼我')
  return result
}

it('loads private data only after opening and never calls the bridge in preview', async () => {
  render(<PrivateEditor petId="codex" preview />)
  click('人设与长期记忆')
  await screen.findByText(/虚构示例/)
  expect(screen.queryByRole('button')).toBeNull()
  expect(load).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('drops an outstanding private read when the recipient changes', async () => {
  let resolve!: (value: PrivateProfile) => void
  vi.mocked(load).mockReturnValueOnce(new Promise(done => { resolve = done }))
    .mockResolvedValueOnce({ ...empty, petId: 'antigravity', persona: { ...empty.persona, address: '老师' } })
  const { rerender } = render(<PrivateEditor petId="codex" preview={false} />)
  click('人设与长期记忆')
  await waitFor(() => expect(load).toHaveBeenCalledWith('codex'))
  rerender(<PrivateEditor petId="antigravity" preview={false} />)
  click('人设与长期记忆')
  await screen.findByDisplayValue('老师')
  resolve(withFact)
  await Promise.resolve()
  expect(screen.queryByText('无糖茶')).toBeNull()
  expect(read('如何称呼我')).toBe('老师')
})

it('copies templates into a draft, keeps failed edits, and allows explicit temporary saving', async () => {
  await open()
  click('温柔伙伴')
  expect(read('性格')).toMatch(/耐心/)
  click('恢复默认人设')
  expect(read('性格')).toBe('')
  change('如何称呼我', '队长')
  expect(fireEvent.keyDown(screen.getByLabelText('如何称呼我'), { key: 'Enter' })).toBe(false)
  change('语言风格', '轻松')
  change('相处边界', '尊重隐私')
  change('自定义说明', '先听')
  change('示例对话', '你好')
  expect(save).not.toHaveBeenCalled()
  vi.mocked(save).mockRejectedValueOnce('系统保管不可用')
    .mockResolvedValueOnce({ ...empty, sessionOnly: true, revision: 1, personaRevision: 1,
      persona: { ...empty.persona, address: '队长' } })
  click('保存人设')
  await screen.findByText(/系统保管不可用/)
  expect(read('如何称呼我')).toBe('队长')
  click('仅本次使用')
  click('保存人设')
  await screen.findByText(/已保存人设/)
  expect(save).toHaveBeenLastCalledWith({ ...empty, sessionOnly: true },
    { type: 'persona', persona: expect.objectContaining({ address: '队长', style: '轻松', examples: '你好' }) })
  expect(screen.getAllByRole('button').every(button => button.getAttribute('type') === 'button')).toBe(true)
})

it('requires an explicit opt-in and confirmation before offline records are saved', async () => {
  await open()
  const enabled = { ...empty, enabled: true, revision: 1, memoryRevision: 1 }
  vi.mocked(save).mockResolvedValueOnce(enabled).mockResolvedValueOnce(withFact)
  expect(screen.queryByText('新增事实')).toBeNull()
  click('开启记忆')
  click('取消')
  expect(save).not.toHaveBeenCalled()
  click('开启记忆')
  click('确认开启记忆')
  await screen.findByText('新增事实')
  click('新增事实')
  change('主题', '饮料')
  change('事实', '无糖茶')
  change('标签（用逗号分隔）', '偏好，偏好')
  click('置顶以优先召回')
  expect(save).toHaveBeenCalledTimes(1)
  click('确认记住')
  await screen.findByText('无糖茶')
  expect(save).toHaveBeenLastCalledWith(enabled, expect.objectContaining({
    type: 'put', topic: '饮料', text: '无糖茶', source: 'manual', tags: ['偏好'], pinned: true,
  }))
})

it('rejects duplicate topics, pins and corrects in place, and still permits deletion after disabling recall', async () => {
  await open(withFact)
  click('新增事实')
  change('主题', '饮料')
  change('事实', '另一种')
  expect(screen.getByRole('alert').textContent).toMatch(/原条目/)
  expect((screen.getByText('确认记住') as HTMLButtonElement).disabled).toBe(true)
  click('取消编辑')
  const next = { ...withFact, revision: 3, memoryRevision: 3, facts: [{ ...fact, pinned: true }] }
  const fixed = { ...next, revision: 4, memoryRevision: 4, facts: [{ ...fact, pinned: true, text: '热茶' }] }
  const disabled = { ...fixed, enabled: false, revision: 5, memoryRevision: 5 }
  vi.mocked(save).mockResolvedValueOnce(next).mockResolvedValueOnce(fixed).mockResolvedValueOnce(disabled)
    .mockResolvedValueOnce({ ...disabled, facts: [], revision: 6, memoryRevision: 6 })
  click('置顶')
  await screen.findByText('取消置顶')
  click('纠正')
  change('事实', '热茶')
  click('确认纠正')
  await screen.findByText('热茶')
  expect(save).toHaveBeenLastCalledWith(next, expect.objectContaining({
    type: 'put', id: 'tea', source: 'user', text: '热茶', pinned: true,
  }))
  click('关闭记忆')
  await screen.findByText('开启记忆')
  expect(screen.queryByText('新增事实')).toBeNull()
  expect(screen.queryByText('纠正')).toBeNull()
  click('删除')
  expect(save).toHaveBeenCalledTimes(3)
  click('确认删除')
  await screen.findByText(/已删除这条事实/)
  expect(save).toHaveBeenLastCalledWith(disabled, { type: 'delete', id: fact.id })
  expect(screen.queryByText('热茶')).toBeNull()
})

it.each([
  ['换空白空间', { type: 'newSpace' }],
  ['换成全新角色', { type: 'fresh', persona: empty.persona }],
  ['全部忘记', { type: 'clear' }],
] as const)('requires separate confirmation for %s and never retries a revision conflict', async (label, edit) => {
  await open(withFact)
  vi.mocked(save).mockRejectedValueOnce('已在其他窗口更改')
  click(label)
  expect(save).not.toHaveBeenCalled()
  click('确认' + label)
  await screen.findByText(/已在其他窗口更改/)
  expect(save).toHaveBeenCalledExactlyOnceWith(withFact, edit)
  vi.mocked(load).mockResolvedValueOnce(empty)
  click('重新读取并放弃草稿')
  await screen.findByText('开启记忆')
  expect(screen.queryByText('无糖茶')).toBeNull()
  expect(save).toHaveBeenCalledTimes(1)
})
