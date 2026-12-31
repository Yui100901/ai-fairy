import { Fragment, useEffect, useState } from 'react'
import { extensions, listDevices, type Device, type Extension, readGrants, saveGrants, listVolumes, type Volume, currentValue, useMetrics, type Metric, type Permissions, type Reading } from './client'
import './settings.css'

const extra = Object.keys(extensions) as Extension[]
function display(reading?: Reading) {
  const value = currentValue(reading)
  if (!reading || value === undefined) return reading?.reason ?? '等待读数'
  if (reading.metric === 'vram' && reading.usedBytes != null && reading.totalBytes) {
    const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2)
    return value.toFixed(1) + '% · ' + gib(reading.usedBytes) + ' / ' + gib(reading.totalBytes) + ' GiB'
  }
  if (reading.unit === '%') return value.toFixed(1) + '%'
  const unit = reading.unit === 'B' ? 1024 : 1000
  const labels = reading.unit === 'B' ? ['B', 'KiB', 'MiB', 'GiB', 'TiB'] : ['B/s', 'kB/s', 'MB/s', 'GB/s']
  let scaled = value, index = 0
  while (scaled >= unit && index + 1 < labels.length) { scaled /= unit; index++ }
  return scaled.toFixed(index ? 1 : 0) + ' ' + labels[index]
}

function Preview({ grants }: { grants: Permissions }) {
  const requested: Metric[] = []
  if (grants.cpu) requested.push('cpu')
  if (grants.memory) requested.push('memory')
  if (grants.network) requested.push('download', 'upload')
  if (grants.volume) requested.push('diskUsed', 'diskFree')
  const extended = extra.filter(key => !!grants[key])
  requested.push(...extended)
  const read = useMetrics(requested)
  if (!requested.length) return null
  const disk = (m: 'diskUsed' | 'diskFree') => read[m]?.scope === grants.volume ||
    (read[m]?.scope === 'volume' && read[m]?.status === 'missing') ? display(read[m]) : '等待读数'
  return <dl>
    {grants.cpu && <><dt>CPU 总使用率</dt><dd>{display(read.cpu)}</dd></>}
    {grants.memory && <><dt>物理内存已用</dt><dd>{display(read.memory)}</dd></>}
    {grants.network && <><dt>下载</dt><dd>{display(read.download)}</dd>
      <dt>上传</dt><dd>{display(read.upload)}</dd></>}
    {grants.volume && <><dt>卷已用</dt><dd>{disk('diskUsed')}</dd>
      <dt>可用空间</dt><dd>{disk('diskFree')}</dd></>}
    {extended.map(key => <Fragment key={key}>
      <dt>{extensions[key]}</dt>
      <dd>{read[key]?.scope === grants[key] ? display(read[key]) : read[key]?.reason ?? '等待读数'}</dd>
    </Fragment>)}
  </dl>
}

function Devices({ grants, change }: { grants: Permissions; change: (next: Permissions) => void }) {
  const [items, set] = useState<Device[]>()
  const [error, fail] = useState(false)
  const [busy, wait] = useState(false)
  async function refresh() {
    wait(true)
    fail(false)
    try { set(await listDevices()) } catch { fail(true) }
    finally { wait(false) }
  }
  return <>
    <div><button type="button" disabled={busy} onClick={() => void refresh()}>{items ? '刷新扩展设备' : '列出扩展设备'}</button></div>
    {error && <p role="alert">无法读取设备列表，请稍后重试。</p>}
    {(items || extra.some(k => grants[k])) && <p>Windows 显示所选 GPU 最忙引擎的使用率，Linux 和 macOS 使用驱动报告的整卡利用率。显存只统计有明确容量的本地显存，Linux 可能含固定预留，不含动态共享内存或统一内存。物理磁盘繁忙度按处理 I/O 的时间计算，与卷剩余空间无关。</p>}
    {extra.map(key => {
      if (!items && !grants[key]) return null
      const devices = items?.filter(d => d.metric === key) ?? []
      const unavailable = devices.filter(d => !d.id || d.status !== 'ready')
      return <Fragment key={key}>
        <label>{extensions[key]}<select value={grants[key] ?? ''}
          onChange={e => change({ ...grants, [key]: e.target.value || null })}>
          <option value="">关闭</option>
          {grants[key] && !devices.some(d => d.id === grants[key]) &&
            <option disabled value={grants[key]!}>{items ? '原设备不可用' : '已选择设备'} · {grants[key]!.slice(0, 8)}</option>}
          {devices.map(d => d.id && d.status === 'ready' &&
            <option value={d.id} key={d.id}>{d.label} · {d.id.slice(0, 8)}</option>)}
        </select></label>
        {unavailable.map((d, i) => <small key={i}>{extensions[key]} · {d.label} · {d.reason ?? '暂不支持'}</small>)}
      </Fragment>
    })}
  </>
}

