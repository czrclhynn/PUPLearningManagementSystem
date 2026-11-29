import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { transaction } from "../database.js";
import { recordGrade } from "../grading.js";
import { currentUser, reject, type User } from "./auth.js";
import { notifyUsers } from "./notifications.js";

declare module "fastify" {
  interface FastifyRequest {
    quizUser: User | null;
  }
}

const uuid = { type: "string", pattern: "^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$" };
const object = (properties: object, required: string[], extra: object = {}) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
  ...extra,
});

const kinds = ["multiple_choice", "true_false", "short_answer"] as const;
type Kind = (typeof kinds)[number];
const questionFields = {
  prompt: { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" },
  choices: {
    type: "array",
    minItems: 2,
    maxItems: 10,
    items: { type: "string", minLength: 1, maxLength: 500, pattern: "\\S" },
  },
  answer: {
    anyOf: [
      { type: "integer", minimum: 0, maximum: 9 },
      { type: "boolean" },
      {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: { type: "string", minLength: 1, maxLength: 200, pattern: "\\S" },
      },
      { type: "null" },
    ],
  },
  points: { type: "number", minimum: 0.01, maximum: 1000 },
};
const createBody = object({ kind: { type: "string", enum: [...kinds] }, ...questionFields }, [
  "kind",
  "prompt",
  "answer",
  "points",
]);
const patchBody = object(
  { ...questionFields, status: { type: "string", enum: ["Active", "Inactive"] } },
  [],
  { minProperties: 1 },
);
const orderBody = object(
  { ids: { type: "array", minItems: 1, maxItems: 500, uniqueItems: true, items: uuid } },
  ["ids"],
);
const reviewBody = object(
  {
    answers: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: object(
        { question_id: uuid, points_awarded: { type: "number", minimum: 0, maximum: 1000 } },
        ["question_id", "points_awarded"],
      ),
    },
  },
  ["answers"],
);
const answerItems = {
  type: "array",
  minItems: 1,
  maxItems: 200,
  items: object(
    {
      question_id: uuid,
      answer: {
        anyOf: [{ type: "integer" }, { type: "boolean" }, { type: "string", maxLength: 1000 }],
      },
    },
    ["question_id", "answer"],
  ),
};
const answersBody = object({ answers: answerItems }, ["answers"]);
const submitBody = object({ answers: answerItems }, []);
const activityParams = object({ activityId: uuid }, ["activityId"]);
const questionParams = object({ activityId: uuid, questionId: uuid }, ["activityId", "questionId"]);
const attemptParams = object({ attemptId: uuid }, ["attemptId"]);

type ActivityParams = { activityId: string };
type QuestionParams = ActivityParams & { questionId: string };
type AttemptParams = { attemptId: string };
type QuestionBody = {
  kind?: Kind;
  prompt?: string;
  choices?: string[];
  answer?: number | boolean | string[] | null;
  points?: number;
  status?: "Active" | "Inactive";
};
type AnswerInput = { question_id: string; answer: number | boolean | string };
type Fail = { fail: number; error: string };

const unavailable = "This record is unavailable in your workspace.";
const invalid = "Check the required fields and try again.";
const locked = "Questions cannot be edited after students have started the quiz.";
const timeUp = "The quiz deadline has passed.";
const maxQuestions = 200;
const graceSeconds = 30;
const saveLimit = 120;
const saveWindowMs = 60000;
const maxSaveEntries = 10000;

const fail = (status: number, error: string): Fail => ({ fail: status, error });
const isFail = (value: unknown): value is Fail =>
  typeof value === "object" && value !== null && "fail" in value;
const twoDecimals = (n: number) =>
  Number.isFinite(n) && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;

/** Effective deadline of an attempt: least(due_date, started_at + time limit); null when neither applies. */
const deadlineSql = (a: string, t: string) =>
  `(CASE WHEN ${a}.time_limit_minutes IS NULL THEN ${a}.due_date
     WHEN ${a}.due_date IS NULL THEN ${t}.started_at + make_interval(mins => ${a}.time_limit_minutes)
     ELSE least(${a}.due_date, ${t}.started_at + make_interval(mins => ${a}.time_limit_minutes)) END)`;

type Quiz = {
  id: string;
  course_id: string;
  title: string;
  max_points: number;
  time_limit_minutes: number | null;
  attempts_allowed: number;
  due_date: Date | null;
  instructor_id: string;
  closed: boolean;
};
const quizColumns = `a.id, a.course_id, a.title, a.max_points::float8 AS max_points,
  a.time_limit_minutes, a.attempts_allowed, a.due_date, c.instructor_id,
  (a.due_date IS NOT NULL AND clock_timestamp() >= a.due_date) AS closed`;
const questionColumns = `id, kind, prompt, choices, answer, points::float8 AS points, position, status`;

function publicQuiz(quiz: Quiz) {
  return {
    id: quiz.id,
    course_id: quiz.course_id,
    title: quiz.title,
    max_points: quiz.max_points,
    time_limit_minutes: quiz.time_limit_minutes,
    attempts_allowed: quiz.attempts_allowed,
    due_date: quiz.due_date,
  };
}

