import { analyze, type AnalyzeOpts } from "./dsp.ts";

self.onmessage = (e: MessageEvent<{ samples: Float32Array; sr: number; opts?: AnalyzeOpts }>) => {
  try {
    const { samples, sr, opts } = e.data;
    const result = analyze(samples, sr, (p, label) => self.postMessage({ type: "progress", p, label }), opts);
    self.postMessage({ type: "done", result });
  } catch (err) {
    self.postMessage({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
};
