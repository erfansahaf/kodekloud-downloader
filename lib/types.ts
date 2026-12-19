/**
 * Shapes returned by KodeKloud's LMS API (https://lms-api.kodekloud.com/api/v1).
 * Only the fields this extension uses are typed; the API returns more.
 */

export type LessonType = 'video' | 'article' | 'lab' | (string & {});

export interface LessonSummary {
  id: string;
  title: string;
  position: number;
  type: LessonType;
  open_access: boolean;
  duration?: number | null;
}

export interface CourseModule {
  id: string;
  title: string;
  position: number;
  lessons_count?: number;
  lessons: LessonSummary[];
}

export interface Course {
  id: string;
  slug: string;
  title: string;
  excerpt?: string | null;
  plan?: string | null;
  lessons_count?: number;
  thumbnail_url?: string | null;
  updated_at?: string | null;
  tutors?: { id: string; name: string }[];
  modules: CourseModule[];
}

/** GET /api/v1/courses/:courseId/lessons/:lessonId */
export interface LessonDetail {
  id: string;
  title: string;
  type: LessonType;
  open_access: boolean;
  duration?: number | null;
  /** Present on video lessons, e.g. https://vimeo.com/123456789 */
  video_url?: string | null;
  /** Present on article lessons: Markdown body. */
  content?: string | null;
}

/** A lesson flattened with its numbering and (once fetched) its detail. */
export interface ResolvedLesson {
  moduleIndex: number;
  moduleId: string;
  moduleTitle: string;
  lessonIndex: number;
  lesson: LessonSummary;
  detail?: LessonDetail;
  error?: string;
  /** Saved files, relative to the course folder, exactly as Chrome wrote them. */
  videoFile?: string;
  subtitleFile?: string;
  articleFile?: string;
}

export type OutputKind = 'videos' | 'subtitles' | 'html' | 'markdown' | 'links' | 'json' | 'articles';

/** Maximum video height, or 'best'. */
export type QualityPreference = 'best' | 2160 | 1440 | 1080 | 720 | 540 | 360;

export interface JobRequest {
  tabId: number;
  slug: string;
  lessonIds: string[];
  outputs: OutputKind[];
  quality: QualityPreference;
}

export type JobPhase = 'idle' | 'resolving' | 'videos' | 'saving' | 'done' | 'error';

export interface VideoProgress {
  index: number;
  total: number;
  title: string;
  stage: 'preparing' | 'downloading' | 'muxing' | 'saving';
  /** Bytes (downloading) or seconds (muxing) done / total. */
  done: number;
  of: number;
}

export interface JobState {
  phase: JobPhase;
  courseTitle?: string;
  folder?: string;
  total: number;
  completed: number;
  failed: { title: string; reason: string }[];
  savedFiles: number;
  videosSaved?: number;
  video?: VideoProgress;
  paused?: boolean;
  /** Last file saved, for "Show in folder" (kept here so it survives a service-worker restart). */
  lastDownloadId?: number;
  message?: string;
  startedAt?: number;
  finishedAt?: number;
}
