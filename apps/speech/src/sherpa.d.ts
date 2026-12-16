// У sherpa-onnx-node нет своих типов: описано только то, чем пользуемся.
declare module "sherpa-onnx-node" {
  interface Stream {
    acceptWaveform(wave: { sampleRate: number; samples: Float32Array }): void;
  }
  class OfflineRecognizer {
    static createAsync(config: object): Promise<OfflineRecognizer>;
    createStream(): Stream;
    decodeAsync(stream: Stream): Promise<{ text: string }>;
  }
  const sherpa: { OfflineRecognizer: typeof OfflineRecognizer };
  export default sherpa;
}
