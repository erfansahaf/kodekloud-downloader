import { browser } from 'wxt/browser';
import type { StreamSpec, VideoTaskEvent } from '@/lib/messages';
import { PauseGate } from '@/lib/pause-gate';
import { muxAudioVideo } from '@/lib/remux';

/**
 * Downloads a lesson's video and audio streams into the extension's private
 * file system (OPFS, so large files don't sit in memory), muxes them into one
 * MP4, and hands back a blob: URL for chrome.downloads.
 */

const TMP_DIR = 'kk-tmp';
const PREFETCH = 4;
const RETRIES = 3;
const SEGMENT_TIMEOUT_MS = 60_000;
/** Fresh-link requests allowed per video before giving up. */
const MAX_REFRESHES = 3;

type StreamKind = 'video' | 'audio';

interface Task {
  id: string;
  title: string;
  duration: number;
  specs: { video: StreamSpec; audio: StreamSpec | null };
  abort: AbortController;
  gate: PauseGate;
  /** Controllers for segment fetches in flight; aborted on pause so it takes effect at once. */
  batches: Set<AbortController>;
  /** Set while waiting for fresh links from the service worker. */
  refresh: { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } | null;
  refreshes: number;
  blobUrl?: string;
}
const tasks = new Map<string, Task>();

const emit = (event: VideoTaskEvent) => browser.runtime.sendMessage(event).catch(() => {});

async function tmpDir(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(TMP_DIR, { create: true });
}

/** Removes leftovers from earlier sessions (e.g. the browser closed mid-download). Never throws. */
export async function clearTmp(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry(TMP_DIR, { recursive: true });
  } catch {
    // Nothing to clear, or OPFS unavailable (the task itself will report that).
  }
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`The video server returned HTTP ${status}.`);
  }
}

/** Refused (signed link expired or revoked) or unreachable: fresh links may help. */
function isLinkFailure(err: unknown): boolean {
  if (err instanceof HttpError) return [401, 403, 410].includes(err.status);
  // fetch() network/CORS failures are TypeErrors; our per-request timeout is a TimeoutError.
  return err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError');
}

