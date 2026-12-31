import source from '../../src/voice/capture.js?raw'

export interface Packet {
  kind: 'block' | 'error' | 'done'
  id: string
  seq: number
  samples?: number
  pcm?: ArrayBuffer
}

interface Processor {
  process(inputs: Float32Array[][]): boolean
  port: { onmessage?: (event: { data: unknown }) => void }
}

// Use the exact standalone worklet, including its constructor and control port.
export function voiceProcessor(id: string, postMessage: (packet: Packet, transfer?: ArrayBuffer[]) => void) {
  let processor!: Processor
  const register = (_: string, Capture: new (options: object) => Processor) => {
    processor = new Capture({ processorOptions: { id } })
  }
  const run = new Function('AudioWorkletProcessor', 'registerProcessor', source)
  run(class { port = { postMessage } }, register)
  return {
    process: (input?: Float32Array) => processor.process(input ? [[input]] : []),
    control: (data: unknown) => processor.port.onmessage?.({ data }),
  }
}