// Same access rule as learning.ts: Active enrollment in an Active course, or the owning instructor.
async function availableCourse(db: PoolClient, id: string, user: User) {
  const lockedUser = await db.query(
    "SELECT 1 FROM lms.users WHERE id = $1 AND status = 'Active' FOR SHARE",
    [user.id],
  );
  if (!lockedUser.rowCount) return false;
  const course = await db.query(
    `SELECT 1 FROM lms.courses WHERE id = $1 AND status = 'Active'
     AND ($2 <> 'Instructor' OR instructor_id = $3) FOR SHARE`,
    [id, user.role, user.id],
  );
  if (!course.rowCount) return false;
  if (user.role === "Instructor") return true;
  const enrollment = await db.query(
    "SELECT 1 FROM lms.enrollments WHERE course_id = $1 AND student_id = $2 AND status = 'Active' FOR SHARE",
    [id, user.id],
  );
  return !!enrollment.rowCount;
}

/** Active quiz the user may access; optionally row-locked (UPDATE serialises question edits vs. starts). */
async function loadQuiz(db: PoolClient, activityId: string, user: User, lock?: "UPDATE" | "SHARE") {
  const base = await db.query<{ course_id: string }>(
    "SELECT course_id FROM lms.activities WHERE id = $1 AND kind = 'quiz' AND status = 'Active'",
    [activityId],
  );
  if (!base.rows[0] || !(await availableCourse(db, base.rows[0].course_id, user))) return null;
  const { rows } = await db.query<Quiz>(
    `SELECT ${quizColumns} FROM lms.activities a JOIN lms.courses c ON c.id = a.course_id
     WHERE a.id = $1 AND a.kind = 'quiz' AND a.status = 'Active'${lock ? ` FOR ${lock} OF a` : ""}`,
    [activityId],
  );
  return rows[0] ?? null;
}

async function quizById(db: PoolClient, activityId: string) {
  const { rows } = await db.query<Quiz>(
    `SELECT ${quizColumns} FROM lms.activities a JOIN lms.courses c ON c.id = a.course_id
     WHERE a.id = $1`,
    [activityId],
  );
  return rows[0] ?? null;
}

function validShape(kind: Kind, choices: string[] | undefined, answer: unknown) {
  if (kind === "multiple_choice")
    return (
      Array.isArray(choices) &&
      choices.length >= 2 &&
      choices.length <= 10 &&
      typeof answer === "number" &&
      Number.isInteger(answer) &&
      answer >= 0 &&
      answer < choices.length
    );
  if (choices !== undefined) return false;
  if (kind === "true_false") return typeof answer === "boolean";
  return (
    answer === null ||
    (Array.isArray(answer) &&
      answer.length >= 1 &&
      answer.length <= 20 &&
      answer.every((s) => typeof s === "string" && s.trim().length >= 1 && s.length <= 200))
  );
}

function cleanAnswer(answer: QuestionBody["answer"]) {
  return Array.isArray(answer) ? answer.map((s) => s.trim()) : answer;
}

type GradableQuestion = { id: string; kind: Kind; answer: unknown; points: number };

function gradeAnswer(q: GradableQuestion, given: unknown): number | null {
  if (given === undefined) return 0;
  if (q.kind === "multiple_choice")
    return typeof given === "number" && given === q.answer ? q.points : 0;
  if (q.kind === "true_false")
    return typeof given === "boolean" && given === q.answer ? q.points : 0;
  const text = typeof given === "string" ? given.trim().toLowerCase() : "";
  if (!text) return 0;
  if (
    Array.isArray(q.answer) &&
    q.answer.some((s) => typeof s === "string" && s.trim().toLowerCase() === text)
  )
    return q.points;
  return null;
}

/** Validates and upserts answers for an open attempt. Returns false when any item is invalid (nothing written). */
async function saveAnswers(
  db: PoolClient,
  attemptId: string,
  activityId: string,
  items: AnswerInput[],
) {
  const { rows } = await db.query<{
    id: string;
    kind: Kind;
    points: number;
    choice_count: number | null;
  }>(
    `SELECT id, kind, points::float8 AS points,
       CASE WHEN kind = 'multiple_choice' THEN jsonb_array_length(choices) END AS choice_count
     FROM lms.quiz_questions WHERE activity_id = $1 AND status = 'Active'`,
    [activityId],
  );
  const questions = new Map(rows.map((q) => [q.id.toLowerCase(), q]));
  const latest = new Map<string, { q: (typeof rows)[number]; answer: AnswerInput["answer"] }>();
  for (const item of items) {
    const q = questions.get(item.question_id.toLowerCase());
    if (!q) return false;
    const a = item.answer;
    const ok =
      q.kind === "multiple_choice"
        ? typeof a === "number" && Number.isInteger(a) && a >= 0 && a < (q.choice_count ?? 0)
        : q.kind === "true_false"
          ? typeof a === "boolean"
          : typeof a === "string" && a.length <= 1000;
    if (!ok) return false;
    latest.set(q.id, { q, answer: a });
  }
  if (!latest.size) return true;
  const entries = [...latest.values()];
  await db.query(
    `INSERT INTO lms.quiz_answers (attempt_id, question_id, answer, max_points)
     SELECT $1::uuid, u.q, u.a::jsonb, u.p
     FROM unnest($2::uuid[], $3::text[], $4::numeric[]) AS u (q, a, p)
     ON CONFLICT (attempt_id, question_id)
     DO UPDATE SET answer = EXCLUDED.answer, max_points = EXCLUDED.max_points`,
    [
      attemptId,
      entries.map((e) => e.q.id),
      entries.map((e) => JSON.stringify(e.answer)),
      entries.map((e) => e.q.points),
    ],
  );
  return true;
}

