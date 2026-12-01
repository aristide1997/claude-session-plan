import { createPlanReducer } from './plan.mjs';

const newline = 10;

// Follows a Claude transcript (.jsonl) through `io`, reading only bytes appended since the last read.
export function createTranscript(io, chunkSize = 1 << 20) {
  const decoder = new TextDecoder();
  let offset, rest, reducer;
  let queue = Promise.resolve();

  function reset() {
    offset = 0;
    rest = new Uint8Array(0);
    reducer = createPlanReducer();
  }

  function consume(bytes) {
    let entry;
    try { entry = JSON.parse(decoder.decode(bytes)); } catch { return; }
    reducer.apply(entry);
  }

  async function readNewBytes() {
    const size = await io.size();
    if (size < offset) reset();
    while (offset < size) {
      const chunk = await io.read(offset, Math.min(chunkSize, size - offset));
      if (!chunk.length) break;
      offset += chunk.length;
      const data = new Uint8Array(rest.length + chunk.length);
      data.set(rest);
      data.set(chunk, rest.length);
      let start = 0;
      for (let end = data.indexOf(newline); end !== -1; end = data.indexOf(newline, start)) {
        consume(data.subarray(start, end));
        start = end + 1;
      }
      rest = data.slice(start);
    }
    return reducer.plan();
  }

  function serially(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }

  reset();
  return {
    read: () => serially(readNewBytes),
    apply: entries => serially(() => {
      for (const entry of entries) reducer.apply(entry);
      return reducer.plan();
    }),
  };
}
