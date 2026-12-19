import { joinPath, pad, padWidth, sanitizeSegment } from './filenames';
import type { Course, CourseModule, ResolvedLesson } from './types';

const byPosition = <T extends { position: number }>(a: T, b: T) => a.position - b.position;

/** Modules and lessons sorted by their `position`, as shown in the syllabus. */
export function sortedModules(course: Course): CourseModule[] {
  return [...course.modules]
    .sort(byPosition)
    .map((m) => ({ ...m, lessons: [...m.lessons].sort(byPosition) }));
}

/** Every lesson with 1-based module/lesson numbering. */
export function flattenLessons(course: Course): ResolvedLesson[] {
  return sortedModules(course).flatMap((module, mi) =>
    module.lessons.map((lesson, li) => ({
      moduleIndex: mi + 1,
      moduleId: module.id,
      moduleTitle: module.title,
      lessonIndex: li + 1,
      lesson,
    })),
  );
}

export interface CourseStats {
  modules: number;
  lessons: number;
  videos: number;
  articles: number;
  labs: number;
  other: number;
  videoSeconds: number;
}

export function courseStats(course: Course, lessonIds?: Set<string>): CourseStats {
  const stats: CourseStats = {
    modules: 0, lessons: 0, videos: 0, articles: 0, labs: 0, other: 0, videoSeconds: 0,
  };
  for (const m of course.modules) {
    let counted = false;
    for (const l of m.lessons) {
      if (lessonIds && !lessonIds.has(l.id)) continue;
      counted = true;
      stats.lessons++;
      if (l.type === 'video') {
        stats.videos++;
        stats.videoSeconds += l.duration ?? 0;
      } else if (l.type === 'article') stats.articles++;
      else if (l.type === 'lab') stats.labs++;
      else stats.other++;
    }
    if (counted) stats.modules++;
  }
  return stats;
}

/** Root folder (inside the browser's Downloads folder) for a course. */
export function courseFolder(course: Pick<Course, 'title'>): string {
  return joinPath('KodeKloud', sanitizeSegment(course.title, 100));
}

export interface PathContext {
  moduleCount: number;
  lessonCountByModule: Map<number, number>;
}

export function pathContext(course: Course): PathContext {
  const modules = sortedModules(course);
  return {
    moduleCount: modules.length,
    lessonCountByModule: new Map(modules.map((m, i) => [i + 1, m.lessons.length])),
  };
}

export function moduleDirName(r: ResolvedLesson, ctx: PathContext): string {
  return sanitizeSegment(`${pad(r.moduleIndex, padWidth(ctx.moduleCount))} - ${r.moduleTitle}`);
}

export function lessonBaseName(r: ResolvedLesson, ctx: PathContext): string {
  const width = padWidth(ctx.lessonCountByModule.get(r.moduleIndex) ?? 0);
  return sanitizeSegment(`${pad(r.lessonIndex, width)} - ${r.lesson.title}`);
}

/** Path of a lesson's file relative to the course folder, e.g. "01 - Intro/03 - Why Docker.md". */
export function lessonRelativePath(r: ResolvedLesson, ctx: PathContext, ext: string): string {
  return joinPath(moduleDirName(r, ctx), `${lessonBaseName(r, ctx)}.${ext}`);
}

/** Numbering label used in exported lists, e.g. "02.07". */
export function lessonNumber(r: ResolvedLesson, ctx: PathContext): string {
  const mw = padWidth(ctx.moduleCount);
  const lw = padWidth(ctx.lessonCountByModule.get(r.moduleIndex) ?? 0);
  return `${pad(r.moduleIndex, mw)}.${pad(r.lessonIndex, lw)}`;
}
