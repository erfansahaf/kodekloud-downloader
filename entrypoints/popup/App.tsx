import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { courseStats, sortedModules } from '@/lib/course';
import { formatDuration, formatTotalDuration } from '@/lib/filenames';
import type { LoadCourseResponse, Request, StartJobResponse } from '@/lib/messages';
import type { Course, CourseModule, JobState, OutputKind, QualityPreference } from '@/lib/types';
import { APP_ORIGIN, coursePageUrl, isAppUrl, parseCourseSlug } from '@/lib/url';
import iconUrl from '@/assets/icon.svg';
import { useJobState } from './useJobState';

const send = <T,>(message: Request) => browser.runtime.sendMessage(message) as Promise<T>;

const OUTPUTS: { kind: OutputKind; label: string; hint: string; more?: true }[] = [
  { kind: 'videos', label: 'Videos', hint: 'One MP4 per lesson' },
  { kind: 'subtitles', label: 'Subtitles', hint: 'English .vtt next to each video' },
  { kind: 'articles', label: 'Article lessons', hint: 'Each article saved as a Markdown note' },
  { kind: 'html', label: 'Course index', hint: 'index.html: every lesson, linked to the saved files' },
  { kind: 'markdown', label: 'Outline', hint: 'outline.md: Markdown version of the index', more: true },
  { kind: 'links', label: 'Video links', hint: 'video-links.txt: Vimeo URLs, one per line', more: true },
  { kind: 'json', label: 'Course data', hint: 'course.json: everything, machine-readable', more: true },
];
const DEFAULT_OUTPUTS: OutputKind[] = ['videos'];
const OUTPUTS_KEY = 'outputs.v3'; // bumped when defaults change, so they apply to existing installs
const QUALITY_KEY = 'quality';

const QUALITIES: { value: QualityPreference; label: string; mbps: number }[] = [
  { value: 'best', label: 'Best available', mbps: 3.9 },
  { value: 2160, label: '2160p (4K)', mbps: 3.9 },
  { value: 1440, label: '1440p', mbps: 2.3 },
  { value: 1080, label: '1080p', mbps: 1.6 },
  { value: 720, label: '720p', mbps: 1.0 },
  { value: 540, label: '540p', mbps: 0.72 },
  { value: 360, label: '360p', mbps: 0.5 },
];

