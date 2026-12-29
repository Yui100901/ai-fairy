import type { Service } from '../tts'

const entries = { headers: '普通请求头', voices: '音色映射', emotions: '情感映射' }
const fields = Object.keys(entries) as Array<keyof typeof entries>
type Pairs = Array<[string, string]>
export type Maps = Record<keyof typeof entries, Pairs>

export function serviceMaps(service: Service): Maps {
  return { headers: Object.entries(service.headers ?? {}), voices: Object.entries(service.voices ?? {}),
    emotions: Object.entries(service.emotions ?? {}) }
}

const sensitive = /auth|token|key|secret|pass|credential|signature|cookie/i
const managed = /^(?:(?:proxy|x-forwarded|sec)-|(?:host|connection|transfer-encoding|upgrade|content-length|content-type|content-encoding|accept-encoding|expect|te|trailer|keep-alive|cookie|set-cookie|origin|referer|forwarded|x-http-method-override|x-original-url|x-rewrite-url)$)/i

function checkHeaders(service: Service, rows: Pairs) {
  const secret = service.secretHeader
  const invalid = (name: string) => !/^[A-Za-z0-9!#$%&'*+.^_\x60|~-]{1,128}$/.test(name) || managed.test(name)
  if (secret && invalid(secret)) return '敏感请求头名称无效或已由客户端管理。'
  if (rows.length > 16) return '最多可设置 16 个普通请求头。'
  for (const [name, value] of rows) {
    if (sensitive.test(name)) return '认证信息请使用敏感请求头。'
    if (invalid(name)) return '普通请求头名称无效或已由客户端管理。'
    if (name.toLowerCase() === secret?.toLowerCase()) return '敏感请求头和普通请求头重名。'
    if (value.length > 1024 || /[^ -~]|{{|}}/.test(value)) return '普通请求头的值只允许固定的可见 ASCII 文本。'
  }
}

// Keep incomplete or duplicate rows in the form until validation. Converting to
// a dictionary first would silently replace a header the user had already set.
export function withMaps(draft: Service, maps: Maps) {
  const service = { ...draft }
  let error = checkHeaders(draft, maps.headers)
  for (const key of fields) {
    const rows = maps[key]
    const names = rows.map(([name]) => key === 'headers' ? name.toLowerCase() : name)
    if (rows.some(([name, value]) => !name.trim() || !value.trim())) error ??= entries[key] + '的两项都要填写。'
    if (new Set(names).size !== names.length) error ??= entries[key] + '的名称重复。'
    if (key !== 'headers' && new Set(rows.map(pair => pair[1])).size !== rows.length) {
      error ??= entries[key] + '的实际值重复。'
    }
    if (rows.length) service[key] = Object.fromEntries(rows)
    else delete service[key]
  }
  return { service, error }
}

export function HttpFields({ service, change, maps, setMaps }: {
  service: Service
  change: (next: Partial<Service>) => void
  maps: Maps
  setMaps: (next: Maps) => void
}) {
  return <>
    <label>POST 请求体 · JSON
      <textarea className="tts-json" aria-label="JSON 请求模板" rows={8} value={service.template ?? ''}
        spellCheck={false} onChange={e => change({ template: e.target.value })} />
    </label>
    <p>保留完整的 <code>{'"{{text}}"'}</code> 占位值，双引号使用英文。可选字段也使用双花括号，包括 model、voice、language、speed、pitch、volume、emotion、instructions。数字会按数值传递。</p>
    <div className="tts-grid">
      <label>响应类型
        <select value={service.audioPath === undefined ? 'audio' : 'json'}
          onChange={e => change({ audioPath: e.target.value === 'audio' ? undefined : 'data.audio' })}>
          <option value="audio">直接返回音频</option>
          <option value="json">JSON 中的 Base64</option>
        </select>
      </label>
      {service.audioPath !== undefined && <label>音频字段路径
        <input type="text" placeholder="data.audio" value={service.audioPath}
          onChange={e => change({ audioPath: e.target.value })} />
      </label>}
      <label>最低语速
        <input type="number" min="0.1" max="10" step="0.05" value={service.minSpeed ?? ''} placeholder="0.25"
          onChange={e => change({ minSpeed: e.target.value ? Number(e.target.value) : undefined })} />
      </label>
      <label>最高语速
        <input type="number" min="0.1" max="10" step="0.05" value={service.maxSpeed ?? ''} placeholder="4"
          onChange={e => change({ maxSpeed: e.target.value ? Number(e.target.value) : undefined })} />
      </label>
    </div>
    <p>普通请求头随配置保存。密钥请使用下方的敏感请求头，切勿写入模板或普通请求头。</p>
    {fields.map(key => {
      const rows = maps[key]
      const title = entries[key]
      function edit(next: Pairs) { setMaps({ ...maps, [key]: next }) }
      return <div className="tts-map" key={key} role="group" aria-label={title}>
        {rows.map(([name, value], i) => <div className="tts-pair" key={i}>
          <input type="text" aria-label={title + '名称 ' + (i + 1)}
            placeholder={key === 'headers' ? 'X-Client' : key === 'voices' ? '音色显示名' : '例如 活泼'}
            value={name} onChange={e => edit(rows.map((row, j) => i === j ? [e.target.value, value] : row))} />
          <input type={key === 'headers' && sensitive.test(name) ? 'password' : 'text'}
            autoComplete="off" disabled={key === 'headers' && sensitive.test(name)}
            aria-label={title + '值 ' + (i + 1)}
            placeholder={key === 'headers' ? '普通值' : key === 'voices' ? '音色 ID' : '例如 happy'}
            value={value} onChange={e => edit(rows.map((row, j) => i === j ? [name, e.target.value] : row))} />
          <button type="button" aria-label={'移除' + title + ' ' + (i + 1)}
            onClick={() => edit(rows.filter((_, j) => i !== j))}>移除</button>
        </div>)}
        <button type="button" onClick={() => edit([...rows, ['', '']])}>添加{title}</button>
      </div>
    })}
  </>
}
