export interface ModelTerms {
  name: string
  authors: string[]
  license: string
  conditions: 'confirm' | 'denied' | 'additionalGrant'
  digest: string
  images: number
  clips: number
  flat: boolean
}

export type ModelDecision = { kind: 'flat'; digest: string } |
  { kind: 'include'; digest: string; accepted: boolean; grant?: string }

export function modelReady(terms: ModelTerms, choice?: ModelDecision): boolean {
  if (!choice || choice.digest !== terms.digest) return false
  if (choice.kind === 'flat') return terms.flat
  if (!choice.accepted || terms.conditions === 'denied') return false
  return terms.conditions !== 'additionalGrant' || [...(choice.grant?.trim() ?? '')].length >= 8
}

export function ModelConsent({ terms, value, update }: {
  terms: ModelTerms; value?: ModelDecision; update(value: ModelDecision): void
}) {
  const denied = terms.conditions === 'denied'
  const unknown = terms.conditions === 'additionalGrant'
  const choice = value?.digest === terms.digest ? value : undefined
  const include = choice?.kind === 'include' ? choice : undefined
  const digest = terms.digest
  return <fieldset className="solo-model-terms">
    <legend>核对模型许可</legend>
    <h3>{terms.name || '未命名模型'}</h3>
    <p>作者 {terms.authors.join('、') || '未登记'} · {terms.images} 张贴图 · {terms.clips} 段动画</p>
    <small>SHA-256 {digest}</small>
    <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{terms.license || '未附许可信息'}</p>
    {denied && <p role="alert">模型明确禁止再分发。{terms.flat ? '可改用获准的二维形象。' : '此形象无法生成独立程序。'}</p>}
    {terms.flat && <label><input type="radio" name="solo-model" checked={choice?.kind === 'flat'}
      onChange={() => update({ kind: 'flat', digest })} />仅使用已获授权的二维形象</label>}
    {choice?.kind === 'flat' && <p>将移除模型、三维取景、动画映射与封面，仅保留二维动作和相关素材。</p>}
    {!denied && <>
      <label><input type="radio" name="solo-model" checked={!!include}
        onChange={() => update({ kind: 'include', digest, accepted: false })} />携带原始三维模型</label>
      {include && <>
        {unknown && <label>另行授权说明
          <input value={include.grant ?? ''} required maxLength={1024}
            placeholder="请填写可核对的许可来源和允许分发的范围"
            onChange={e => update({ ...include, accepted: false, grant: e.target.value })} />
        </label>}
        <label><input type="checkbox" checked={include.accepted}
          onChange={e => update({ ...include, accepted: e.target.checked })} />
          我已核对署名、使用和修改条件，并有权在此程序中分发模型、贴图和动作。</label>
      </>}
    </>}
  </fieldset>
}
