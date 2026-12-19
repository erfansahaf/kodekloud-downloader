import { type PathContext, courseStats, lessonNumber } from './course';
import { formatDuration, formatTotalDuration } from './filenames';
import type { Course, ResolvedLesson } from './types';
import { coursePageUrl, lessonPageUrl } from './url';

export interface ExportInput {
  course: Course;
  lessons: ResolvedLesson[];
  ctx: PathContext;
  exportedAt: Date;
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const escapeMdText = (s: string) => s.replace(/([\\`*_[\]|<>])/g, '\\$1');

/** URL-encodes each path segment, including parentheses (which would end a Markdown link). */
const encodeRelativePath = (p: string) =>
  p
    .split('/')
    .map((seg) => encodeURIComponent(seg.toWellFormed()).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')))
    .join('/');

const isHttpUrl = (u: string | null | undefined): u is string =>
  !!u && /^https?:\/\//i.test(u);

function groupByModule(lessons: ResolvedLesson[]) {
  const groups = new Map<number, { title: string; id: string; lessons: ResolvedLesson[] }>();
  for (const r of lessons) {
    let g = groups.get(r.moduleIndex);
    if (!g) {
      g = { title: r.moduleTitle, id: r.moduleId, lessons: [] };
      groups.set(r.moduleIndex, g);
    }
    g.lessons.push(r);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b);
}

function articlePath(r: ResolvedLesson): string | null {
  return r.articleFile ?? null;
}

function summaryLine(input: ExportInput): string {
  const ids = new Set(input.lessons.map((l) => l.lesson.id));
  const s = courseStats(input.course, ids);
  const parts = [`${s.lessons} lessons`, `${s.videos} videos`];
  if (s.articles) parts.push(`${s.articles} articles`);
  if (s.labs) parts.push(`${s.labs} labs`);
  if (s.videoSeconds) parts.push(`${formatTotalDuration(s.videoSeconds)} of video`);
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// video-links.txt: one Vimeo URL per line, "#" comments naming each lesson.
// (The URLs only play on KodeKloud's site; they're a reference, not direct downloads.)
// ---------------------------------------------------------------------------

export function buildLinksText(input: ExportInput): string {
  const { course } = input;
  const lines = [`# ${course.title}`, `# ${coursePageUrl(course.slug)}`, ''];
  for (const r of input.lessons) {
    const url = r.detail?.video_url;
    if (r.lesson.type !== 'video' || !isHttpUrl(url)) continue;
    lines.push(`# ${lessonNumber(r, input.ctx)} ${r.moduleTitle} / ${r.lesson.title}`);
    lines.push(url);
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Markdown outline
// ---------------------------------------------------------------------------

export function buildMarkdown(input: ExportInput): string {
  const { course, ctx } = input;
  const out: string[] = [
    `# ${escapeMdText(course.title)}`,
    '',
  ];
  if (course.excerpt) out.push(`> ${escapeMdText(course.excerpt)}`, '');
  out.push(
    `Source: <${coursePageUrl(course.slug)}>  `,
    `Exported: ${input.exportedAt.toISOString().slice(0, 10)} · ${summaryLine(input)}`,
    '',
  );

  for (const [mi, group] of groupByModule(input.lessons)) {
    out.push(`## ${String(mi).padStart(2, '0')}. ${escapeMdText(group.title)}`, '');
    for (const r of group.lessons) {
      const page = lessonPageUrl(course.slug, r.moduleId, r.lesson.id);
      const bits = [r.lesson.type];
      const d = formatDuration(r.lesson.duration);
      if (d) bits.push(d);
      let line = `- ${lessonNumber(r, ctx)} [${escapeMdText(r.lesson.title)}](${page}) · ${bits.join(', ')}`;
      if (r.videoFile) line += ` · [play](${encodeRelativePath(r.videoFile)})`;
      if (r.subtitleFile) line += ` · [subtitles](${encodeRelativePath(r.subtitleFile)})`;
      if (r.lesson.type === 'video' && isHttpUrl(r.detail?.video_url)) {
        line += ` · [vimeo](${r.detail.video_url})`;
      }
      const ap = articlePath(r);
      if (ap) line += ` · [notes](${encodeRelativePath(ap)})`;
      if (r.error) line += ` · ⚠️ ${escapeMdText(r.error)}`;
      out.push(line);
    }
    out.push('');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Self-contained HTML index (no external CSS/JS)
// ---------------------------------------------------------------------------

export function buildHtml(input: ExportInput): string {
  const { course, ctx } = input;
  const sections = groupByModule(input.lessons)
    .map(([mi, group]) => {
      const rows = group.lessons
        .map((r) => {
          const page = lessonPageUrl(course.slug, r.moduleId, r.lesson.id);
          const links: string[] = [];
          if (r.videoFile) links.push(`<a href="${escapeHtml(encodeRelativePath(r.videoFile))}"><b>Play</b></a>`);
          if (r.subtitleFile) links.push(`<a href="${escapeHtml(encodeRelativePath(r.subtitleFile))}">Subtitles</a>`);
          links.push(`<a href="${escapeHtml(page)}">KodeKloud</a>`);
          const video = r.detail?.video_url;
          if (r.lesson.type === 'video' && isHttpUrl(video)) {
            links.push(`<a href="${escapeHtml(video)}">Vimeo</a>`);
          }
          const ap = articlePath(r);
          if (ap) links.push(`<a href="${escapeHtml(encodeRelativePath(ap))}">Notes (.md)</a>`);
          const err = r.error ? `<span class="err">${escapeHtml(r.error)}</span>` : '';
          return `<tr>
  <td class="num">${escapeHtml(lessonNumber(r, ctx))}</td>
  <td>${escapeHtml(r.lesson.title)}${err}</td>
  <td><span class="tag tag-${escapeHtml(r.lesson.type)}">${escapeHtml(r.lesson.type)}</span></td>
  <td class="num">${escapeHtml(formatDuration(r.lesson.duration))}</td>
  <td class="links">${links.join(' ')}</td>
</tr>`;
        })
        .join('\n');
      return `<section>
<h2><span class="num">${String(mi).padStart(2, '0')}</span> ${escapeHtml(group.title)}</h2>
<table>
<thead><tr><th>#</th><th>Lesson</th><th>Type</th><th>Length</th><th>Links</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(course.title)} · KodeKloud</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1f24; --muted:#5d6670; --line:#e3e7ec; --bg:#fff; --accent:#3d6df2; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e6e9ee; --muted:#98a2ad; --line:#2a3038; --bg:#14171c; --accent:#7ea2ff; } }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); background: var(--bg); }
  main { max-width: 1040px; margin: 0 auto; padding: 40px 24px 80px; }
  h1 { font-size: 28px; margin: 0 0 6px; }
  .meta { color: var(--muted); margin: 0 0 32px; }
  h2 { font-size: 17px; margin: 36px 0 10px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: 12px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 600; }
  .num { font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
  .links a { margin-right: 10px; white-space: nowrap; }
  a { color: var(--accent); text-decoration: none; } a:hover { text-decoration: underline; }
  .tag { font-size: 12px; padding: 1px 7px; border-radius: 99px; border: 1px solid var(--line); }
  .err { display: block; font-size: 12px; color: #d4483b; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(course.title)}</h1>
<p class="meta"><a href="${escapeHtml(coursePageUrl(course.slug))}">Open course</a> · ${escapeHtml(summaryLine(input))} · exported ${escapeHtml(input.exportedAt.toISOString().slice(0, 10))}</p>
${sections}
</main>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

export function buildJson(input: ExportInput): string {
  const { course, ctx } = input;
  const data = {
    exportedAt: input.exportedAt.toISOString(),
    source: coursePageUrl(course.slug),
    course: {
      id: course.id,
      slug: course.slug,
      title: course.title,
      excerpt: course.excerpt ?? null,
      plan: course.plan ?? null,
      updatedAt: course.updated_at ?? null,
      tutors: (course.tutors ?? []).map((t) => t.name),
    },
    modules: groupByModule(input.lessons).map(([mi, group]) => ({
      index: mi,
      id: group.id,
      title: group.title,
      lessons: group.lessons.map((r) => ({
        number: lessonNumber(r, ctx),
        id: r.lesson.id,
        title: r.lesson.title,
        type: r.lesson.type,
        duration: r.lesson.duration ?? null,
        openAccess: r.lesson.open_access,
        lessonUrl: lessonPageUrl(course.slug, r.moduleId, r.lesson.id),
        videoUrl: r.detail?.video_url ?? null,
        videoFile: r.videoFile ?? null,
        subtitleFile: r.subtitleFile ?? null,
        articleFile: articlePath(r),
        content: r.detail?.content ?? null,
        error: r.error ?? null,
      })),
    })),
  };
  return JSON.stringify(data, null, 2) + '\n';
}

// ---------------------------------------------------------------------------
// Article lessons as standalone Markdown notes
// ---------------------------------------------------------------------------

export function buildArticle(r: ResolvedLesson, course: Course): string {
  const yaml = (s: string) => JSON.stringify(s); // JSON strings are valid YAML scalars
  const front = [
    '---',
    `title: ${yaml(r.lesson.title)}`,
    `course: ${yaml(course.title)}`,
    `module: ${yaml(r.moduleTitle)}`,
    `source: ${lessonPageUrl(course.slug, r.moduleId, r.lesson.id)}`,
    '---',
    '',
  ].join('\n');
  return `${front}\n${(r.detail?.content ?? '').trim()}\n`;
}
