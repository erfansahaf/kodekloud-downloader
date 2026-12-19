import { readFileSync } from 'node:fs';
import { ALL_FORMATS, BufferSource, Input, type StreamTargetChunk } from 'mediabunny';
import { expect, it } from 'vitest';
import { muxAudioVideo } from '../lib/remux';

// Fragmented MP4s shaped like Vimeo's DASH streams: video-only and audio-only.
const fixture = (name: string) => new Blob([readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]);

async function mux(video: Blob, audio: Blob | null) {
  let size = 0;
  const writes: StreamTargetChunk[] = [];
  const target = new WritableStream<StreamTargetChunk>({
    write(chunk) {
      writes.push({ ...chunk, data: chunk.data.slice() });
      size = Math.max(size, chunk.position + chunk.data.byteLength);
    },
  });
  const progress: number[] = [];
  await muxAudioVideo(video, audio, target, { title: 'Lesson', onProgress: (s) => progress.push(s) });
  const out = new Uint8Array(size);
  for (const w of writes) out.set(w.data, w.position);
  return { out, progress };
}

it('combines separate video and audio streams into one MP4 without re-encoding', async () => {
  const { out, progress } = await mux(fixture('video-only.mp4'), fixture('audio-only.mp4'));

  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(out) });
  expect(await input.getMimeType()).toMatch(/^video\/mp4/);
  const video = await input.getPrimaryVideoTrack();
  const audio = await input.getPrimaryAudioTrack();
  expect(video?.codec).toBe('avc');
  expect(audio?.codec).toBe('aac');
  expect(video?.codedWidth).toBe(160);
  expect(await input.computeDuration()).toBeGreaterThan(1.9);
  expect((await input.getMetadataTags()).title).toBe('Lesson');
  expect(progress.length).toBeGreaterThan(0);
});

it('works without an audio stream', async () => {
  const { out } = await mux(fixture('video-only.mp4'), null);
  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(out) });
  expect((await input.getTracks()).map((t) => t.type)).toEqual(['video']);
});

it('stops and closes the target when cancelled', async () => {
  const controller = new AbortController();
  let closedOrAborted = false;
  const target = new WritableStream<StreamTargetChunk>({
    write() {},
    close() { closedOrAborted = true; },
    abort() { closedOrAborted = true; },
  });
  let packets = 0;
  const run = muxAudioVideo(fixture('video-only.mp4'), fixture('audio-only.mp4'), target, {
    signal: controller.signal,
    checkpoint: async () => {
      if (++packets === 5) controller.abort();
    },
  });
  await expect(run).rejects.toThrow('Cancelled.');
  expect(closedOrAborted).toBe(true);
  expect(packets).toBe(5);
});

it('holds at the checkpoint (pause) and continues afterwards', async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let calls = 0;
  let finished = false;
  const target = new WritableStream<StreamTargetChunk>({ write() {} });
  const run = muxAudioVideo(fixture('video-only.mp4'), fixture('audio-only.mp4'), target, {
    checkpoint: () => (++calls === 3 ? held : Promise.resolve()),
  }).then(() => (finished = true));
  await new Promise((r) => setTimeout(r, 30));
  expect(calls).toBe(3);
  expect(finished).toBe(false);
  release();
  await run;
  expect(finished).toBe(true);
});
