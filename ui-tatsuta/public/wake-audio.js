// Collects microphone samples into blocks for the recognizer, which expects 16-bit sample values.
class WakeCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(4096);
    this.length = 0;
  }
  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.block[this.length++] = sample * 0x8000;
      if (this.length === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(4096);
        this.length = 0;
      }
    }
    return true;   // the output stays silent
  }
}
registerProcessor('wake-capture', WakeCapture);