/** Grades and closes an open attempt (caller holds the attempt row lock), then syncs the grade. */
async function finalizeAttempt(db: PoolClient, quiz: Quiz, attemptId: string, studentId: string) {
  await db.query(
    `DELETE FROM lms.quiz_answers WHERE attempt_id = $1 AND question_id IN
       (SELECT id FROM lms.quiz_questions WHERE activity_id = $2 AND status <> 'Active')`,
    [attemptId, quiz.id],
  );
  const questions = await db.query<GradableQuestion>(
    `SELECT id, kind, answer, points::float8 AS points FROM lms.quiz_questions
     WHERE activity_id = $1 AND status = 'Active'`,
    [quiz.id],
  );
  const saved = await db.query<{ question_id: string; answer: unknown }>(
    "SELECT question_id, answer FROM lms.quiz_answers WHERE attempt_id = $1",
    [attemptId],
  );
  const given = new Map(saved.rows.map((r) => [r.question_id, r.answer]));
  const awarded = questions.rows.map((q) => gradeAnswer(q, given.get(q.id)));
  if (questions.rows.length) {
    await db.query(
      `INSERT INTO lms.quiz_answers (attempt_id, question_id, answer, max_points, points_awarded)
       SELECT $1::uuid, u.q, 'null'::jsonb, u.p, u.s
       FROM unnest($2::uuid[], $3::numeric[], $4::numeric[]) AS u (q, p, s)
       ON CONFLICT (attempt_id, question_id) DO UPDATE SET points_awarded = EXCLUDED.points_awarded`,
      [attemptId, questions.rows.map((q) => q.id), questions.rows.map((q) => q.points), awarded],
    );
  }
  const score = awarded.reduce<number>((sum, p) => sum + Math.round((p ?? 0) * 100), 0) / 100;
  await db.query(
    `UPDATE lms.quiz_attempts t
     SET auto_score = $2, needs_review = $3,
         submitted_at = least(clock_timestamp(), coalesce(${deadlineSql("a", "t")}, 'infinity'::timestamptz))
     FROM lms.activities a WHERE a.id = t.activity_id AND t.id = $1`,
    [attemptId, score, awarded.some((p) => p === null)],
  );
  // The student is the actor (submit or lazy expiry); instructorId on the grade stays the course instructor.
  await syncGrade(db, quiz, studentId, studentId);
}

/** Finalises any expired open attempt of this student so counts and grades stay consistent. */
async function finalizeExpired(db: PoolClient, quiz: Quiz, studentId: string) {
  const { rows } = await db.query<{ id: string }>(
    `SELECT t.id FROM lms.quiz_attempts t JOIN lms.activities a ON a.id = t.activity_id
     WHERE t.activity_id = $1 AND t.student_id = $2 AND t.submitted_at IS NULL
       AND ${deadlineSql("a", "t")} IS NOT NULL AND clock_timestamp() > ${deadlineSql("a", "t")}
     FOR UPDATE OF t`,
    [quiz.id, studentId],
  );
  for (const row of rows) await finalizeAttempt(db, quiz, row.id, studentId);
}

/** Mirrors the best submitted attempt into lms.submissions and lms.grades (same transaction). */
async function syncGrade(
  db: PoolClient,
  quiz: Quiz,
  studentId: string,
  changedBy: string,
): Promise<boolean> {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `quiz-grade:${quiz.id}:${studentId}`.toLowerCase(),
  ]);
  const { rows } = await db.query<{
    id: string;
    attempt_no: number;
    submitted_at: Date;
  }>(
    `SELECT t.id, t.attempt_no, t.submitted_at
     FROM lms.quiz_attempts t
     WHERE t.activity_id = $1 AND t.student_id = $2 AND t.submitted_at IS NOT NULL
     ORDER BY t.attempt_no`,
    [quiz.id, studentId],
  );
  if (!rows.length) return false;
  // Best fully-marked attempt by percentage; the grade is computed in Postgres numeric.
  const bestRows = await db.query<{ id: string; attempt_no: number; grade: string }>(
    `SELECT t.id, t.attempt_no, round(t.auto_score * a.max_points / tot.total, 2)::text AS grade
     FROM lms.quiz_attempts t
     JOIN lms.activities a ON a.id = t.activity_id
     CROSS JOIN LATERAL (
       SELECT coalesce(sum(qa.max_points), 0) AS total FROM lms.quiz_answers qa WHERE qa.attempt_id = t.id
     ) tot
     WHERE t.activity_id = $1 AND t.student_id = $2 AND t.submitted_at IS NOT NULL
       AND t.needs_review = false AND t.auto_score IS NOT NULL AND tot.total > 0
     ORDER BY t.auto_score / tot.total DESC, t.attempt_no ASC
     LIMIT 1`,
    [quiz.id, studentId],
  );
  const best = bestRows.rows[0];
  const chosen = best ?? rows[rows.length - 1]!;
  const firstSubmit = rows.reduce(
    (min, r) => (r.submitted_at < min ? r.submitted_at : min),
    rows[0]!.submitted_at,
  );
  await db.query(
    `INSERT INTO lms.submissions
       (activity_id, course_id, student_id, submission_content, submitted_at, status, quiz_attempt_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (activity_id, student_id) DO UPDATE
       SET submission_content = EXCLUDED.submission_content,
           status = EXCLUDED.status,
           quiz_attempt_id = EXCLUDED.quiz_attempt_id`,
    [
      quiz.id,
      quiz.course_id,
      studentId,
      `Quiz attempt #${chosen.attempt_no}`,
      firstSubmit,
      best ? "Graded" : "Submitted",
      chosen.id,
    ],
  );
  if (!best) return false;
  return recordGrade(db, {
    courseId: quiz.course_id,
    activityId: quiz.id,
    studentId,
    instructorId: quiz.instructor_id,
    grade: best.grade,
    changedBy,
  });
}

