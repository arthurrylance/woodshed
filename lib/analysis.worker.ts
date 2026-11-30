import { analyze } from "./dsp.ts";

self.onmessage = (e: MessageEvent<{ samples: Float32Array; sr: number }>) => {
  try {
    const { samples, sr } = e.data;
    const result = analyze(samples, sr, (p, label) => self.postMessage({ type: "progress", p, label }));
    self.postMessage({ type: "done", result });
  } catch (err) {
    self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
