import { browser } from 'wxt/browser';
import {
  courseFolder,
  flattenLessons,
  lessonBaseName,
  lessonRelativePath,
  moduleDirName,
  pathContext,
} from './course';
import { saveTextFile } from './downloads';
import { type ExportInput, buildArticle, buildHtml, buildJson, buildLinksText, buildMarkdown } from './exporters';
import { joinPath } from './filenames';
import { KodeKloudError, fetchCourse, fetchLesson } from './kodekloud-api';
import { IDLE_JOB, JOB_STORAGE_KEY } from './messages';
import { PauseGate } from './pause-gate';
import { runPool } from './pool';
import type { JobRequest, JobState, LessonDetail, OutputKind, ResolvedLesson, VideoProgress } from './types';
import { ensureOffscreenDocument } from './offscreen';
import {
  cancelActiveVideo,
  downloadVimeoLesson,
  pauseActiveVideo,
  resumeActiveVideo,
} from './video-download';

const CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;
const SUBTITLE_LANG = 'en';

let state: JobState = IDLE_JOB;
let running = false;
let cancelRequested = false;
const gate = new PauseGate();
/** Waits here while paused; returns early on cancel. */
const checkpoint = () => gate.wait(() => cancelRequested);

async function setState(patch: Partial<JobState>): Promise<void> {
  state = { ...state, ...patch };
  await browser.storage.session.set({ [JOB_STORAGE_KEY]: state });
}

export function isJobRunning(): boolean {
  return running;
}

export function cancelJob(): void {
  if (!running) return;
  cancelRequested = true;
  cancelActiveVideo();
  gate.release();
}

export async function pauseJob(): Promise<void> {
  if (!running || gate.paused) return;
  gate.pause();
  pauseActiveVideo();
  await setState({ paused: true });
}

export async function resumeJob(): Promise<void> {
  if (!running || !gate.paused) return;
  gate.resume();
  resumeActiveVideo();
  await setState({ paused: false });
}

/**
 * Chrome stops an idle extension service worker after ~30 s, which would end
 * a paused (or slow) export. Calling an extension API resets that timer.
 */
function keepAlive(): () => void {
  const timer = setInterval(() => void browser.runtime.getPlatformInfo(), 20_000);
  return () => clearInterval(timer);
}

export async function showLastDownload(): Promise<void> {
  // Read from storage: this service worker may have restarted since the export ended.
  const stored = (await browser.storage.session.get(JOB_STORAGE_KEY))[JOB_STORAGE_KEY] as JobState | undefined;
  const id = stored?.lastDownloadId;
  if (id !== undefined) browser.downloads.show(id);
  else browser.downloads.showDefaultFolder();
}

