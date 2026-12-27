import { findBeats, speechSpans } from './dsp/listen.ts';

self.onmessage = ({ data }: MessageEvent<{ type: 'speech' | 'beats'; x: Float32Array }>) => {
  (self as unknown as Worker).postMessage(data.type === 'speech' ? { type: 'speech', spans: speechSpans(data.x) } : { type: 'beats', ...findBeats(data.x) });
};
