import { browser } from 'wxt/browser';
import { type SavedFile, saveTextFile, saveUrl } from './downloads';
import type { OffscreenRequest, StreamSpec, VideoTaskEvent } from './messages';
import { ensureOffscreenDocument } from './offscreen';
import { ensureRefererRule } from './referer-rule';
import type { QualityPreference } from './types';
import {
  type DashPlaylist,
  type DashRepresentation,
  type PlayerConfig,
  type StreamPlan,
  type VimeoRef,
  dashPlaylistUrl,
  embedUrl,
  extractPlayerConfig,
  parseVimeoUrl,
  pickAudio,
  pickTextTrack,
  pickVideo,
  streamPlan,
} from './vimeo';

export interface VideoDownloadOptions {
  videoUrl: string;
  title: string;
  quality: QualityPreference;
  /** Target path for the .mp4, inside the Downloads folder. */
  mp4Path: string;
  /** Only fetch subtitles, not the video itself. */
  skipVideo?: boolean;
  /** Target path for subtitles, or undefined to skip them. */
  subtitlePath?: string;
  subtitleLang?: string;
  onProgress: (stage: 'preparing' | 'downloading' | 'muxing' | 'saving', done: number, of: number) => void;
  isCancelled: () => boolean;
  isPaused: () => boolean;
}

export interface VideoDownloadResult {
  video?: SavedFile;
  subtitles?: SavedFile;
  /** Why subtitles weren't saved, when they were asked for (the video is still fine). */
  subtitleError?: string;
  width?: number;
  height?: number;
  bytes: number;
}

/** No word from the offscreen document for this long (while not paused) means it's stuck. */
const STALL_TIMEOUT_MS = 3 * 60_000;
const RETRIES = 3;

interface PendingTask {
  resolve: (r: { url: string; bytes: number }) => void;
  reject: (e: Error) => void;
  onProgress: VideoDownloadOptions['onProgress'];
  refreshLinks: () => Promise<void>;
  lastActivity: number;
}
const pending = new Map<string, PendingTask>();
let activeTaskId: string | null = null;

const send = (message: OffscreenRequest) => browser.runtime.sendMessage(message).catch(() => {});

/** Routes progress/result messages coming back from the offscreen document. */
export function handleVideoTaskEvent(event: VideoTaskEvent): void {
  const task = pending.get(event.taskId);
  if (!task) return;
  task.lastActivity = Date.now();
  switch (event.type) {
    case 'video-progress':
      task.onProgress(event.stage, event.done, event.of);
      break;
    case 'video-links-expired':
      void task.refreshLinks();
      break;
    case 'video-done':
      pending.delete(event.taskId);
      task.resolve({ url: event.url, bytes: event.bytes });
      break;
    case 'video-failed':
      pending.delete(event.taskId);
      task.reject(new Error(event.error));
      break;
  }
}

/** Cancels the running video and releases the export right away, even if the offscreen document is stuck. */
export function cancelActiveVideo(): void {
  if (!activeTaskId) return;
  void send({ target: 'offscreen', type: 'video-cancel', taskId: activeTaskId });
  const task = pending.get(activeTaskId);
  pending.delete(activeTaskId);
  task?.reject(new Error('Cancelled.'));
}

export function pauseActiveVideo(): void {
  if (activeTaskId) void send({ target: 'offscreen', type: 'video-pause', taskId: activeTaskId });
}

export function resumeActiveVideo(): void {
  if (!activeTaskId) return;
  const task = pending.get(activeTaskId);
  if (task) task.lastActivity = Date.now();
  void send({ target: 'offscreen', type: 'video-resume', taskId: activeTaskId });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch with the same retry policy as lesson details: network errors, 429 and 5xx. */
async function fetchWithRetry(url: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { credentials: 'omit', cache: 'no-store', ...init });
      if (res.ok || (res.status < 500 && res.status !== 429) || attempt >= RETRIES) return res;
    } catch (err) {
      if (attempt >= RETRIES) throw err;
    }
    await sleep(1000 * 2 ** (attempt - 1));
  }
}

async function loadPlayerConfig(ref: VimeoRef): Promise<PlayerConfig> {
  const res = await fetchWithRetry(embedUrl(ref));
  const body = await res.text();
  if (!res.ok && !body.includes('playerConfig')) {
    throw new Error(
      res.status === 403
        ? 'Vimeo refused the video (403). It may be restricted, or KodeKloud changed how videos are embedded.'
        : `Vimeo request failed (${res.status}).`,
    );
  }
  return extractPlayerConfig(body);
}

async function loadPlaylist(config: PlayerConfig): Promise<{ url: string; playlist: DashPlaylist }> {
  const url = dashPlaylistUrl(config);
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`Could not read the video playlist (${res.status}).`);
  return { url, playlist: (await res.json()) as DashPlaylist };
}

