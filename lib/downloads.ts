import { type Browser, browser } from 'wxt/browser';
import { baseName } from './filenames';
import type { OffscreenRequest, OffscreenResponse } from './messages';
import { ensureOffscreenDocument } from './offscreen';

/**
 * Service workers can't create blob: URLs, so small files go out as data: URLs.
 * Chrome caps URL length (~2 MB), so larger files are turned into blob: URLs by
 * the offscreen document.
 */
const DATA_URL_LIMIT = 1_500_000;

export interface SavedFile {
  downloadId: number;
  /** The path Chrome actually wrote, relative like the requested one (it may shorten the name). */
  path: string;
}

/** Resolves once a download has finished writing to disk; rejects if it was interrupted. */
export function waitForDownload(id: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: string) => {
      browser.downloads.onChanged.removeListener(listener);
      if (error) reject(new Error(`Saving failed: ${error}`));
      else resolve();
    };
    const listener = (delta: Browser.downloads.DownloadDelta) => {
      if (delta.id !== id) return;
      if (delta.state?.current === 'complete') done();
      else if (delta.state?.current === 'interrupted') done(delta.error?.current ?? 'interrupted');
    };
    browser.downloads.onChanged.addListener(listener);
    // It may already be finished.
    void browser.downloads.search({ id }).then(([item]) => {
      if (item?.state === 'complete') done();
      else if (item?.state === 'interrupted') done(item.error ?? 'interrupted');
    });
  });
}

/**
 * Downloads `url` to `<Downloads>/<path>`, replacing a file of the same name
 * (so exporting a course again doesn't leave "(1)" copies), waits until it's
 * written, and reports the name Chrome actually used.
 */
export async function saveUrl(url: string, path: string): Promise<SavedFile> {
  const downloadId = await browser.downloads.download({
    url,
    filename: path,
    conflictAction: 'overwrite',
    saveAs: false,
  });
  await waitForDownload(downloadId);
  const [item] = await browser.downloads.search({ id: downloadId });
  const finalName = item?.filename ? baseName(item.filename) : baseName(path);
  return { downloadId, path: path.replace(/[^/]*$/, finalName) };
}

/** Saves `text` to `<Downloads>/<path>`; see {@link saveUrl}. */
export async function saveTextFile(path: string, text: string, mime: string): Promise<SavedFile> {
  const dataUrl = `data:${mime};charset=utf-8,${encodeURIComponent(text)}`;
  if (dataUrl.length <= DATA_URL_LIMIT) return saveUrl(dataUrl, path);

  await ensureOffscreenDocument();
  const make: OffscreenRequest = { target: 'offscreen', type: 'make-blob-url', text, mime };
  const response = (await browser.runtime.sendMessage(make)) as OffscreenResponse | undefined;
  if (!response?.url) throw new Error('Could not prepare a large file for download.');
  try {
    return await saveUrl(response.url, path);
  } finally {
    const revoke: OffscreenRequest = { target: 'offscreen', type: 'revoke-blob-url', url: response.url };
    void browser.runtime.sendMessage(revoke).catch(() => {});
  }
}
