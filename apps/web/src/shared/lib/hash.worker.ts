import { createSHA256 } from 'hash-wasm';

self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  try {
    const hasher = await createSHA256();
    const reader = data.stream().getReader();
    for (let r = await reader.read(); !r.done; r = await reader.read()) hasher.update(r.value);
    self.postMessage({ hash: hasher.digest('hex') });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