async function fetchBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(SEGMENT_TIMEOUT_MS)]),
        credentials: 'omit',
      });
      if (res.ok) return await res.arrayBuffer();
      throw new HttpError(res.status);
    } catch (err) {
      if (signal.aborted) throw err;
      const status = err instanceof HttpError ? err.status : 0;
      const retryable = status === 0 || status === 429 || status >= 500;
      if (!retryable || attempt >= RETRIES) throw err;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

/** Asks the service worker for fresh signed links; both streams share one request. */
function requestFreshLinks(task: Task): Promise<void> {
  if (task.refresh) return task.refresh.promise;
  if (task.refreshes >= MAX_REFRESHES) {
    return Promise.reject(new Error('Vimeo keeps refusing this video’s download links.'));
  }
  task.refreshes++;
  let resolve!: () => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  task.refresh = { promise, resolve, reject };
  void emit({ type: 'video-links-expired', taskId: task.id });
  return promise;
}

/** Fetches a stream's segments (a few at a time, written in order) into an OPFS file. */
async function downloadStream(
  kind: StreamKind,
  task: Task,
  handle: FileSystemFileHandle,
  onBytes: (n: number) => void,
): Promise<File> {
  const { signal } = task.abort;
  const spec = () => task.specs[kind]!;
  const writable = await handle.createWritable();
  try {
    await task.gate.wait(() => signal.aborted);
    if (signal.aborted) throw new Error('Cancelled.');
    const init0 = spec().init;
    const init = 'base64' in init0 ? base64ToBytes(init0.base64) : await fetchBytes(init0.url, signal);
    await writable.write(init);
    onBytes(init.byteLength);

    // Segments are fetched a few ahead and written in order. Pausing aborts
    // the fetches in flight (their partial data is dropped); resuming, or
    // getting fresh links, starts again from the first segment not yet written.
    let written = 0;
    while (written < spec().segments.length) {
      await task.gate.wait(() => signal.aborted);
      if (signal.aborted) throw new Error('Cancelled.');

      const segments = spec().segments;
      const batch = new AbortController();
      task.batches.add(batch);
      const batchSignal = AbortSignal.any([signal, batch.signal]);
      const pending: Promise<ArrayBuffer>[] = [];
      let next = written;
      const startNext = () => {
        if (next >= segments.length) return;
        const p = fetchBytes(segments[next++]!, batchSignal);
        p.catch(() => {}); // surfaced when awaited below
        pending.push(p);
      };
      let linksFailed = false;
      try {
        for (let i = 0; i < PREFETCH; i++) startNext();
        while (pending.length > 0) {
          const chunk = await pending.shift()!;
          await writable.write(chunk);
          written++;
          onBytes(chunk.byteLength);
          if (task.gate.paused) break;
          startNext();
        }
      } catch (err) {
        const pausedHere = batch.signal.aborted && !signal.aborted;
        if (!pausedHere) {
          if (signal.aborted || !isLinkFailure(err)) throw err;
          linksFailed = true;
        }
      } finally {
        batch.abort();
        task.batches.delete(batch);
      }
      // Continue from `written` with fresh links (both streams share one request).
      if (linksFailed) await requestFreshLinks(task);
    }
    await writable.close();
  } catch (err) {
    await writable.abort().catch(() => {});
    throw err;
  }
  return handle.getFile();
}

/** Registers a task right away, so pause/resume/cancel that arrive before it starts still apply. */
export function createVideoTask(
  id: string,
  title: string,
  duration: number,
  video: StreamSpec,
  audio: StreamSpec | null,
  startPaused: boolean,
): Task {
  const task: Task = {
    id,
    title,
    duration,
    specs: { video, audio },
    abort: new AbortController(),
    gate: new PauseGate(),
    batches: new Set(),
    refresh: null,
    refreshes: 0,
  };
  if (startPaused) task.gate.pause();
  tasks.set(id, task);
  return task;
}

export async function runVideoTask(task: Task): Promise<void> {
  const taskId = task.id;
  const { signal } = task.abort;
  try {
    if (signal.aborted) throw new Error('Cancelled.');
    const dir = await tmpDir();
    const { video, audio } = task.specs;
    const total = video.bytes + (audio?.bytes ?? 0);
    let received = 0;
    let lastEmit = 0;
    const onBytes = (n: number) => {
      received += n;
      const now = Date.now();
      if (now - lastEmit > 400) {
        lastEmit = now;
        void emit({ type: 'video-progress', taskId, stage: 'downloading', done: received, of: Math.max(total, received) });
      }
    };

    const [videoFile, audioFile] = await Promise.all([
      downloadStream('video', task, await dir.getFileHandle(`${taskId}.video.mp4`, { create: true }), onBytes),
      audio
        ? downloadStream('audio', task, await dir.getFileHandle(`${taskId}.audio.mp4`, { create: true }), onBytes)
        : Promise.resolve(null),
    ]);

    void emit({ type: 'video-progress', taskId, stage: 'muxing', done: 0, of: task.duration });
    const outHandle = await dir.getFileHandle(`${taskId}.mp4`, { create: true });
    const out = await outHandle.createWritable();
    let lastMuxEmit = 0;
    await muxAudioVideo(videoFile, audioFile, out, {
      title: task.title,
      signal,
      checkpoint: () => task.gate.wait(() => signal.aborted),
      onProgress: (seconds) => {
        const now = Date.now();
        if (now - lastMuxEmit > 400) {
          lastMuxEmit = now;
          void emit({ type: 'video-progress', taskId, stage: 'muxing', done: seconds, of: task.duration });
        }
      },
    });
    if (signal.aborted) throw new Error('Cancelled.');

    const file = await outHandle.getFile();
    task.blobUrl = URL.createObjectURL(file);
    void emit({ type: 'video-done', taskId, url: task.blobUrl, bytes: file.size });
  } catch (err) {
    const message = signal.aborted ? 'Cancelled.' : err instanceof Error ? err.message : String(err);
    // Stop the other stream too, so nothing keeps downloading or holds a temp file open.
    task.abort.abort();
    task.gate.release();
    await new Promise((r) => setTimeout(r, 50)); // let aborted writers close
    await cleanupVideoTask(taskId);
    void emit({ type: 'video-failed', taskId, error: message });
  }
}

export function cancelVideoTask(taskId: string): void {
  const task = tasks.get(taskId);
  if (!task) return;
  task.abort.abort();
  task.gate.release();
  task.refresh?.reject(new Error('Cancelled.'));
  task.refresh = null;
}

export function pauseVideoTask(taskId: string): void {
  const task = tasks.get(taskId);
  if (!task) return;
  task.gate.pause();
  for (const batch of task.batches) batch.abort();
}

export function resumeVideoTask(taskId: string): void {
  tasks.get(taskId)?.gate.resume();
}

export function refreshVideoTask(taskId: string, video: StreamSpec, audio: StreamSpec | null): void {
  const task = tasks.get(taskId);
  if (!task?.refresh) return;
  const sameShape = (a: StreamSpec | null, b: StreamSpec | null) =>
    (a?.segments.length ?? -1) === (b?.segments.length ?? -1);
  if (!sameShape(task.specs.video, video) || !sameShape(task.specs.audio, audio)) {
    task.refresh.reject(new Error('The video changed on Vimeo while downloading. Please export it again.'));
  } else {
    task.specs = { video, audio };
    task.refresh.resolve();
  }
  task.refresh = null;
}

export function failRefresh(taskId: string, error: string): void {
  const task = tasks.get(taskId);
  if (!task?.refresh) return;
  task.refresh.reject(new Error(error));
  task.refresh = null;
}

/** Called once chrome.downloads has finished copying the file, or after a failure. */
export async function cleanupVideoTask(taskId: string): Promise<void> {
  const task = tasks.get(taskId);
  if (task?.blobUrl) URL.revokeObjectURL(task.blobUrl);
  tasks.delete(taskId);
  const dir = await tmpDir().catch(() => null);
  if (!dir) return;
  for (const name of [`${taskId}.video.mp4`, `${taskId}.audio.mp4`, `${taskId}.mp4`]) {
    await dir.removeEntry(name).catch(() => {});
  }
}

export async function cancelAllVideoTasks(): Promise<void> {
  for (const id of [...tasks.keys()]) cancelVideoTask(id);
  // Let aborted writers close before deleting their files.
  await new Promise((r) => setTimeout(r, 200));
  for (const id of [...tasks.keys()]) await cleanupVideoTask(id);
  await clearTmp();
}