type OwnAttempt = {
  id: string;
  activity_id: string;
  course_id: string;
  attempt_no: number;
  submitted_at: Date | null;
  deadline: Date | null;
  expired: boolean;
  late: boolean;
};

/** The student's own attempt, access-checked, optionally row-locked. Null when missing or inaccessible. */
async function ownAttempt(
  db: PoolClient,
  user: User,
  attemptId: string,
  lock: boolean,
  requireActive = false,
) {
  const base = await db.query<{ course_id: string }>(
    "SELECT course_id FROM lms.quiz_attempts WHERE id = $1 AND student_id = $2",
    [attemptId, user.id],
  );
  if (!base.rows[0] || !(await availableCourse(db, base.rows[0].course_id, user))) return null;
  const dl = deadlineSql("a", "t");
  const { rows } = await db.query<OwnAttempt>(
    `SELECT t.id, t.activity_id, t.course_id, t.attempt_no, t.submitted_at, ${dl} AS deadline,
       (${dl} IS NOT NULL AND clock_timestamp() > ${dl}) AS expired,
       (${dl} IS NOT NULL AND clock_timestamp() > ${dl} + make_interval(secs => ${graceSeconds})) AS late
     FROM lms.quiz_attempts t JOIN lms.activities a ON a.id = t.activity_id
     WHERE t.id = $1 AND t.student_id = $2${requireActive ? " AND a.status = 'Active'" : ""}${lock ? " FOR UPDATE OF t" : ""}`,
    [attemptId, user.id],
  );
  return rows[0] ?? null;
}

async function attemptPayload(db: PoolClient, attemptId: string) {
  const attempt = await db.query(
    `SELECT t.id, t.attempt_no, t.started_at, ${deadlineSql("a", "t")} AS deadline
     FROM lms.quiz_attempts t JOIN lms.activities a ON a.id = t.activity_id WHERE t.id = $1`,
    [attemptId],
  );
  const activityId = (
    await db.query<{ activity_id: string }>(
      "SELECT activity_id FROM lms.quiz_attempts WHERE id = $1",
      [attemptId],
    )
  ).rows[0]!.activity_id;
  const questions = await db.query(
    `SELECT id, kind, prompt, choices, points::float8 AS points, position
     FROM lms.quiz_questions WHERE activity_id = $1 AND status = 'Active'
     ORDER BY position, id`,
    [activityId],
  );
  const saved = await db.query<{ question_id: string; answer: unknown }>(
    `SELECT qa.question_id, qa.answer FROM lms.quiz_answers qa
     JOIN lms.quiz_questions q ON q.id = qa.question_id
     WHERE qa.attempt_id = $1 AND q.status = 'Active'`,
    [attemptId],
  );
  const saved_answers: Record<string, unknown> = {};
  for (const row of saved.rows) saved_answers[row.question_id] = row.answer;
  return { attempt: attempt.rows[0], questions: questions.rows, saved_answers };
}

/** Correct answers are revealed only once the quiz is closed (now >= due_date). */
function resultsVisible(quiz: Quiz) {
  return quiz.closed;
}