/** A job left "in progress" by a service worker that was shut down can't resume. */
export async function recoverInterruptedJob(): Promise<void> {
  const stored = (await browser.storage.session.get(JOB_STORAGE_KEY))[JOB_STORAGE_KEY] as JobState | undefined;
  if (!running && stored && ['resolving', 'videos', 'saving'].includes(stored.phase)) {
    state = stored;
    // Stop whatever the offscreen document was still doing for it, and delete its temp files.
    const offscreen = await browser.runtime.getContexts({
      contextTypes: [browser.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    if (offscreen.length > 0) {
      await ensureOffscreenDocument();
      await browser.runtime.sendMessage({ target: 'offscreen', type: 'video-cancel-all' }).catch(() => {});
    }
    await setState({
      phase: 'error',
      video: undefined,
      message: 'The export was interrupted. Please start it again.',
      finishedAt: Date.now(),
    });
  }
}

export function startJob(request: JobRequest): void {
  if (running) throw new Error('An export is already running.');
  running = true;
  cancelRequested = false;
  gate.resume();
  const stopKeepAlive = keepAlive();
  void run(request).finally(() => {
    running = false;
    gate.resume();
    stopKeepAlive();
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function fetchLessonWithRetry(tabId: number, courseId: string, lessonId: string): Promise<LessonDetail> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchLesson(tabId, courseId, lessonId);
    } catch (err) {
      const retryable =
        err instanceof KodeKloudError && !err.fatal && (err.status === 0 || err.status === 429 || err.status >= 500);
      if (!retryable || attempt >= MAX_ATTEMPTS) throw err;
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
}

interface OutputFile {
  path: string;
  text: string;
  mime: string;
}

async function run(request: JobRequest): Promise<void> {
  state = { ...IDLE_JOB, phase: 'resolving', startedAt: Date.now(), message: 'Loading course…' };
  await setState({});

  try {
    const course = await fetchCourse(request.tabId, request.slug);
    const ctx = pathContext(course);
    const wanted = new Set(request.lessonIds);
    const lessons = flattenLessons(course).filter((r) => wanted.has(r.lesson.id));
    if (lessons.length === 0) throw new Error('No lessons selected.');

    const outputs = new Set(request.outputs);
    const wantVideos = outputs.has('videos');
    const wantSubtitles = outputs.has('subtitles');
    const needVideoUrls =
      wantVideos || wantSubtitles || ['html', 'markdown', 'links', 'json'].some((o) => outputs.has(o as never));
    const needArticles = outputs.has('articles') || outputs.has('json');
    const toFetch = lessons.filter(
      (r) => (r.lesson.type === 'video' && needVideoUrls) || (r.lesson.type === 'article' && needArticles),
    );

    const folder = courseFolder(course);
    const failed: JobState['failed'] = [];
    const fail = async (r: ResolvedLesson, reason: string) => {
      r.error = reason;
      failed.push({ title: r.lesson.title, reason });
      await setState({ failed: [...failed] });
    };
    let completed = 0;
    let fatal: Error | undefined;

    await setState({ courseTitle: course.title, folder, total: toFetch.length, message: 'Reading lessons…' });

    // 1. Lesson details (video URLs, article bodies), a few at a time.
    await runPool(
      toFetch,
      CONCURRENCY,
      async (r: ResolvedLesson) => {
        await checkpoint();
        if (cancelRequested) return;
        try {
          r.detail = await fetchLessonWithRetry(request.tabId, course.id, r.lesson.id);
        } catch (err) {
          if (err instanceof KodeKloudError && err.fatal) fatal ??= err;
          await fail(r, errorMessage(err));
        }
        completed++;
        await setState({ completed });
      },
      () => cancelRequested || fatal !== undefined,
    );
    if (fatal) throw fatal;
    if (cancelRequested) return await cancelled();

    let savedFiles = 0;
    /** Path inside the course folder (Chrome may have shortened the file name). */
    const relative = (savedPath: string) => savedPath.slice(folder.length + 1);
    const recordSaved = async (downloadId: number) => {
      savedFiles++;
      await setState({ savedFiles, lastDownloadId: downloadId });
    };
    /** Saves one file; a failure is recorded against `title` instead of ending the export. */
    const save = async (file: OutputFile, title: string): Promise<string | null> => {
      try {
        const saved = await saveTextFile(joinPath(folder, file.path), file.text, file.mime);
        await recordSaved(saved.downloadId);
        return relative(saved.path);
      } catch (err) {
        failed.push({ title, reason: errorMessage(err) });
        await setState({ failed: [...failed] });
        return null;
      }
    };

    // 2. Articles (quick, so they land first).
    if (outputs.has('articles')) {
      await setState({ phase: 'saving', message: 'Saving articles…' });
      for (const r of lessons) {
        if (r.lesson.type !== 'article' || !r.detail?.content) continue;
        await checkpoint();
        if (cancelRequested) return await cancelled();
        const path = await save(
          { path: lessonRelativePath(r, ctx, 'md'), text: buildArticle(r, course), mime: 'text/markdown' },
          r.lesson.title,
        );
        if (path) r.articleFile = path;
      }
    }

    // 3. Videos (and subtitles), one at a time.
    const videoLessons = lessons.filter((r) => r.lesson.type === 'video' && r.detail?.video_url);
    if (wantVideos || wantSubtitles) {
      for (const r of lessons) {
        if (r.lesson.type === 'video' && r.detail && !r.detail.video_url) await fail(r, 'This lesson has no video.');
      }
    }
    if ((wantVideos || wantSubtitles) && videoLessons.length > 0) {
      let videosSaved = 0;
      await setState({ phase: 'videos', message: 'Downloading videos…', videosSaved });
      for (const [i, r] of videoLessons.entries()) {
        await checkpoint();
        if (cancelRequested) return await cancelled();
        const base = joinPath(moduleDirName(r, ctx), lessonBaseName(r, ctx));
        const progress: VideoProgress = {
          index: i + 1,
          total: videoLessons.length,
          title: r.lesson.title,
          stage: 'preparing',
          done: 0,
          of: 0,
        };
        let lastWrite = 0;
        let lastStage = progress.stage;
        try {
          const result = await downloadVimeoLesson({
            videoUrl: r.detail!.video_url!,
            title: r.lesson.title,
            quality: request.quality,
            mp4Path: wantVideos ? joinPath(folder, `${base}.mp4`) : '',
            subtitlePath: wantSubtitles ? joinPath(folder, `${base}.${SUBTITLE_LANG}.vtt`) : undefined,
            subtitleLang: SUBTITLE_LANG,
            skipVideo: !wantVideos,
            isCancelled: () => cancelRequested,
            isPaused: () => gate.paused,
            onProgress: (stage, done, of) => {
              const now = Date.now();
              if (stage === lastStage && now - lastWrite < 500) return;
              lastStage = stage;
              lastWrite = now;
              void setState({ video: { ...progress, stage, done, of } });
            },
          });
          if (result.video) {
            r.videoFile = relative(result.video.path);
            videosSaved++;
            await recordSaved(result.video.downloadId);
          }
          if (result.subtitles) {
            r.subtitleFile = relative(result.subtitles.path);
            await recordSaved(result.subtitles.downloadId);
          }
          if (result.subtitleError) {
            // The video (if any) is fine; note the subtitle problem on its own.
            failed.push({ title: `${r.lesson.title} (subtitles)`, reason: result.subtitleError });
            await setState({ failed: [...failed] });
          }
          await setState({ videosSaved });
        } catch (err) {
          if (cancelRequested) return await cancelled();
          await fail(r, errorMessage(err));
        }
      }
      await setState({ video: undefined });
    }

    // 4. Index files last, so they can link the local videos and notes.
    await setState({ phase: 'saving', message: 'Saving index files…' });
    const input: ExportInput = { course, lessons, ctx, exportedAt: new Date() };
    const builders: [OutputKind, string, string, (i: ExportInput) => string][] = [
      ['html', 'index.html', 'text/html', buildHtml],
      ['markdown', 'outline.md', 'text/markdown', buildMarkdown],
      ['links', 'video-links.txt', 'text/plain', buildLinksText],
      ['json', 'course.json', 'application/json', buildJson],
    ];
    for (const [kind, path, mime, build] of builders) {
      if (!outputs.has(kind)) continue;
      await checkpoint();
      if (cancelRequested) return await cancelled();
      let text: string;
      try {
        text = build(input); // built one at a time, so a problem in one doesn't stop the others
      } catch (err) {
        failed.push({ title: path, reason: errorMessage(err) });
        await setState({ failed: [...failed] });
        continue;
      }
      await save({ path, text, mime }, path);
    }

    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (savedFiles === 0 && failed.length > 0) {
      await setState({
        phase: 'error',
        paused: false,
        finishedAt: Date.now(),
        message: `Nothing was saved: ${plural(failed.length, 'problem')}, listed below.`,
      });
      return;
    }
    await setState({
      phase: 'done',
      paused: false,
      finishedAt: Date.now(),
      message:
        savedFiles === 0
          ? 'Nothing to save for this selection.'
          : `Saved ${plural(savedFiles, 'file')} to Downloads/${folder}` +
            (failed.length > 0 ? ` (${plural(failed.length, 'problem')}, listed below)` : ''),
    });
  } catch (err) {
    await setState({ phase: 'error', video: undefined, paused: false, finishedAt: Date.now(), message: errorMessage(err) });
  }
}

async function cancelled(): Promise<void> {
  await setState({ phase: 'error', video: undefined, paused: false, message: 'Export cancelled.', finishedAt: Date.now() });
}
