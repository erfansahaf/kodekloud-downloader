import { browser } from 'wxt/browser';
import type { OffscreenRequest, OffscreenResponse } from '@/lib/messages';
import {
  cancelAllVideoTasks,
  cancelVideoTask,
  cleanupVideoTask,
  clearTmp,
  createVideoTask,
  failRefresh,
  pauseVideoTask,
  refreshVideoTask,
  resumeVideoTask,
  runVideoTask,
} from './video-task';

// The offscreen document does the work a service worker can't: blob: URLs,
// file-system-backed temp files, and muxing large videos.

const ready = clearTmp(); // never rejects

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const msg = message as OffscreenRequest;
  if (sender.id !== browser.runtime.id || msg?.target !== 'offscreen') return false;

  switch (msg.type) {
    case 'make-blob-url': {
      const blob = new Blob([msg.text], { type: `${msg.mime};charset=utf-8` });
      sendResponse({ url: URL.createObjectURL(blob) } satisfies OffscreenResponse);
      return false;
    }
    case 'revoke-blob-url':
      URL.revokeObjectURL(msg.url);
      sendResponse({ ok: true });
      return false;
    case 'video-start': {
      // Registered now; runs once leftovers are cleared. Progress and the result
      // are reported with separate messages.
      const task = createVideoTask(msg.taskId, msg.title, msg.duration, msg.video, msg.audio, msg.paused);
      void ready.then(() => runVideoTask(task));
      sendResponse({ ok: true });
      return false;
    }
    case 'video-cancel':
      cancelVideoTask(msg.taskId);
      sendResponse({ ok: true });
      return false;
    case 'video-pause':
      pauseVideoTask(msg.taskId);
      sendResponse({ ok: true });
      return false;
    case 'video-resume':
      resumeVideoTask(msg.taskId);
      sendResponse({ ok: true });
      return false;
    case 'video-refresh':
      refreshVideoTask(msg.taskId, msg.video, msg.audio);
      sendResponse({ ok: true });
      return false;
    case 'video-refresh-failed':
      failRefresh(msg.taskId, msg.error);
      sendResponse({ ok: true });
      return false;
    case 'video-cleanup':
      void cleanupVideoTask(msg.taskId).then(() => sendResponse({ ok: true }));
      return true;
    case 'video-cancel-all':
      void cancelAllVideoTasks().then(() => sendResponse({ ok: true }));
      return true;
  }
  return false;
});
