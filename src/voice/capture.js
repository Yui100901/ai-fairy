// Loaded as a same-origin AudioWorklet module. The context resamples to 16 kHz.
// No output is written to the audio graph, so the microphone is never monitored.
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (mono?.length) this.port.postMessage(mono)
    return true
  }
}
registerProcessor('fairy-mono', Capture)
