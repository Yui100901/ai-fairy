// Used only by the browser's dedicated Worker. Stored ZIP32 matches Rust.
import { block, header, Limits, utf8, validate, type Bytes, type Plan } from './wire'

const table = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
  return value
})

function record(central: boolean, path: string, size: number, offset: number, crc: number) {
  const n = central ? 6 : 4
  const bytes = new Uint8Array((central ? 46 : 30) + path.length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true)
  if (central) {
    view.setUint16(4, 20, true)
    view.setUint32(42, offset, true)
  }
  view.setUint16(n, 20, true)
  view.setUint16(n + 2, 0x800, true)
  view.setUint16(n + 8, 0x21, true)
  view.setUint32(n + 10, crc, true)
  view.setUint32(n + 14, size, true)
  view.setUint32(n + 18, size, true)
  view.setUint16(n + 22, path.length, true)
  bytes.set(utf8(path), bytes.length - path.length)
  return bytes
}

export class Zip {
  private names: string[]
  private limits = new Limits()
  private bodies: (Blob | Bytes)[] = []
  private directory: Bytes[] = []
  private current: Blob[] = []
  private offset = 0
  private size = 0
  private crc = 0xffffffff

  constructor(plan: Plan) { this.names = validate(plan) }
  write(buffer: ArrayBuffer) {
    const view = new DataView(buffer)
    if (buffer.byteLength <= header || buffer.byteLength > header + block ||
      view.getUint32(0) !== 0x41464b31 || view.getUint32(36, true) !== this.directory.length ||
      view.getUint32(40, true) !== this.offset) throw Error('归档分块顺序错误')
    const path = this.names[this.directory.length]
    const size = view.getUint32(44, true)
    const data = new Uint8Array(buffer, header)
    if (!path || data.length !== Math.min(size - this.offset, block)) throw Error('归档分块越界')
    if (!this.offset) {
      this.limits.add(path, size)
      this.size = size
    }
    if (this.size !== size) throw Error('文件大小发生变化')
    for (const byte of data) this.crc = table[(this.crc ^ byte) & 255]! ^ (this.crc >>> 8)
    this.current.push(new Blob([data]))
    this.offset += data.length
    if (this.offset === size) {
      const start = this.limits.local - size - path.length - 30
      this.directory.push(record(true, path, size, start, ~this.crc))
      this.bodies.push(record(false, path, size, start, ~this.crc), ...this.current)
      this.current = []
      this.offset = 0
      this.crc = 0xffffffff
    }
  }
  finish() {
    if (this.directory.length !== this.names.length) throw Error('归档尚未完成')
    const end = new Uint8Array(22)
    const tail = new DataView(end.buffer)
    tail.setUint32(0, 0x06054b50, true)
    tail.setUint16(8, this.directory.length, true)
    tail.setUint16(10, this.directory.length, true)
    tail.setUint32(12, this.limits.central, true)
    tail.setUint32(16, this.limits.local, true)
    return new Blob([...this.bodies, ...this.directory, end], { type: 'application/zip' })
  }
}
