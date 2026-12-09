/**
 * Single owner of the course-listing cache TTL and warmer interval (#868).
 *
 * Both CourseService.listCourses and the periodic cache warmer in server.ts
 * derive their timing from COURSE_LIST_CACHE_TTL_SECONDS so the warmer
 * interval and cache TTL cannot drift apart.
 */
export const COURSE_LIST_CACHE_TTL_SECONDS = 300;

/**
 * Re-warm interval derived from COURSE_LIST_CACHE_TTL_SECONDS.
 * Set to 80% of the listing TTL (240s for a 300s TTL) so warmed pages are
 * refreshed strictly before they expire, keeping steady-state traffic warm.
 */
export const COURSE_CACHE_WARM_INTERVAL_MS =
  Math.floor(COURSE_LIST_CACHE_TTL_SECONDS * 0.8) * 1000;
