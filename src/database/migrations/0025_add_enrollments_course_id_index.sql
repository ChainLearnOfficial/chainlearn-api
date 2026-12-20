-- Support course-scoped enrollment queries (counts, enrolled users,
-- leaderboards) that filter or group by course_id (#797).
CREATE INDEX IF NOT EXISTS "idx_enrollments_course_id"
  ON "enrollments" ("course_id");
