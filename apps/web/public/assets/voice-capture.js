// The AudioContext supplies mono PCM at 16 kHz. Keep inference off the audio thread.
class Capture extends AudioWorkletProcessor {
  buffer = new Float32Array(1600);
  used = 0;
  constructor() {
    super();
    this.port.onmessage = () => {
      if (this.used) this.port.postMessage(this.buffer.slice(0, this.used));
      this.port.postMessage(null);
    };
  }
  process(inputs) {
    const channel = inputs[0][0];
    if (channel) for (const sample of channel) {
      this.buffer[this.used++] = sample;
      if (this.used === this.buffer.length) {
        this.port.postMessage(this.buffer);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor("voice-capture", Capture);
