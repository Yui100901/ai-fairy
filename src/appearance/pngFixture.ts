// Synthetic decoder input for WebView tests. A byte tag follows the PNG
// signature. Pixel and dimension checks run on real generated files in Rust.
export function testPng(tag = 'a', frames?: number) {
  const prefix = frames === undefined ? 0 : 12
  const packet = new Uint8Array(prefix + 8 + tag.length)
  if (frames !== undefined) {
    packet.set([65, 70, 83, 80, 1, 0, frames, 0])
    new DataView(packet.buffer).setUint32(8, packet.length - prefix, true)
  }
  packet.set([137, 80, 78, 71, 13, 10, 26, 10], prefix)
  packet.set(Array.from(tag, char => char.charCodeAt(0)), prefix + 8)
  return packet
}
