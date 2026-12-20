-- Enforce unique waitlist positions per course so concurrent joins or
-- reorders can never produce duplicate positions.

DROP INDEX IF EXISTS idx_waitlist_course_position;

CREATE UNIQUE INDEX IF NOT EXISTS idx_waitlist_course_position
  ON enrollment_waitlist (course_id, position);
