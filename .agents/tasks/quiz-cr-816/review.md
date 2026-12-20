# quizCompletionRate redefined as enrollment completion rate

The old query counted `COUNT(score) / COUNT(*)` over `quizSubmissions`. Because score is written synchronously at submit time, this ratio was always near 100%, conveying nothing. This change replaces that query entirely with `COUNT(completedAt) / COUNT(*)` over `enrollments`, so the numerator only grows when a learner actually finishes a course. The fix touches two files: `dashboard.service.ts` for the query and variable renaming, and `dashboard.types.ts` for the JSDoc. `quiz.service.ts` is untouched.

**Watch for:** The `quizCompletionRate` field name now measures course enrollment completion, not quiz performance — the name is a semantic mismatch with the new denominator, though the task explicitly scoped this change to match the issue description. Confirm the name is acceptable to product.

**Verdict**: APPROVED

---

## High-level view

`enrollments.completedAt` is a nullable timestamp (schema line 174), so `COUNT(enrollments.completedAt)` skips nulls by SQL semantics and counts only completed rows. A dataset with 10 completions out of 100 enrollments yields 10.00%, not ~100%. The zero-denominator guard handles a fresh install.

The `quizCompletionRate` field name implies something quiz-specific, but the new denominator is total enrollments — a course-level concept. The task and issue both endorse this redefinition, so it's deliberate. API clients or frontend labels that derive meaning from the field name rather than the JSDoc won't get the corrected semantics.

`tsc --noEmit` could not run in the worktree environment (noted in the commit message). The change is narrow enough that compilation failure is unlikely, but CI should be the confirmation.

---

<details>
<summary>Issues (1)</summary>

1. **Field name vs. semantics** — `quizCompletionRate` now measures course enrollment completion, not quiz outcomes. The name will read oddly to any consumer who interprets it as quiz-specific. If the name is frozen for now, add a note to the JSDoc clarifying this. If renaming is on the table, `courseCompletionRate` or `enrollmentCompletionRate` would eliminate the ambiguity.

</details>

---

<details>
<summary>Details</summary>

### Field name divergence from metric semantics

`quizCompletionRate` now has no involvement with the `quizSubmissions` table. The issue offered two implementation paths — "completed enrollments / total enrollments" or "passing submissions / active submissions with superseded retries excluded." The task chose the enrollment path. The name still says "quiz," so an admin seeing `quizCompletionRate: 42` on the dashboard will reasonably infer quiz submission data. The JSDoc corrects this for TypeScript consumers, but API clients and frontend labels built from the field name won't see it.

</details>

---

<details>
<summary>Files changed</summary>

- `src/modules/admin/dashboard.service.ts` — swapped `quizSubmissions`-based grading-coverage query for `enrollments`-based completion query; renamed destructured result and local variables.
- `src/modules/admin/dashboard.types.ts` — updated JSDoc on `quizCompletionRate` to reflect enrollment-completion semantics.

Full diff: `git -C c:\Users\USER\Documents\chainlearn-api\.worktrees\quiz-cr-816 diff HEAD~1...HEAD`

</details>