function Controls() {
  const [grants, set] = useState<Permissions>()
  const [volumes, list] = useState<Volume[]>()
  const [visible, show] = useState(!document.hidden)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  useEffect(() => {
    let active = true
    function visibility() { show(!document.hidden) }
    document.addEventListener('visibilitychange', visibility)
    void readGrants().then(data => {
      if (active) set(data)
    }, () => { if (active) fail('无法读取授权，请收起后重试。') })
    return () => {
      active = false
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  async function change(permissions: Permissions) {
    wait(true)
    fail('')
    try {
      set(await saveGrants(permissions))
    } catch { fail('保存失败，仍使用原设置。请收起重读授权并检查本机存储权限。') }
    finally { wait(false) }
  }

  async function loadVolumes() {
    wait(true)
    fail('')
    try {
      const items = await listVolumes()
      list(items)
      if (!items.length) fail('未发现支持的本地卷。')
    } catch { fail('无法列出本地卷，请检查权限或稍后再试。') }
    finally { wait(false) }
  }

  return <section className="metric-settings" aria-label="监控授权">
    <p>选择可用于本机资源提醒和网速显示的指标。扩展设备需手动列出和选择。默认全部关闭，只有下方预览或其他功能订阅时才采样。取消勾选或关闭卷监控即可撤权。</p>
    <p>只在本机计算汇总值，不读取网络内容、连接对象、文件名、窗口标题或进程列表。不会上传或发给模型。</p>
    {grants ? <>
      <fieldset disabled={busy}>
        <legend>允许采样</legend>
        {([['cpu', 'CPU 总使用率'], ['memory', '物理内存已用比例'], ['network', '整机下载和上传速度']] as const)
          .map(([key, label]) => <label key={key}><input type="checkbox" checked={grants[key]}
            onChange={e => void change({ ...grants, [key]: e.target.checked })} />{label}</label>)}
        <div>
          <label>本地卷
            <select value={grants.volume ?? ''} onChange={e => void change({ ...grants, volume: e.target.value || null })}>
              <option value="">关闭卷监控</option>
              {grants.volume && !volumes?.some(v => v.id === grants.volume) &&
                <option value={grants.volume}>{volumes ? '原卷当前不可用' : '已选择一个卷'}</option>}
              {volumes?.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => void loadVolumes()}>{volumes ? '刷新列表' : '列出本地卷'}</button>
        </div>
        <Devices grants={grants} change={next => void change(next)} />
      </fieldset>
      <p>选卷后读取该卷已用比例和当前用户可用字节数。网速按已连接的受支持网卡汇总，使用十进制字节单位。</p>
      {visible && <Preview grants={grants} />}
    </> : !error && <p>正在读取授权…</p>}
    {error && <p role="alert">{error}</p>}
  </section>
}

export function MetricSettings() {
  const [expanded, expand] = useState(false)
  return <details className="voice-components" onToggle={e => expand(e.currentTarget.open)}>
    <summary>本机资源监控</summary>
    {expanded && <Controls />}
  </details>
}
