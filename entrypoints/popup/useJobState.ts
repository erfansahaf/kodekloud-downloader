import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { IDLE_JOB, JOB_STORAGE_KEY } from '@/lib/messages';
import type { JobState } from '@/lib/types';

/** Mirrors the background job's progress, which lives in storage.session. */
export function useJobState(): [JobState, () => Promise<void>] {
  const [job, setJob] = useState<JobState>(IDLE_JOB);

  useEffect(() => {
    let alive = true;
    void browser.storage.session.get(JOB_STORAGE_KEY).then((items) => {
      if (alive && items[JOB_STORAGE_KEY]) setJob(items[JOB_STORAGE_KEY] as JobState);
    });
    const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && JOB_STORAGE_KEY in changes) {
        setJob((changes[JOB_STORAGE_KEY].newValue as JobState | undefined) ?? IDLE_JOB);
      }
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);

  const reset = () => browser.storage.session.set({ [JOB_STORAGE_KEY]: IDLE_JOB });
  return [job, reset];
}