/** Rough download size; KodeKloud lessons are mostly slides, so bitrates are modest. */
function estimateSize(seconds: number, quality: QualityPreference): string {
  const mbps = QUALITIES.find((q) => q.value === quality)?.mbps ?? 1.6;
  const mb = (seconds * mbps) / 8;
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(1, Math.round(mb))} MB`;
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

type TabInfo = { id: number; url?: string };
type CourseLoad =
  | { status: 'loading' }
  | { status: 'error'; error: string }
  | { status: 'ready'; course: Course };

export function App() {
  const [tab, setTab] = useState<TabInfo | null | undefined>(undefined);
  const [slug, setSlug] = useState<string | null>(null);
  const [job, resetJob] = useJobState();

  useEffect(() => {
    void browser.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
      setTab(t?.id !== undefined ? { id: t.id, url: t.url } : null);
      setSlug(parseCourseSlug(t?.url));
    });
  }, []);

  let body: React.ReactNode;
  if (job.phase !== 'idle') {
    body = <JobPanel job={job} onBack={resetJob} />;
  } else if (tab === undefined) {
    body = <Spinner label="Checking this tab…" />;
  } else if (!tab || !isAppUrl(tab.url)) {
    body = <NotOnApp tab={tab} slug={slug} />;
  } else if (!slug) {
    body = <SlugForm onSubmit={setSlug} />;
  } else {
    body = <CourseLoader key={slug} tabId={tab.id} slug={slug} onChangeCourse={() => setSlug(null)} />;
  }

  return (
    <div className="app">
      <header className="top">
        <img src={iconUrl} alt="" width={22} height={22} />
        <span>KodeKloud Downloader</span>
      </header>
      {body}
    </div>
  );
}

// ---------------------------------------------------------------------------

function NotOnApp({ tab, slug }: { tab: TabInfo | null; slug: string | null }) {
  const openCourse = () => {
    const url = slug ? coursePageUrl(slug) : `${APP_ORIGIN}/learn`;
    if (tab && slug) void browser.tabs.update(tab.id, { url });
    else void browser.tabs.create({ url });
    window.close();
  };
  return (
    <div className="panel empty">
      <h2>{slug ? 'Open this course in the KodeKloud app' : 'Open a KodeKloud course'}</h2>
      <p>
        {slug
          ? 'Courses now live on app.kodekloud.com. Open it there, sign in, then click the extension again.'
          : 'Go to a course on app.kodekloud.com (signed in), then click the extension icon.'}
      </p>
      <button className="primary" onClick={openCourse}>
        {slug ? 'Open course' : 'Open KodeKloud'}
      </button>
    </div>
  );
}

function SlugForm({ onSubmit }: { onSubmit: (slug: string) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="panel empty"
      onSubmit={(e) => {
        e.preventDefault();
        const slug = parseCourseSlug(value);
        if (slug) onSubmit(slug);
        else setError("That doesn't look like a KodeKloud course link.");
      }}
    >
      <h2>Which course?</h2>
      <p>Open a course page, or paste its link here.</p>
      <input
        autoFocus
        placeholder="https://app.kodekloud.com/learn/course/…"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
      />
      {error && <p className="error-text">{error}</p>}
      <button className="primary" type="submit" disabled={!value.trim()}>
        Load course
      </button>
    </form>
  );
}

function CourseLoader(props: { tabId: number; slug: string; onChangeCourse: () => void }) {
  const [load, setLoad] = useState<CourseLoad>({ status: 'loading' });

  const fetchCourse = useCallback(() => {
    setLoad({ status: 'loading' });
    void send<LoadCourseResponse>({ type: 'load-course', tabId: props.tabId, slug: props.slug }).then(
      (res) => setLoad(res?.ok ? { status: 'ready', course: res.course } : { status: 'error', error: res?.error ?? 'Unknown error' }),
      (err) => setLoad({ status: 'error', error: String(err) }),
    );
  }, [props.tabId, props.slug]);

  useEffect(fetchCourse, [fetchCourse]);

  if (load.status === 'loading') return <Spinner label="Loading course…" />;
  if (load.status === 'error') {
    return (
      <div className="panel empty">
        <h2>Couldn't load this course</h2>
        <p className="error-text">{load.error}</p>
        <div className="row">
          <button className="primary" onClick={fetchCourse}>Try again</button>
          <button onClick={props.onChangeCourse}>Other course</button>
        </div>
      </div>
    );
  }
  return <CourseView course={load.course} tabId={props.tabId} slug={props.slug} />;
}

// ---------------------------------------------------------------------------

function CourseView({ course, tabId, slug }: { course: Course; tabId: number; slug: string }) {
  const modules = useMemo(() => sortedModules(course), [course]);
  const allIds = useMemo(() => modules.flatMap((m) => m.lessons.map((l) => l.id)), [modules]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(allIds));
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [outputs, setOutputs] = useState<Set<OutputKind>>(new Set(DEFAULT_OUTPUTS));
  const [quality, setQuality] = useState<QualityPreference>(1080);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  useEffect(() => {
    void browser.storage.local.get([OUTPUTS_KEY, QUALITY_KEY]).then((items) => {
      const saved = items[OUTPUTS_KEY] as OutputKind[] | undefined;
      if (Array.isArray(saved)) setOutputs(new Set(saved));
      const q = items[QUALITY_KEY] as QualityPreference | undefined;
      if (q && QUALITIES.some((x) => x.value === q)) setQuality(q);
    });
  }, []);

  const changeQuality = (value: string) => {
    const q = (value === 'best' ? 'best' : Number(value)) as QualityPreference;
    setQuality(q);
    void browser.storage.local.set({ [QUALITY_KEY]: q });
  };

  const total = useMemo(() => courseStats(course), [course]);
  const picked = useMemo(() => courseStats(course, selected), [course, selected]);

  const toggleOutput = (kind: OutputKind) => {
    const next = new Set(outputs);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    setOutputs(next);
    void browser.storage.local.set({ [OUTPUTS_KEY]: [...next] });
  };

  const setMany = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setSelected(next);
  };

  const start = async () => {
    setStarting(true);
    setStartError(null);
    const res = await send<StartJobResponse>({
      type: 'start-job',
      request: {
        tabId,
        slug,
        lessonIds: [...selected],
        outputs: OUTPUTS.map((o) => o.kind).filter((k) => outputs.has(k)),
        quality,
      },
    }).catch((err) => ({ ok: false as const, error: String(err) }));
    setStarting(false);
    if (!res?.ok) setStartError(res?.error ?? 'Could not start the export.');
  };

  const nothingToDo = selected.size === 0 || outputs.size === 0;

  const renderOutput = (o: (typeof OUTPUTS)[number]) => (
    <li key={o.kind}>
      <label>
        <input type="checkbox" checked={outputs.has(o.kind)} onChange={() => toggleOutput(o.kind)} />
        <span>
          <strong>{o.label}</strong>
          <small>
            {o.kind === 'videos' && picked.videos > 0
              ? `${o.hint} · ${picked.videos} videos, about ${estimateSize(picked.videoSeconds, quality)}`
              : o.hint}
          </small>
        </span>
      </label>
      {o.kind === 'videos' && outputs.has('videos') && (
        <select
          className="quality"
          aria-label="Video quality"
          value={String(quality)}
          onChange={(e) => changeQuality(e.target.value)}
        >
          {QUALITIES.map((q) => (
            <option key={String(q.value)} value={String(q.value)}>{q.label}</option>
          ))}
        </select>
      )}
    </li>
  );

  return (
    <>
      <div className="panel course">
        <h1 title={course.title}>{course.title}</h1>
        <p className="muted">
          {total.modules} modules · {total.videos} videos
          {total.articles ? ` · ${total.articles} articles` : ''}
          {total.labs ? ` · ${total.labs} labs` : ''}
          {total.videoSeconds ? ` · ${formatTotalDuration(total.videoSeconds)}` : ''}
        </p>
      </div>

      <div className="section-head">
        <span>Lessons</span>
        <span className="links">
          <button className="link" onClick={() => setSelected(new Set(allIds))}>All</button>
          <button className="link" onClick={() => setSelected(new Set())}>None</button>
        </span>
      </div>
      <ul className="modules">
        {modules.map((m, i) => (
          <ModuleRow
            key={m.id}
            index={i + 1}
            module={m}
            selected={selected}
            expanded={expanded.has(m.id)}
            onToggleExpand={() => {
              const next = new Set(expanded);
              if (next.has(m.id)) next.delete(m.id);
              else next.add(m.id);
              setExpanded(next);
            }}
            onSet={setMany}
          />
        ))}
      </ul>

      <div className="section-head">
        <span>Save</span>
      </div>
      <ul className="outputs">{OUTPUTS.filter((o) => !o.more).map(renderOutput)}</ul>
      <details className="more">
        <summary>
          More formats
          {OUTPUTS.some((o) => o.more && outputs.has(o.kind)) && (
            <span className="muted"> · {OUTPUTS.filter((o) => o.more && outputs.has(o.kind)).map((o) => o.label).join(', ')}</span>
          )}
        </summary>
        <ul className="outputs">{OUTPUTS.filter((o) => o.more).map(renderOutput)}</ul>
      </details>

      <footer className="bottom">
        {startError && <p className="error-text">{startError}</p>}
        <button className="primary wide" disabled={nothingToDo || starting} onClick={start}>
          {starting ? 'Starting…' : `Export ${picked.lessons} lesson${picked.lessons === 1 ? '' : 's'}`}
        </button>
        <p className="fine">
          Files go to Downloads/KodeKloud/. Uses your signed-in session in this tab; keep it open until the export
          finishes. Videos download one at a time.
        </p>
      </footer>
    </>
  );
}

function ModuleRow(props: {
  index: number;
  module: CourseModule;
  selected: Set<string>;
  expanded: boolean;
  onToggleExpand: () => void;
  onSet: (ids: string[], on: boolean) => void;
}) {
  const { module: m, selected } = props;
  const ids = m.lessons.map((l) => l.id);
  const count = ids.filter((id) => selected.has(id)).length;
  return (
    <li className={props.expanded ? 'open' : undefined}>
      <div className="module-row">
        <Checkbox
          checked={count === ids.length && ids.length > 0}
          indeterminate={count > 0 && count < ids.length}
          onChange={(on) => props.onSet(ids, on)}
          label={`Select module ${m.title}`}
        />
        <button className="module-title" onClick={props.onToggleExpand} aria-expanded={props.expanded}>
          <svg className="chev" viewBox="0 0 10 10" width="10" height="10" aria-hidden>
            <path d="M3.5 2 L6.5 5 L3.5 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <span className="idx">{String(props.index).padStart(2, '0')}</span>
          <span className="name">{m.title}</span>
          <span className="count">{count}/{ids.length}</span>
        </button>
      </div>
      {props.expanded && (
        <ul className="lessons">
          {m.lessons.map((l) => (
            <li key={l.id}>
              <label>
                <input type="checkbox" checked={selected.has(l.id)} onChange={(e) => props.onSet([l.id], e.target.checked)} />
                <span className={`type type-${l.type}`}>{l.type}</span>
                <span className="name">{l.title}</span>
                <span className="dur">{formatDuration(l.duration)}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Checkbox(props: { checked: boolean; indeterminate: boolean; onChange: (on: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = props.indeterminate;
  }, [props.indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={props.label}
      checked={props.checked}
      onChange={(e) => props.onChange(e.target.checked)}
    />
  );
}

// ---------------------------------------------------------------------------

function JobPanel({ job, onBack }: { job: JobState; onBack: () => Promise<void> }) {
  const busy = job.phase === 'resolving' || job.phase === 'saving' || job.phase === 'videos';
  const pct = job.total > 0 ? Math.round((job.completed / job.total) * 100) : busy ? 0 : 100;
  const v = job.video;

  return (
    <div className="panel job">
      {job.courseTitle && <h1 title={job.courseTitle}>{job.courseTitle}</h1>}

      {busy && job.phase !== 'videos' && (
        <>
          <p>
            {job.paused && <span className="paused-tag">Paused</span>}
            {job.phase === 'saving' ? `${job.message ?? 'Saving files…'} (${job.savedFiles})` : `${job.message ?? 'Working…'}`}
          </p>
          <div className="bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div style={{ width: `${job.phase === 'saving' ? 100 : pct}%` }} />
          </div>
          {job.phase === 'resolving' && job.total > 0 && (
            <p className="muted">{job.completed} of {job.total} lessons</p>
          )}
        </>
      )}

      {job.phase === 'videos' && (
        <>
          <p>
            {job.paused && <span className="paused-tag">Paused</span>}
            Video {v?.index ?? 1} of {v?.total ?? '…'}
            {job.videosSaved ? <span className="muted"> · {job.videosSaved} saved</span> : null}
          </p>
          <div className="bar" aria-hidden>
            <div style={{ width: `${v ? ((v.index - 1) / v.total) * 100 : 0}%` }} />
          </div>
          {v && (
            <div className="current">
              <strong title={v.title}>{v.title}</strong>
              <span className="muted">{job.paused ? `Paused · ${videoStageText(v)}` : videoStageText(v)}</span>
              <div className="bar thin" aria-hidden>
                <div style={{ width: `${v.of > 0 ? Math.min(100, (v.done / v.of) * 100) : 0}%` }} />
              </div>
            </div>
          )}
        </>
      )}

      {busy && (
        <div className="row">
          {job.paused ? (
            <button className="primary" onClick={() => void send({ type: 'resume-job' })}>Resume</button>
          ) : (
            <button onClick={() => void send({ type: 'pause-job' })}>Pause</button>
          )}
          <button onClick={() => void send({ type: 'cancel-job' })}>Cancel</button>
        </div>
      )}
      {busy && job.paused && (
        <p className="muted small">
          Paused. You can close this popup; the export waits until you resume. Closing the browser cancels it.
        </p>
      )}

      {job.phase === 'done' && (
        <>
          <p className="ok-text">✓ {job.message}</p>
          <div className="row">
            {job.savedFiles > 0 && (
              <button className="primary" onClick={() => void send({ type: 'show-folder' })}>Show in folder</button>
            )}
            <button onClick={() => void onBack()}>Done</button>
          </div>
        </>
      )}

      {job.phase === 'error' && (
        <>
          <p className="error-text">{job.message}</p>
          <button className="primary" onClick={() => void onBack()}>Back</button>
        </>
      )}

      {job.failed.length > 0 && (
        <details className="failures">
          <summary>{job.failed.length} lesson{job.failed.length === 1 ? '' : 's'} couldn't be read</summary>
          <ul>
            {job.failed.map((f, i) => (
              <li key={i}>
                <strong>{f.title}</strong>
                <span>{f.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function videoStageText(v: NonNullable<JobState['video']>): string {
  switch (v.stage) {
    case 'preparing':
      return 'Preparing…';
    case 'downloading':
      return v.of > 0 ? `Downloading ${formatBytes(v.done)} of ${formatBytes(v.of)}` : 'Downloading…';
    case 'muxing':
      return 'Assembling MP4…';
    case 'saving':
      return 'Saving…';
  }
}

function Spinner({ label }: { label: string }) {
  return (
    <div className="panel empty">
      <div className="spinner" aria-hidden />
      <p className="muted">{label}</p>
    </div>
  );
}
