-- Snapshot quiz question count and derived percentage on each submission (#801)
-- so statistics do not normalize historical scores against live quiz questions.
ALTER TABLE "quiz_submissions"
  ADD COLUMN IF NOT EXISTS "question_count" integer;

ALTER TABLE "quiz_submissions"
  ADD COLUMN IF NOT EXISTS "percentage" integer;

-- Backfill existing submissions from the current question count, clamped to 0-100.
UPDATE "quiz_submissions" qs
SET
  "question_count" = jsonb_array_length(q."questions"),
  "percentage" = CASE
    WHEN jsonb_array_length(q."questions") > 0 AND qs."score" IS NOT NULL
      THEN LEAST(
        100,
        GREATEST(
          0,
          ROUND(qs."score"::numeric / jsonb_array_length(q."questions") * 100)
        )
      )::int
    ELSE 0
  END
FROM "quizzes" q
WHERE qs."quiz_id" = q."id"
  AND qs."question_count" IS NULL;
