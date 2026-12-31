import { Zip } from './zip'

let zip: Zip | undefined
self.onmessage = ({ data }) => {
  try {
    if (data === 'finish') {
      if (!zip) throw Error('请先选择作品。')
      self.postMessage({ result: zip.finish() })
      zip = undefined
      return
    }
    if (data instanceof ArrayBuffer) {
      if (!zip) throw Error('请先选择作品。')
      zip.write(data)
    } else {
      if (zip) throw Error('正在导出，请稍后重试。')
      zip = new Zip(data)
    }
    self.postMessage({})
  } catch (e) {
    zip = undefined
    self.postMessage({ error: e instanceof Error ? e.message : '导出失败' })
  }
}
