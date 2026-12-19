import type { Course } from '../lib/types';

/** Shaped like GET https://lms-api.kodekloud.com/api/v1/courses/:slug (trimmed, synthetic values). */
export const course: Course = {
  id: 'course-1',
  slug: 'docker-for-beginners',
  title: 'Docker: The <Absolute> Beginner',
  excerpt: 'Learn Docker',
  plan: 'Free',
  tutors: [{ id: 't1', name: 'Jane Tutor' }],
  modules: [
    {
      id: 'm2',
      title: 'Docker Commands',
      position: 2,
      lessons: [
        { id: 'l4', title: 'Lab: Basic Commands', position: 2, type: 'lab', open_access: false, duration: 0 },
        { id: 'l3', title: 'Run / Stop?', position: 1, type: 'video', open_access: false, duration: 754 },
      ],
    },
    {
      id: 'm1',
      title: 'Introduction',
      position: 1,
      lessons: [
        { id: 'l1', title: 'Introduction', position: 1, type: 'video', open_access: true, duration: 105 },
        { id: 'l2', title: 'Course Resources', position: 2, type: 'article', open_access: false, duration: null },
      ],
    },
  ],
};
