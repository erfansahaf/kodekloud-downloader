import { describe, expect, it } from 'vitest';
import { courseFolder, courseStats, flattenLessons, lessonRelativePath, pathContext } from '../lib/course';
import { buildArticle, buildHtml, buildJson, buildLinksText, buildMarkdown, type ExportInput } from '../lib/exporters';
import { course } from './fixtures';

function input(): ExportInput {
  const lessons = flattenLessons(course);
  for (const r of lessons) {
    if (r.lesson.id === 'l1') r.detail = { ...r.lesson, video_url: 'https://vimeo.com/111' };
    if (r.lesson.id === 'l3') r.detail = { ...r.lesson, video_url: 'https://vimeo.com/333' };
    if (r.lesson.id === 'l2') {
      r.detail = { ...r.lesson, content: '## Resources\n\n- [Repo](https://example.com)\n' };
      r.articleFile = '01 - Introduction/02 - Course Resources.md'; // as saved by the job
    }
  }
  return { course, lessons, ctx: pathContext(course), exportedAt: new Date('2026-01-02T03:04:05Z') };
}

describe('course helpers', () => {
  it('orders modules and lessons by position', () => {
    const order = flattenLessons(course).map((r) => `${r.moduleIndex}.${r.lessonIndex}:${r.lesson.id}`);
    expect(order).toEqual(['1.1:l1', '1.2:l2', '2.1:l3', '2.2:l4']);
  });

  it('counts lessons by type, optionally for a selection', () => {
    expect(courseStats(course)).toMatchObject({ modules: 2, lessons: 4, videos: 2, articles: 1, labs: 1, videoSeconds: 859 });
    expect(courseStats(course, new Set(['l3']))).toMatchObject({ modules: 1, lessons: 1, videos: 1 });
  });

  it('builds safe, sortable paths', () => {
    expect(courseFolder(course)).toBe('KodeKloud/Docker - The Absolute Beginner');
    const ctx = pathContext(course);
    const [, article, video] = flattenLessons(course);
    expect(lessonRelativePath(article!, ctx, 'md')).toBe('01 - Introduction/02 - Course Resources.md');
    expect(lessonRelativePath(video!, ctx, 'mp4')).toBe('02 - Docker Commands/01 - Run - Stop.mp4');
    // "Run / Stop?" must not create a sub-folder
    expect(lessonRelativePath(video!, ctx, 'mp4').split('/')).toHaveLength(2);
  });
});

describe('exporters', () => {
  it('lists only video URLs in links.txt', () => {
    const text = buildLinksText(input());
    expect(text.split('\n').filter((l) => l && !l.startsWith('#'))).toEqual(['https://vimeo.com/111', 'https://vimeo.com/333']);
    expect(text).toContain('# 02.01 Docker Commands / Run / Stop?');
  });

  it('escapes HTML and links lessons, videos and notes', () => {
    const html = buildHtml(input());
    expect(html).toContain('<title>Docker: The &lt;Absolute&gt; Beginner · KodeKloud</title>');
    expect(html).not.toContain('<Absolute>');
    expect(html).toContain('href="https://vimeo.com/333"');
    expect(html).toContain('href="01%20-%20Introduction/02%20-%20Course%20Resources.md"');
    expect(html).toContain('https://app.kodekloud.com/learn/course/docker-for-beginners/module/m2/lesson/l4');
  });

  it('links saved videos and subtitles relative to the index', () => {
    const data = input();
    data.lessons[2]!.videoFile = '02 - Docker Commands/01 - Run - Stop.mp4';
    data.lessons[2]!.subtitleFile = '02 - Docker Commands/01 - Run - Stop.en.vtt';
    const html = buildHtml(data);
    expect(html).toContain('href="02%20-%20Docker%20Commands/01%20-%20Run%20-%20Stop.mp4"><b>Play</b>');
    expect(html).toContain('href="02%20-%20Docker%20Commands/01%20-%20Run%20-%20Stop.en.vtt">Subtitles');
    expect(buildMarkdown(data)).toContain('[play](02%20-%20Docker%20Commands/01%20-%20Run%20-%20Stop.mp4)');
    expect(JSON.parse(buildJson(data)).modules[1].lessons[0].videoFile).toBe('02 - Docker Commands/01 - Run - Stop.mp4');
  });

  it('encodes parentheses so Markdown links to saved files stay intact', () => {
    const data = input();
    data.lessons[2]!.videoFile = '02 - Docker Commands/01 - 1) Setup (part.mp4';
    const md = buildMarkdown(data);
    expect(md).toContain('[play](02%20-%20Docker%20Commands/01%20-%201%29%20Setup%20%28part.mp4)');
  });

  it('only links notes that were actually saved', () => {
    const data = input();
    data.lessons[1]!.articleFile = undefined;
    expect(buildHtml(data)).not.toContain('Notes (.md)');
  });

  it('refuses to link non-http video URLs', () => {
    const data = input();
    data.lessons[0]!.detail!.video_url = 'javascript:alert(1)';
    expect(buildHtml(data)).not.toContain('javascript:');
    expect(buildMarkdown(data)).not.toContain('javascript:');
  });

  it('produces a Markdown outline', () => {
    const md = buildMarkdown(input());
    expect(md).toContain('# Docker: The \\<Absolute\\> Beginner');
    expect(md).toContain('## 02. Docker Commands');
    expect(md).toContain('[vimeo](https://vimeo.com/333)');
    expect(md).toContain('[notes](01%20-%20Introduction/02%20-%20Course%20Resources.md)');
  });

  it('produces JSON with numbering and errors', () => {
    const data = input();
    data.lessons[3]!.error = 'No access';
    const json = JSON.parse(buildJson(data));
    expect(json.course.tutors).toEqual(['Jane Tutor']);
    expect(json.modules[1].lessons.map((l: { number: string }) => l.number)).toEqual(['02.01', '02.02']);
    expect(json.modules[1].lessons[1].error).toBe('No access');
  });

  it('writes articles with front matter', () => {
    const data = input();
    const md = buildArticle(data.lessons[1]!, course);
    expect(md.startsWith('---\ntitle: "Course Resources"\ncourse: "Docker: The <Absolute> Beginner"')).toBe(true);
    expect(md).toContain('## Resources');
  });
});
