// Convert the device's audio clock to mono 16 kHz, sending 20 ms at a time.
class MeetingMicrophone extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ticks = this.sum = this.samples = this.index = 0
    this.packet = new Int16Array(321)
    this.packet[0] = 1
  }
  process(inputs) {
    for (const sample of inputs[0]?.[0] || []) {
      this.sum += sample
      this.samples++
      this.ticks += 16000
      if (this.ticks < sampleRate) continue
      this.ticks -= sampleRate
      this.packet[++this.index] = Math.max(-1, Math.min(1, this.sum / this.samples)) * 32767
      this.sum = this.samples = 0
      if (this.index === 320) {
        this.port.postMessage(this.packet.buffer)
        this.index = 0
      }
    }
    return true
  }
}
registerProcessor('meeting-mic', MeetingMicrophone)
