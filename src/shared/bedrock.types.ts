/**
 * Per-call knobs. Callers doing many small parallel calls (e.g. BOM map-reduce)
 * lower the token cap to cut latency: a smaller cap makes each call return
 * sooner. Omitted -> the transport's default.
 */
export type ConverseOptions = {
  maxTokens?: number;
};
