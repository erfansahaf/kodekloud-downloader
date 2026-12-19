import type { Course, JobRequest, JobState } from './types';

export type Request =
  | { type: 'load-course'; tabId: number; slug: string }
  | { type: 'start-job'; request: JobRequest }
  | { type: 'cancel-job' }
  | { type: 'pause-job' }
  | { type: 'resume-job' }
  | { type: 'show-folder' };

export type LoadCourseResponse = { ok: true; course: Course } | { ok: false; error: string };
export type StartJobResponse = { ok: true } | { ok: false; error: string };

export const JOB_STORAGE_KEY = 'job';

export const IDLE_JOB: JobState = {
  phase: 'idle',
  total: 0,
  completed: 0,
  failed: [],
  savedFiles: 0,
};

// ---------------------------------------------------------------------------
// Service worker <-> offscreen document
// ---------------------------------------------------------------------------

/** A stream to fetch: an init segment (inline or by URL) followed by media segments. */
export interface StreamSpec {
  init: { base64: string } | { url: string };
  segments: string[];
  /** Expected size in bytes, for progress (0 if unknown). */
  bytes: number;
}

export type OffscreenRequest =
  | { target: 'offscreen'; type: 'make-blob-url'; text: string; mime: string }
  | { target: 'offscreen'; type: 'revoke-blob-url'; url: string }
  | {
      target: 'offscreen';
      type: 'video-start';
      taskId: string;
      title: string;
      duration: number;
      video: StreamSpec;
      audio: StreamSpec | null;
      /** Start held (the job was paused while this video was being prepared). */
      paused: boolean;
    }
  | { target: 'offscreen'; type: 'video-cancel'; taskId: string }
  | { target: 'offscreen'; type: 'video-pause'; taskId: string }
  | { target: 'offscreen'; type: 'video-resume'; taskId: string }
  /** Fresh signed links for a task that reported `video-links-expired`; it continues where it stopped. */
  | { target: 'offscreen'; type: 'video-refresh'; taskId: string; video: StreamSpec; audio: StreamSpec | null }
  | { target: 'offscreen'; type: 'video-refresh-failed'; taskId: string; error: string }
  | { target: 'offscreen'; type: 'video-cleanup'; taskId: string }
  /** Stop and delete every task (after the service worker restarted mid-export). */
  | { target: 'offscreen'; type: 'video-cancel-all' };

export type OffscreenResponse = { url: string };

/** Sent by the offscreen document while a video task runs, and when it ends. */
export type VideoTaskEvent =
  | { type: 'video-progress'; taskId: string; stage: 'downloading' | 'muxing'; done: number; of: number }
  | { type: 'video-done'; taskId: string; url: string; bytes: number }
  /** Segment downloads were refused (signed links expire about an hour after they're issued). */
  | { type: 'video-links-expired'; taskId: string }
  | { type: 'video-failed'; taskId: string; error: string };
