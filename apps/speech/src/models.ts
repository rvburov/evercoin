// Две модели GigaAM (Сбер, MIT) через sherpa-onnx. Первая пишет текст
// с цифрами и знаками. Вторая пишет числа словами: по ней сервер API сверяет
// суммы — вместе модели ошибаются в одном и том же числе очень редко.
import { join } from "node:path";
import sherpa from "sherpa-onnx-node";
import { RATE } from "./audio.js";
import { needsCheck } from "./numbers.js";
import { splitSamples } from "./split.js";

export interface Heard {
  text: string;
  // Та же запись второй моделью; нет — сверять нечего
  second?: string;
}
export type Recognize = (samples: Float32Array, check: boolean) => Promise<Heard>;

type Model = Awaited<ReturnType<typeof load>>;

const load = (dir: string) =>
  sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: RATE, featureDim: 64 },
    modelConfig: {
      transducer: { encoder: join(dir, "encoder.int8.onnx"), decoder: join(dir, "decoder.onnx"), joiner: join(dir, "joiner.onnx") },
      tokens: join(dir, "tokens.txt"),
      modelType: "nemo_transducer",
      numThreads: 2,
      provider: "cpu",
    },
  });

async function read(model: Model, parts: Float32Array[]): Promise<string> {
  const texts: string[] = [];
  for (const samples of parts) {
    const stream = model.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples });
    texts.push((await model.decodeAsync(stream)).text.trim());
  }
  return texts.filter(Boolean).join(" ");
}

export async function loadModels(dir: string): Promise<Recognize> {
  const main = await load(join(dir, "main"));
  const numbers = await load(join(dir, "numbers"));
  return async (samples, check) => {
    const parts = splitSamples(samples);
    const text = await read(main, parts);
    return check && needsCheck(text) ? { text, second: await read(numbers, parts) } : { text };
  };
}
