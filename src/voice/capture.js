// Same-origin AudioWorklet. The context supplies 16 kHz mono, with no output.
const blockBytes = 1024 * 2
const blocks = 8
const limit = 60 * 16000

class Capture extends AudioWorkletProcessor {
  constructor({ processorOptions: { id } }) {
    super()
    this.id = id
    this.free = Array.from({ length: blocks }, () => new ArrayBuffer(blockBytes))
    this.samples = 0
    this.seq = 0
    this.returned = 0
    this.closed = false
    this.port.onmessage = ({ data }) => {
      if (this.closed) return
      if (data?.id !== id) return this.stop('error')
      if (data.kind === 'finish' || data.kind === 'cancel') return this.stop(data.kind)
      if (data.kind !== 'recycle' || data.seq !== this.returned || data.seq >= this.seq ||
          !(data.pcm instanceof ArrayBuffer) || data.pcm.byteLength !== blockBytes) return this.stop('error')
      this.returned++
      this.free.push(data.pcm)
    }
  }

  send() {
    const buffer = this.current.buffer
    // One bounded copy for a short tail. Never expose unused bytes.
    const pcm = this.offset === blockBytes ? buffer : buffer.slice(0, this.offset)
    if (pcm !== buffer) new Uint8Array(buffer).fill(0)
    this.current = undefined
    this.port.postMessage({ id: this.id, kind: 'block', seq: this.seq++, pcm }, [pcm])
  }

  stop(reason) {
    if (this.closed) return
    this.closed = true
    if (this.current) {
      if (reason === 'finish') this.send()
      else new Uint8Array(this.current.buffer).fill(0)
      this.current = undefined
    }
    this.free.length = 0
    if (reason !== 'cancel') this.port.postMessage({
      id: this.id, kind: reason === 'finish' ? 'done' : 'error', seq: this.seq, samples: this.samples,
    })
    this.port.onmessage = null
  }

  process(inputs) {
    if (this.closed) return false
    const mono = inputs[0]?.[0]
    if (!mono?.length) return true
    let i = 0
    while (i < mono.length) {
      if (!this.current) {
        // Never wait for the consumer or queue unbounded audio on a stalled page.
        const pcm = this.free.pop()
        if (!pcm) {
          this.stop('error')
          return false
        }
        this.current = new DataView(pcm)
        this.offset = 0
      }
      const view = this.current
      let offset = this.offset
      const count = Math.min(mono.length - i, (blockBytes - offset) / 2, limit - this.samples)
      const end = i + count
      for (; i < end; i++, offset += 2) {
        const value = Math.max(-32768, Math.min(32767, Math.round(mono[i] * 32768)))
        view.setInt16(offset, value, true)
      }
      this.offset = offset
      this.samples += count
      if (offset === blockBytes) this.send()
      if (this.samples === limit) {
        this.stop('finish')
        return false
      }
    }
    return true
  }
}
registerProcessor('fairy-mono', Capture)