export function registerQuizzes(app: FastifyInstance, pool: Pool) {
  app.register(
    async (quizzes) => {
      const saves = new Map<string, { count: number; reset: number }>();
      const sweep = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of saves) if (entry.reset <= now) saves.delete(key);
      }, saveWindowMs);
      sweep.unref();
      quizzes.addHook("onClose", async () => clearInterval(sweep));
      const allowSave = (key: string) => {
        const now = Date.now();
        const entry = saves.get(key);
        const live = entry && entry.reset > now ? entry : undefined;
        if (live && live.count >= saveLimit) return false;
        // Re-insert so Map order tracks recency; evict the least recently active key at the cap.
        saves.delete(key);
        if (!live && saves.size >= maxSaveEntries) {
          const oldest = saves.keys().next();
          if (!oldest.done) saves.delete(oldest.value);
        }
        saves.set(key, {
          count: (live?.count ?? 0) + 1,
          reset: live?.reset ?? now + saveWindowMs,
        });
        return true;
      };

      quizzes.decorateRequest("quizUser", null);
      quizzes.addHook("onRequest", async (request, reply) => {
        const user = await currentUser(pool, request);
        if (!user) return reject(reply, 401, "Sign in to continue.");
        if (user.role === "Administrator")
          return reject(reply, 403, "Quizzes are available to students and instructors.");
        request.quizUser = user;
      });

      // ------------------------------------------------------------ instructor
      quizzes.register(async (instructor) => {
        instructor.addHook("onRequest", async (request, reply) => {
          if (request.quizUser?.role !== "Instructor")
            return reject(reply, 403, "This action is for the course instructor.");
        });

        instructor.get<{ Params: ActivityParams }>(
          "/:activityId/questions",
          { schema: { params: activityParams } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user);
              if (!quiz) return fail(404, unavailable);
              const questions = await db.query(
                `SELECT ${questionColumns} FROM lms.quiz_questions
                 WHERE activity_id = $1 ORDER BY position, id`,
                [quiz.id],
              );
              const attempts = await db.query(
                "SELECT 1 FROM lms.quiz_attempts WHERE activity_id = $1 LIMIT 1",
                [quiz.id],
              );
              const total = (questions.rows as { points: number; status: string }[])
                .filter((q) => q.status === "Active")
                .reduce((sum, q) => sum + Math.round(q.points * 100), 0);
              return {
                activity: publicQuiz(quiz),
                questions: questions.rows,
                has_attempts: !!attempts.rowCount,
                total_points: total / 100,
              };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result;
          },
        );

        instructor.post<{ Params: ActivityParams; Body: QuestionBody }>(
          "/:activityId/questions",
          { schema: { params: activityParams, body: createBody } },
          async (request, reply) => {
            const user = request.quizUser!;
            const body = request.body;
            const prompt = body.prompt!.trim();
            const choices = body.choices?.map((c) => c.trim());
            const answer = cleanAnswer(body.answer) ?? null;
            if (
              !prompt ||
              !twoDecimals(body.points!) ||
              !validShape(body.kind!, choices, answer) ||
              (choices && choices.some((c) => !c))
            )
              return reject(reply, 400, invalid);
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user, "UPDATE");
              if (!quiz) return fail(404, unavailable);
              const used = await db.query(
                "SELECT 1 FROM lms.quiz_attempts WHERE activity_id = $1 LIMIT 1",
                [quiz.id],
              );
              if (used.rowCount) return fail(409, locked);
              const count = await db.query<{ n: string; next: number }>(
                `SELECT count(*) AS n, coalesce(max(position), 0) + 1 AS next
                 FROM lms.quiz_questions WHERE activity_id = $1`,
                [quiz.id],
              );
              if (Number(count.rows[0]!.n) >= maxQuestions)
                return fail(422, `A quiz can have at most ${maxQuestions} questions.`);
              const { rows } = await db.query(
                `INSERT INTO lms.quiz_questions (activity_id, kind, prompt, choices, answer, points, position)
                 VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7) RETURNING ${questionColumns}`,
                [
                  quiz.id,
                  body.kind,
                  prompt,
                  choices ? JSON.stringify(choices) : null,
                  answer === null ? null : JSON.stringify(answer),
                  body.points,
                  count.rows[0]!.next,
                ],
              );
              return { row: rows[0] };
            });
            if (isFail(result)) return reject(reply, result.fail, result.error);
            return reply.code(201).send(result.row);
          },
        );

        instructor.patch<{ Params: QuestionParams; Body: QuestionBody }>(
          "/:activityId/questions/:questionId",
          { schema: { params: questionParams, body: patchBody } },
          async (request, reply) => {
            const user = request.quizUser!;
            const body = request.body;
            if (
              (body.prompt !== undefined && !body.prompt.trim()) ||
              (body.points !== undefined && !twoDecimals(body.points)) ||
              (body.choices !== undefined && body.choices.some((c) => !c.trim()))
            )
              return reject(reply, 400, invalid);
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user, "UPDATE");
              if (!quiz) return fail(404, unavailable);
              const found = await db.query<{
                kind: Kind;
                prompt: string;
                choices: string[] | null;
                answer: QuestionBody["answer"];
                points: number;
                status: "Active" | "Inactive";
              }>(
                `SELECT kind, prompt, choices, answer, points::float8 AS points, status
                 FROM lms.quiz_questions WHERE id = $1 AND activity_id = $2 FOR UPDATE`,
                [request.params.questionId, quiz.id],
              );
              const current = found.rows[0];
              if (!current) return fail(404, unavailable);
              const used = await db.query(
                "SELECT 1 FROM lms.quiz_attempts WHERE activity_id = $1 LIMIT 1",
                [quiz.id],
              );
              if (used.rowCount && Object.keys(body).some((key) => key !== "status"))
                return fail(409, locked);
              const choices =
                body.choices !== undefined
                  ? body.choices.map((c) => c.trim())
                  : (current.choices ?? undefined);
              const answer =
                body.answer !== undefined ? (cleanAnswer(body.answer) ?? null) : current.answer;
              if (body.choices !== undefined && current.kind !== "multiple_choice")
                return fail(400, invalid);
              if (!validShape(current.kind, choices, answer)) return fail(400, invalid);
              const { rows } = await db.query(
                `UPDATE lms.quiz_questions
                 SET prompt = $3, choices = $4::jsonb, answer = $5::jsonb, points = $6, status = $7,
                     updated_at = now()
                 WHERE id = $1 AND activity_id = $2 RETURNING ${questionColumns}`,
                [
                  request.params.questionId,
                  quiz.id,
                  body.prompt?.trim() ?? current.prompt,
                  choices ? JSON.stringify(choices) : null,
                  answer === null ? null : JSON.stringify(answer),
                  body.points ?? current.points,
                  body.status ?? current.status,
                ],
              );
              return { row: rows[0] };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result.row;
          },
        );

        instructor.put<{ Params: ActivityParams; Body: { ids: string[] } }>(
          "/:activityId/questions/order",
          { schema: { params: activityParams, body: orderBody } },
          async (request, reply) => {
            const user = request.quizUser!;
            const ids = request.body.ids.map((id) => id.toLowerCase());
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user, "UPDATE");
              if (!quiz) return fail(404, unavailable);
              const existing = await db.query<{ id: string }>(
                "SELECT id FROM lms.quiz_questions WHERE activity_id = $1 FOR UPDATE",
                [quiz.id],
              );
              const have = new Set(existing.rows.map((r) => r.id.toLowerCase()));
              if (have.size !== ids.length || !ids.every((id) => have.has(id)))
                return fail(400, "Provide every question of this quiz exactly once.");
              await db.query(
                `UPDATE lms.quiz_questions q SET position = v.pos, updated_at = now()
                 FROM unnest($1::uuid[], $2::int[]) AS v (id, pos)
                 WHERE q.id = v.id AND q.activity_id = $3`,
                [ids, ids.map((_, index) => index + 1), quiz.id],
              );
              return { ok: true };
            });
            return isFail(result)
              ? reject(reply, result.fail, result.error)
              : reply.code(204).send();
          },
        );

        instructor.get<{ Params: ActivityParams }>(
          "/:activityId/attempts",
          { schema: { params: activityParams } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user);
              if (!quiz) return fail(404, unavailable);
              const attempts = await db.query<{ id: string }>(
                `SELECT t.id, t.student_id, u.name AS student_name, t.attempt_no, t.started_at,
                   t.submitted_at, t.auto_score::float8 AS auto_score, t.needs_review
                 FROM lms.quiz_attempts t JOIN lms.users u ON u.id = t.student_id
                 WHERE t.activity_id = $1
                 ORDER BY u.name, t.student_id, t.attempt_no LIMIT 1000`,
                [quiz.id],
              );
              const answers = await db.query<{ attempt_id: string }>(
                `SELECT qa.attempt_id, qa.question_id, q.prompt, q.kind, q.choices, q.position,
                   qa.answer, qa.points_awarded::float8 AS points_awarded,
                   qa.max_points::float8 AS max_points, q.answer AS accepted_answer
                 FROM lms.quiz_answers qa
                 JOIN lms.quiz_attempts t ON t.id = qa.attempt_id
                 JOIN lms.quiz_questions q ON q.id = qa.question_id
                 WHERE t.activity_id = $1 ORDER BY q.position, q.id`,
                [quiz.id],
              );
              const byAttempt = new Map<string, unknown[]>();
              for (const row of answers.rows) {
                const list = byAttempt.get(row.attempt_id) ?? [];
                list.push(row);
                byAttempt.set(row.attempt_id, list);
              }
              return {
                activity: publicQuiz(quiz),
                attempts: attempts.rows.map((a) => ({ ...a, answers: byAttempt.get(a.id) ?? [] })),
              };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result;
          },
        );

        instructor.put<{
          Params: AttemptParams;
          Body: { answers: { question_id: string; points_awarded: number }[] };
        }>(
          "/attempts/:attemptId/review",
          { schema: { params: attemptParams, body: reviewBody } },
          async (request, reply) => {
            const user = request.quizUser!;
            const items = request.body.answers;
            const ids = new Set(items.map((i) => i.question_id.toLowerCase()));
            if (ids.size !== items.length || items.some((i) => !twoDecimals(i.points_awarded)))
              return reject(reply, 400, invalid);
            const result = await transaction(pool, async (db) => {
              const base = await db.query<{
                course_id: string;
                activity_id: string;
                student_id: string;
              }>("SELECT course_id, activity_id, student_id FROM lms.quiz_attempts WHERE id = $1", [
                request.params.attemptId,
              ]);
              const target = base.rows[0];
              if (!target || !(await availableCourse(db, target.course_id, user)))
                return fail(404, unavailable);
              const quiz = await quizById(db, target.activity_id);
              if (!quiz) return fail(404, unavailable);
              const attempt = await db.query<{ submitted_at: Date | null }>(
                "SELECT submitted_at FROM lms.quiz_attempts WHERE id = $1 FOR UPDATE",
                [request.params.attemptId],
              );
              if (!attempt.rows[0]?.submitted_at)
                return fail(409, "This attempt has not been submitted yet.");
              const current = await db.query<{ question_id: string; max_points: number }>(
                `SELECT question_id, max_points::float8 AS max_points FROM lms.quiz_answers
                 WHERE attempt_id = $1 FOR UPDATE`,
                [request.params.attemptId],
              );
              const max = new Map(
                current.rows.map((r) => [r.question_id.toLowerCase(), r.max_points]),
              );
              for (const item of items) {
                const limit = max.get(item.question_id.toLowerCase());
                if (limit === undefined || item.points_awarded < 0 || item.points_awarded > limit)
                  return fail(400, invalid);
              }
              await db.query(
                `UPDATE lms.quiz_answers qa SET points_awarded = v.p
                 FROM unnest($2::uuid[], $3::numeric[]) AS v (q, p)
                 WHERE qa.attempt_id = $1 AND qa.question_id = v.q`,
                [
                  request.params.attemptId,
                  items.map((i) => i.question_id),
                  items.map((i) => i.points_awarded),
                ],
              );
              await db.query(
                `UPDATE lms.quiz_attempts t SET
                   auto_score = s.total, needs_review = s.pending
                 FROM (SELECT coalesce(sum(points_awarded), 0) AS total,
                              coalesce(bool_or(points_awarded IS NULL), false) AS pending
                       FROM lms.quiz_answers WHERE attempt_id = $1) s
                 WHERE t.id = $1`,
                [request.params.attemptId],
              );
              const graded = await syncGrade(db, quiz, target.student_id, user.id);
              if (graded)
                await notifyUsers(db, [target.student_id], {
                  kind: "grade",
                  title: "Quiz reviewed",
                  body: quiz.title,
                  link: "/grades",
                  payload: { course_id: quiz.course_id, activity_id: quiz.id },
                });
              const { rows } = await db.query(
                `SELECT id, activity_id, student_id, attempt_no, started_at, submitted_at,
                   auto_score::float8 AS auto_score, needs_review
                 FROM lms.quiz_attempts WHERE id = $1`,
                [request.params.attemptId],
              );
              return { row: rows[0] };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result.row;
          },
        );
      });

      // --------------------------------------------------------------- student
      quizzes.register(async (student) => {
        student.addHook("onRequest", async (request, reply) => {
          if (request.quizUser?.role !== "Student")
            return reject(reply, 403, "This action is for enrolled students.");
        });

        student.get<{ Params: ActivityParams }>(
          "/:activityId",
          { schema: { params: activityParams } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user);
              if (!quiz) return fail(404, unavailable);
              await finalizeExpired(db, quiz, user.id);
              const attempts = await db.query<{ id: string; submitted_at: Date | null }>(
                `SELECT t.id, t.attempt_no, t.started_at, t.submitted_at,
                   t.auto_score::float8 AS score, t.needs_review, ${deadlineSql("a", "t")} AS deadline
                 FROM lms.quiz_attempts t JOIN lms.activities a ON a.id = t.activity_id
                 WHERE t.activity_id = $1 AND t.student_id = $2 ORDER BY t.attempt_no`,
                [quiz.id, user.id],
              );
              const totals = await db.query<{ n: string; total: number }>(
                `SELECT count(*) AS n, coalesce(sum(points), 0)::float8 AS total
                 FROM lms.quiz_questions WHERE activity_id = $1 AND status = 'Active'`,
                [quiz.id],
              );
              const grade = await db.query<{ grade: number }>(
                "SELECT grade::float8 AS grade FROM lms.grades WHERE student_id = $1 AND activity_id = $2",
                [user.id, quiz.id],
              );
              const open = attempts.rows.find((a) => a.submitted_at === null);
              const remaining = Math.max(0, quiz.attempts_allowed - attempts.rows.length);
              return {
                activity: publicQuiz(quiz),
                attempts: attempts.rows.map((a) => ({
                  ...a,
                  score: a.submitted_at ? (a as unknown as { score: number | null }).score : null,
                })),
                attempts_remaining: remaining,
                open_attempt_id: open?.id ?? null,
                can_start: !open && remaining > 0 && !quiz.closed && Number(totals.rows[0]!.n) > 0,
                closes_at: quiz.due_date,
                total_points: totals.rows[0]!.total,
                grade: grade.rows[0]?.grade ?? null,
                results_visible: resultsVisible(quiz),
              };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result;
          },
        );

        student.post<{ Params: ActivityParams }>(
          "/:activityId/attempts",
          { schema: { params: activityParams } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const quiz = await loadQuiz(db, request.params.activityId, user, "SHARE");
              if (!quiz) return fail(404, unavailable);
              await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
                `quiz-start:${user.id}:${quiz.id}`.toLowerCase(),
              ]);
              await finalizeExpired(db, quiz, user.id);
              const open = await db.query<{ id: string }>(
                `SELECT id FROM lms.quiz_attempts
                 WHERE activity_id = $1 AND student_id = $2 AND submitted_at IS NULL`,
                [quiz.id, user.id],
              );
              if (open.rows[0])
                return { status: 200, payload: await attemptPayload(db, open.rows[0].id) };
              const questions = await db.query(
                "SELECT 1 FROM lms.quiz_questions WHERE activity_id = $1 AND status = 'Active' LIMIT 1",
                [quiz.id],
              );
              if (!questions.rowCount) return fail(409, "This quiz has no questions yet.");
              if (quiz.closed) return fail(422, timeUp);
              const used = await db.query<{ n: string }>(
                "SELECT count(*) AS n FROM lms.quiz_attempts WHERE activity_id = $1 AND student_id = $2",
                [quiz.id, user.id],
              );
              const attemptNo = Number(used.rows[0]!.n) + 1;
              if (attemptNo > quiz.attempts_allowed) return fail(409, "No attempts remaining.");
              const created = await db.query<{ id: string }>(
                `INSERT INTO lms.quiz_attempts (activity_id, course_id, student_id, attempt_no)
                 VALUES ($1, $2, $3, $4) RETURNING id`,
                [quiz.id, quiz.course_id, user.id, attemptNo],
              );
              return { status: 201, payload: await attemptPayload(db, created.rows[0]!.id) };
            });
            if (isFail(result)) return reject(reply, result.fail, result.error);
            return reply.code(result.status).send(result.payload);
          },
        );

        student.get<{ Params: AttemptParams }>(
          "/attempts/:attemptId",
          { schema: { params: attemptParams } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const attempt = await ownAttempt(db, user, request.params.attemptId, true);
              if (!attempt || attempt.submitted_at) return fail(404, unavailable);
              if (attempt.expired) {
                const quiz = await quizById(db, attempt.activity_id);
                if (quiz) await finalizeAttempt(db, quiz, attempt.id, user.id);
                return fail(404, unavailable);
              }
              return { payload: await attemptPayload(db, attempt.id) };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result.payload;
          },
        );

        student.put<{ Params: AttemptParams; Body: { answers: AnswerInput[] } }>(
          "/attempts/:attemptId/answers",
          { schema: { params: attemptParams, body: answersBody } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const attempt = await ownAttempt(db, user, request.params.attemptId, true, true);
              if (!attempt || attempt.submitted_at) return fail(404, unavailable);
              if (!allowSave(`${user.id}:${attempt.id}`.toLowerCase()))
                return fail(429, "Too many saves. Wait a moment and try again.");
              if (attempt.expired) return fail(422, timeUp);
              const ok = await saveAnswers(
                db,
                attempt.id,
                attempt.activity_id,
                request.body.answers,
              );
              return ok ? { ok: true } : fail(400, invalid);
            });
            return isFail(result)
              ? reject(reply, result.fail, result.error)
              : reply.code(204).send();
          },
        );

        student.post<{ Params: AttemptParams; Body: { answers?: AnswerInput[] } }>(
          "/attempts/:attemptId/submit",
          { schema: { params: attemptParams, body: submitBody } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const attempt = await ownAttempt(db, user, request.params.attemptId, true, true);
              if (!attempt) return fail(404, unavailable);
              if (attempt.submitted_at) return fail(409, "This attempt was already submitted.");
              const quiz = await quizById(db, attempt.activity_id);
              if (!quiz) return fail(404, unavailable);
              // Late answers in this request are discarded; answers saved earlier still count.
              if (!attempt.late && request.body?.answers) {
                const ok = await saveAnswers(
                  db,
                  attempt.id,
                  attempt.activity_id,
                  request.body.answers,
                );
                if (!ok) return fail(400, invalid);
              }
              await finalizeAttempt(db, quiz, attempt.id, user.id);
              if (attempt.late) return { late: true as const };
              const { rows } = await db.query(
                `SELECT id, attempt_no, started_at, submitted_at, auto_score::float8 AS score, needs_review
                 FROM lms.quiz_attempts WHERE id = $1`,
                [attempt.id],
              );
              return { late: false as const, attempt: rows[0] };
            });
            if (isFail(result)) return reject(reply, result.fail, result.error);
            if (result.late) return reject(reply, 422, "Time is up.");
            return { attempt: result.attempt };
          },
        );

        student.get<{ Params: AttemptParams }>(
          "/attempts/:attemptId/result",
          { schema: { params: attemptParams } },
          async (request, reply) => {
            const user = request.quizUser!;
            const result = await transaction(pool, async (db) => {
              const attempt = await ownAttempt(db, user, request.params.attemptId, false);
              if (!attempt) return fail(404, unavailable);
              if (!attempt.submitted_at) return fail(409, "Submit this attempt to see its result.");
              const quiz = await quizById(db, attempt.activity_id);
              if (!quiz) return fail(404, unavailable);
              const summary = await db.query(
                `SELECT t.id, t.attempt_no, t.started_at, t.submitted_at,
                   t.auto_score::float8 AS score, t.needs_review,
                   coalesce((SELECT sum(max_points) FROM lms.quiz_answers WHERE attempt_id = t.id), 0)::float8
                     AS total_points
                 FROM lms.quiz_attempts t WHERE t.id = $1`,
                [attempt.id],
              );
              const revealed = resultsVisible(quiz);
              let questions: unknown[] | null = null;
              if (revealed) {
                const rows = await db.query(
                  `SELECT q.id, q.kind, q.prompt, q.choices, q.position, qa.answer AS given_answer,
                     qa.points_awarded::float8 AS points_awarded, qa.max_points::float8 AS max_points,
                     q.answer AS correct_answer
                   FROM lms.quiz_answers qa JOIN lms.quiz_questions q ON q.id = qa.question_id
                   WHERE qa.attempt_id = $1 ORDER BY q.position, q.id`,
                  [attempt.id],
                );
                questions = rows.rows;
              }
              return { attempt: summary.rows[0], answers_revealed: revealed, questions };
            });
            return isFail(result) ? reject(reply, result.fail, result.error) : result;
          },
        );
      });
    },
    { prefix: "/quizzes" },
  );
}
