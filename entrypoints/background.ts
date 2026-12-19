import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { cancelJob, pauseJob, recoverInterruptedJob, resumeJob, showLastDownload, startJob } from '@/lib/job';
import { fetchCourse } from '@/lib/kodekloud-api';
import type { LoadCourseResponse, Request, StartJobResponse, VideoTaskEvent } from '@/lib/messages';
import { handleVideoTaskEvent } from '@/lib/video-download';

const VIDEO_EVENTS = new Set(['video-progress', 'video-links-expired', 'video-done', 'video-failed']);

async function handle(message: Request): Promise<unknown> {
  switch (message.type) {
    case 'load-course': {
      try {
        const course = await fetchCourse(message.tabId, message.slug);
        return { ok: true, course } satisfies LoadCourseResponse;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) } satisfies LoadCourseResponse;
      }
    }
    case 'start-job': {
      try {
        startJob(message.request);
        return { ok: true } satisfies StartJobResponse;
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) } satisfies StartJobResponse;
      }
    }
    case 'cancel-job':
      cancelJob();
      return { ok: true };
    case 'pause-job':
      await pauseJob();
      return { ok: true };
    case 'resume-job':
      await resumeJob();
      return { ok: true };
    case 'show-folder':
      await showLastDownload();
      return { ok: true };
  }
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Only accept messages from this extension's own pages.
    if (sender.id !== browser.runtime.id) return false;
    const msg = message as { target?: string; type?: string };
    // Traffic for the offscreen document is handled there.
    if (msg?.target === 'offscreen') return false;
    // Progress and results from the offscreen document's video tasks.
    if (msg?.type && VIDEO_EVENTS.has(msg.type)) {
      handleVideoTaskEvent(message as VideoTaskEvent);
      return false;
    }

    handle(message as Request).then(sendResponse, (err) =>
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
    );
    return true; // keep the channel open for the async response
  });

  void recoverInterruptedJob();
});
