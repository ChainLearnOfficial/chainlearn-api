import { logger } from "../utils/logger.js";
import { getRequestId } from "../utils/request-context.js";
import { courseService } from "../modules/courses/course.service.js";

/**
 * Single source of truth for the course-listing cache TTL (in seconds).
 *
 * `CourseService.listCourses` writes listing pages with this TTL, and
 * `COURSE_CACHE_WARM_INTERVAL_MS` is derived directly from it so the warmer
 * always refreshes cached pages *before* they expire and the two values
 * cannot drift apart.
 */
export const COURSE_LISTING_CACHE_TTL_SECONDS = 300;

/**
 * Interval (in milliseconds) at which the background warmer refreshes
 * course-listing pages. Derived from `COURSE_LISTING_CACHE_TTL_SECONDS`
 * with a 60-second safety margin so warmed pages are re-warmed before their
 * TTL expires at steady state.
 */
export const COURSE_CACHE_WARM_INTERVAL_MS =
  (COURSE_LISTING_CACHE_TTL_SECONDS - 60) * 1000;

/**
 * Warms the course listing cache by calling listCourses() itself, the same
 * way a real request would. listCourses() already writes its own result to
 * the cache (using COURSE_LISTING_CACHE_TTL_SECONDS) on a miss — the warmer
 * used to also cacheSet the same key with a second, hardcoded 60s TTL of its
 * own (#148). Only calling listCourses() removes the second TTL entirely —
 * there's now exactly one place that decides how long this cache key lives.
 */
const WARM_PAGE_LIMIT = 20;

/**
 * Warms every page of the "all courses" listing (not just page 1), so
 * users on page 2+ hit a warm cache instead of always querying the
 * database (#147). Pages are fetched sequentially to warm the cache,
 * mirroring CourseService.listCourses' own pagination.
 */
export async function warmCourseCache(): Promise<void> {
  try {
    logger.info("Starting course listing cache warming cycle...");

    const landingPageQuery = { page: 1, limit: WARM_PAGE_LIMIT };
    const initialData = await courseService.listCourses(null, landingPageQuery);

    let page = 1;
    const totalPages = Math.max(
      1,
      Math.ceil(initialData.total / WARM_PAGE_LIMIT),
    );

    while (page <= totalPages) {
      await courseService.listCourses(null, {
        page,
        limit: WARM_PAGE_LIMIT,
      });
      page++;
    }

    logger.info(
      { requestId: getRequestId(), pagesWarmed: totalPages },
      "Course listing cache successfully warmed",
    );
  } catch (err) {
    logger.error({ err, requestId: getRequestId() }, "Cache warming cycle failed step execution");
  }
}
