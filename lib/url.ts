export const APP_ORIGIN = 'https://app.kodekloud.com';
export const LMS_API_ORIGIN = 'https://lms-api.kodekloud.com';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

/**
 * Extracts a course slug from any KodeKloud course URL (or a bare slug).
 *
 * Supported:
 *  - https://app.kodekloud.com/learn/course/<slug>[/overview|/syllabus|/module/<m>/lesson/<l>]
 *  - https://learn.kodekloud.com/user/courses/<slug>[/...]   (legacy, redirects to app.)
 *  - https://kodekloud.com/courses/<slug>                     (marketing page)
 *  - <slug>
 */
export function parseCourseSlug(input: string | undefined | null): string | null {
  if (!input) return null;
  const value = input.trim();
  if (!value) return null;

  if (SLUG_RE.test(value)) return value.toLowerCase();

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (!/(^|\.)kodekloud\.com$/i.test(url.hostname)) return null;

  const parts = url.pathname.split('/').filter(Boolean);
  const patterns: [string, string][] = [
    ['learn', 'course'],
    ['user', 'courses'],
    ['courses', ''],
  ];
  for (const [a, b] of patterns) {
    const i = parts.indexOf(a);
    if (i === -1) continue;
    const slug = b === '' ? parts[i + 1] : parts[i + 1] === b ? parts[i + 2] : undefined;
    if (slug && SLUG_RE.test(slug)) return slug.toLowerCase();
  }
  return null;
}

export function isAppUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

export function lessonPageUrl(slug: string, moduleId: string, lessonId: string): string {
  return `${APP_ORIGIN}/learn/course/${slug}/module/${moduleId}/lesson/${lessonId}`;
}

export function coursePageUrl(slug: string): string {
  return `${APP_ORIGIN}/learn/course/${slug}/overview`;
}
