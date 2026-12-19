import { browser } from 'wxt/browser';
import { type PageFetchResult, pageApiGet } from './page-bridge';
import type { Course, LessonDetail } from './types';
import { LMS_API_ORIGIN } from './url';

export class KodeKloudError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** True when retrying with the same tab cannot help (signed out, tab gone, not the app). */
    readonly fatal: boolean,
  ) {
    super(message);
  }
}

async function getJson<T>(tabId: number, path: string): Promise<T> {
  let result: PageFetchResult | undefined;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: pageApiGet,
      args: [LMS_API_ORIGIN, path],
    });
    result = injection?.result as PageFetchResult | undefined;
  } catch (err) {
    throw new KodeKloudError(
      `Can't reach the KodeKloud tab. Keep the course tab open and try again. (${String(err)})`,
      0,
      true,
    );
  }

  if (!result) throw new KodeKloudError('The KodeKloud tab returned nothing. Reload it and try again.', 0, true);
  if (result.ok && result.body !== undefined) {
    try {
      return JSON.parse(result.body) as T;
    } catch {
      throw new KodeKloudError('KodeKloud returned an unexpected response.', result.status, false);
    }
  }

  switch (result.reason) {
    case 'no-app':
      throw new KodeKloudError(
        "This tab isn't running the KodeKloud app yet. Wait for it to finish loading (or reload it) and try again.",
        0,
        true,
      );
    case 'signed-out':
      throw new KodeKloudError('You are signed out. Sign in to KodeKloud in this tab and try again.', 401, true);
    case 'network':
      throw new KodeKloudError(`Network error talking to KodeKloud: ${result.message ?? 'unknown'}`, 0, false);
    default:
      throw new KodeKloudError(describeStatus(result.status), result.status, result.status === 401);
  }
}

export function describeStatus(status: number): string {
  switch (status) {
    case 401:
      return 'Not signed in (401).';
    case 402:
    case 403:
      return 'No access: this lesson needs a plan or enrollment you do not have.';
    case 404:
      return 'Not found (404).';
    case 429:
      return 'Rate limited by KodeKloud (429).';
    default:
      return status >= 500 ? `KodeKloud server error (${status}).` : `Request failed (${status}).`;
  }
}

export function fetchCourse(tabId: number, slug: string): Promise<Course> {
  return getJson<Course>(tabId, `/api/v1/courses/${encodeURIComponent(slug)}`);
}

export function fetchLesson(tabId: number, courseId: string, lessonId: string): Promise<LessonDetail> {
  return getJson<LessonDetail>(
    tabId,
    `/api/v1/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}`,
  );
}
