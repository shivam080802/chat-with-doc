/**
 * Long-lived responses (chat answers over SSE) register a stop callback here, so a shutting
 * down API can end them on purpose (an error event, the partial answer saved) instead of
 * being killed mid-stream by the shutdown timeout. Per process, by design: each replica
 * stops only its own streams.
 */
const live = new Set<() => void>();

export function trackLiveStream(stop: () => void): () => void {
  live.add(stop);
  return () => live.delete(stop);
}

/** Stops every live stream; returns how many there were. */
export function stopLiveStreams(): number {
  const count = live.size;
  for (const stop of [...live]) stop();
  live.clear();
  return count;
}