function toSpec(plan: StreamPlan): StreamSpec {
  let init: StreamSpec['init'];
  if (typeof plan.init === 'string') init = { url: plan.init };
  else {
    let bin = '';
    for (const b of plan.init) bin += String.fromCharCode(b);
    init = { base64: btoa(bin) };
  }
  return { init, segments: plan.segments, bytes: plan.bytes };
}

/** The same stream in a re-fetched playlist: by id, else the same size and codec. */
function sameRep(reps: DashRepresentation[], wanted: DashRepresentation): DashRepresentation | undefined {
  return (
    reps.find((r) => r.id === wanted.id) ??
    reps.find((r) => r.height === wanted.height && r.codecs === wanted.codecs)
  );
}

async function saveSubtitles(
  config: PlayerConfig,
  opts: VideoDownloadOptions,
): Promise<Pick<VideoDownloadResult, 'subtitles' | 'subtitleError'>> {
  if (!opts.subtitlePath) return {};
  try {
    const track = pickTextTrack(config, opts.subtitleLang ?? 'en');
    if (!track) return { subtitleError: 'No English subtitles for this lesson.' };
    const res = await fetchWithRetry(track.url);
    if (!res.ok) return { subtitleError: `Subtitles request failed (${res.status}).` };
    return { subtitles: await saveTextFile(opts.subtitlePath, await res.text(), 'text/vtt') };
  } catch (err) {
    return { subtitleError: `Subtitles: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function downloadVimeoLesson(opts: VideoDownloadOptions): Promise<VideoDownloadResult> {
  const ref = parseVimeoUrl(opts.videoUrl);
  if (!ref) throw new Error(`Unrecognized video URL: ${opts.videoUrl}`);

  opts.onProgress('preparing', 0, 0);
  await ensureRefererRule();
  const config = await loadPlayerConfig(ref);

  if (opts.skipVideo) return { bytes: 0, ...(await saveSubtitles(config, opts)) };

  const { url: playlistUrl, playlist } = await loadPlaylist(config);
  const videoRep = pickVideo(playlist.video, opts.quality);
  const audioRep = pickAudio(playlist.audio);

  // Download + mux in the offscreen document.
  await ensureOffscreenDocument();
  const taskId = crypto.randomUUID();
  activeTaskId = taskId;
  let watchdog: ReturnType<typeof setInterval> | undefined;
  try {
    if (opts.isCancelled()) throw new Error('Cancelled.');

    const result = new Promise<{ url: string; bytes: number }>((resolve, reject) => {
      const task: PendingTask = {
        resolve,
        reject,
        onProgress: opts.onProgress,
        lastActivity: Date.now(),
        refreshLinks: async () => {
          try {
            const fresh = await loadPlaylist(await loadPlayerConfig(ref));
            const v = sameRep(fresh.playlist.video, videoRep);
            const a = audioRep ? sameRep(fresh.playlist.audio, audioRep) : undefined;
            if (!v || (audioRep && !a)) throw new Error('The video changed on Vimeo while downloading.');
            task.lastActivity = Date.now();
            await send({
              target: 'offscreen',
              type: 'video-refresh',
              taskId,
              video: toSpec(streamPlan(fresh.url, fresh.playlist, v)),
              audio: a ? toSpec(streamPlan(fresh.url, fresh.playlist, a)) : null,
            });
          } catch (err) {
            await send({
              target: 'offscreen',
              type: 'video-refresh-failed',
              taskId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
      };
      pending.set(taskId, task);
      watchdog = setInterval(() => {
        if (opts.isPaused()) task.lastActivity = Date.now();
        else if (Date.now() - task.lastActivity > STALL_TIMEOUT_MS) {
          void send({ target: 'offscreen', type: 'video-cancel', taskId });
          pending.delete(taskId);
          reject(new Error('The video download stopped responding.'));
        }
      }, 15_000);
    });

    await send({
      target: 'offscreen',
      type: 'video-start',
      taskId,
      title: opts.title,
      duration: config.video?.duration ?? 0,
      video: toSpec(streamPlan(playlistUrl, playlist, videoRep)),
      audio: audioRep ? toSpec(streamPlan(playlistUrl, playlist, audioRep)) : null,
      paused: opts.isPaused(),
    });

    const { url, bytes } = await result;
    clearInterval(watchdog);

    opts.onProgress('saving', 0, bytes);
    const video = await saveUrl(url, opts.mp4Path);
    return {
      video,
      width: videoRep.width,
      height: videoRep.height,
      bytes,
      ...(await saveSubtitles(config, opts)),
    };
  } finally {
    clearInterval(watchdog);
    pending.delete(taskId);
    activeTaskId = null;
    await send({ target: 'offscreen', type: 'video-cleanup', taskId });
  }
}
