import {
  BlobSource,
  type EncodedPacket,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  type StreamTargetChunk,
} from 'mediabunny';

export interface MuxOptions {
  title?: string;
  /** Called with the current position (seconds) on each video key frame. */
  onProgress?: (seconds: number) => void;
  /** Aborting stops muxing and closes the target. */
  signal?: AbortSignal;
  /** Awaited between packets; used to hold while the export is paused. */
  checkpoint?: () => Promise<void>;
}

/**
 * Combines a video-only and an audio-only (fragmented) MP4 into one regular
 * MP4 by copying the encoded packets: no decoding or re-encoding.
 * Packets are interleaved by timestamp so the muxer never buffers a whole track.
 * If anything fails (or is cancelled), the target stream is closed.
 */
export async function muxAudioVideo(
  video: Blob,
  audio: Blob | null,
  target: WritableStream<StreamTargetChunk>,
  options: MuxOptions = {},
): Promise<void> {
  const { title, onProgress, signal, checkpoint } = options;
  const videoInput = new Input({ formats: [MP4], source: new BlobSource(video) });
  const audioInput = audio ? new Input({ formats: [MP4], source: new BlobSource(audio) }) : null;
  let output: Output | null = null;

  try {
    const videoTrack = await videoInput.getPrimaryVideoTrack();
    if (!videoTrack) throw new Error('The downloaded video stream has no video track.');
    const audioTrack = audioInput ? await audioInput.getPrimaryAudioTrack() : null;

    const videoCodec = videoTrack.codec;
    if (!videoCodec) throw new Error('Unsupported video codec.');
    const audioCodec = audioTrack?.codec ?? null;

    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(target, { chunked: true, chunkSize: 8 * 2 ** 20 }),
    });
    const videoSource = new EncodedVideoPacketSource(videoCodec);
    output.addVideoTrack(videoSource, { rotation: videoTrack.rotation });
    const audioSource = audioTrack && audioCodec ? new EncodedAudioPacketSource(audioCodec) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    if (title) output.setMetadataTags({ title });

    await output.start();

    const videoConfig = await videoTrack.getDecoderConfig();
    const audioConfig = audioTrack ? await audioTrack.getDecoderConfig() : null;
    if (!videoConfig) throw new Error('Could not read the video stream configuration.');

    const videoPackets = new EncodedPacketSink(videoTrack).packets()[Symbol.asyncIterator]();
    const audioPackets = audioTrack && audioSource
      ? new EncodedPacketSink(audioTrack).packets()[Symbol.asyncIterator]()
      : null;

    let v: EncodedPacket | null = (await videoPackets.next()).value ?? null;
    let a: EncodedPacket | null = audioPackets ? ((await audioPackets.next()).value ?? null) : null;
    let firstVideo = true;
    let firstAudio = true;

    while (v || a) {
      if (checkpoint) await checkpoint();
      if (signal?.aborted) throw new Error('Cancelled.');
      if (v && (!a || v.timestamp <= a.timestamp)) {
        await videoSource.add(v, firstVideo ? { decoderConfig: videoConfig } : undefined);
        firstVideo = false;
        if (v.type === 'key') onProgress?.(v.timestamp);
        v = (await videoPackets.next()).value ?? null;
      } else if (a && audioSource && audioPackets) {
        await audioSource.add(a, firstAudio && audioConfig ? { decoderConfig: audioConfig } : undefined);
        firstAudio = false;
        a = (await audioPackets.next()).value ?? null;
      }
    }

    await output.finalize();
  } catch (err) {
    // Close the target so the caller can delete the partial file.
    if (output && (output.state === 'started' || output.state === 'finalizing')) {
      await output.cancel().catch(() => {}); // closes the target
    } else if (!output || output.state === 'pending') {
      await target.abort(err).catch(() => {}); // the output never took hold of it
    }
    throw err;
  } finally {
    videoInput.dispose?.();
    audioInput?.dispose?.();
  }
}
