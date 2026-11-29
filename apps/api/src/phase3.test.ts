import type { Pool } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.js";

const apps: ReturnType<typeof createApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const id = "11111111-1111-4111-8111-111111111111";
const id2 = "22222222-2222-4222-8222-222222222222";
const id3 = "33333333-3333-4333-8333-333333333333";
const token = "a".repeat(64);
const cookie = `pup_session=${token}`;
const write = { "x-lms-request": "1" };
const signedIn = { ...write, cookie };

type Role = "Student" | "Instructor" | "Administrator";

/** A pool stub: the session lookup returns `role`, or nobody when `role` is null. */
function build(role: Role | null) {
  const query = vi.fn(async () => ({
    rows: role ? [{ id, name: "Test User", email: "t@example.test", role }] : [],
    rowCount: role ? 1 : 0,
  }));
  const connect = vi.fn(async () => {
    throw new Error("The database must not be reached.");
  });
  const app = createApp({ query, connect } as unknown as Pool);
  apps.push(app);
  return { app, query, connect };
}

type Method = "GET" | "POST" | "PUT" | "PATCH";
async function call(role: Role | null, method: Method, url: string, payload?: unknown) {
  const { app, connect } = build(role);
  const response = await app.inject({
    method,
    url,
    headers: signedIn,
    payload: payload === undefined ? undefined : (payload as object),
  });
  return { response, connect };
}

const gradebook = `/api/gradebook/courses/${id}`;
const learning = `/api/learning/courses/${id}`;
const quiz = `/api/quizzes/${id}`;

const category = { name: "Activities", weight_percent: 100 };
const grade = { student_id: id2, activity_id: id3, score: 10 };
const question = {
  kind: "multiple_choice",
  prompt: "Pick one",
  choices: ["a", "b"],
  answer: 0,
  points: 1,
};

// Every route this phase adds, with a body that would be valid for an instructor.
const staffReads: [Method, string][] = [
  ["GET", gradebook],
  ["GET", `${gradebook}/history`],
  ["GET", `${gradebook}/export.csv`],
];
const instructorWrites: [Method, string, unknown][] = [
  ["PUT", `${gradebook}/categories`, { categories: [category] }],
  ["PATCH", `${gradebook}/activities/${id2}`, { category_id: null }],
  ["PUT", `${gradebook}/grades`, grade],
  [
    "POST",
    `${learning}/activities/${id2}/submissions/${id3}/return`,
    {
      comment: "Please revise",
      revision_due_at: "2030-01-01T00:00:00Z",
    },
  ],
];
const quizInstructorRoutes: [Method, string, unknown][] = [
  ["GET", `${quiz}/questions`, undefined],
  ["POST", `${quiz}/questions`, question],
  ["PATCH", `${quiz}/questions/${id2}`, { points: 2 }],
  ["PUT", `${quiz}/questions/order`, { ids: [id2] }],
  ["GET", `${quiz}/attempts`, undefined],
  [
    "PUT",
    `/api/quizzes/attempts/${id2}/review`,
    { answers: [{ question_id: id3, points_awarded: 1 }] },
  ],
];
const quizStudentRoutes: [Method, string, unknown][] = [
  ["GET", quiz, undefined],
  ["POST", `${quiz}/attempts`, undefined],
  ["GET", `/api/quizzes/attempts/${id2}`, undefined],
  ["PUT", `/api/quizzes/attempts/${id2}/answers`, { answers: [{ question_id: id3, answer: 0 }] }],
  ["POST", `/api/quizzes/attempts/${id2}/submit`, {}],
  ["GET", `/api/quizzes/attempts/${id2}/result`, undefined],
];

describe("phase 3 routes without a session", () => {
  const unauthenticated: [Method, string, unknown][] = [
    ...staffReads.map(([m, u]): [Method, string, unknown] => [m as Method, u as string, undefined]),
    ...(instructorWrites as [Method, string, unknown][]),
    ["GET", "/api/gradebook/mine", undefined],
    ...(quizInstructorRoutes as [Method, string, unknown][]),
    ...(quizStudentRoutes as [Method, string, unknown][]),
  ];
  it.each(unauthenticated)("%s %s is 401", async (method, url, payload) => {
    const { response, connect } = await call(null, method, url, payload);
    expect(response.statusCode).toBe(401);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("gradebook role checks", () => {
  it.each(staffReads)("a student gets 403 on %s %s", async (method, url) => {
    const { response, connect } = await call("Student", method, url);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: "Staff access is required." });
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(instructorWrites)("a student gets 403 on %s %s", async (method, url, payload) => {
    const { response, connect } = await call("Student", method, url, payload);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(instructorWrites)("an administrator gets 403 on %s %s", async (method, url, payload) => {
    const { response, connect } = await call("Administrator", method, url, payload);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(["Instructor", "Administrator"] as const)(
    "%s cannot read the student grade summary (403)",
    async (role) => {
      const { response } = await call(role, "GET", "/api/gradebook/mine");
      expect(response.statusCode).toBe(403);
    },
  );

  it("rejects a malformed termId on /gradebook/mine with 400", async () => {
    const { response } = await call("Student", "GET", "/api/gradebook/mine?termId=nope");
    expect(response.statusCode).toBe(400);
  });

  it("writes without the verification header are 403", async () => {
    const { app, query } = build("Instructor");
    const response = await app.inject({
      method: "PUT",
      url: `${gradebook}/grades`,
      headers: { cookie },
      payload: grade,
    });
    expect(response.statusCode).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("quiz role checks", () => {
  it.each([...quizInstructorRoutes, ...quizStudentRoutes])(
    "an administrator gets 403 on %s %s",
    async (method, url, payload) => {
      const { response, connect } = await call("Administrator", method, url, payload);
      expect(response.statusCode).toBe(403);
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it.each(quizInstructorRoutes)("a student gets 403 on %s %s", async (method, url, payload) => {
    const { response, connect } = await call("Student", method, url, payload);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each(quizStudentRoutes)("an instructor gets 403 on %s %s", async (method, url, payload) => {
    const { response, connect } = await call("Instructor", method, url, payload);
    expect(response.statusCode).toBe(403);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("gradebook request validation", () => {
  const categories = (body: unknown) => call("Instructor", "PUT", `${gradebook}/categories`, body);

  it.each([
    ["no body fields", {}],
    ["an empty categories array", { categories: [] }],
    [
      "eleven categories",
      { categories: Array.from({ length: 11 }, (_, i) => ({ name: `C${i}`, weight_percent: 0 })) },
    ],
    ["a blank name", { categories: [{ name: "  ", weight_percent: 100 }] }],
    ["an oversize name", { categories: [{ name: "x".repeat(61), weight_percent: 100 }] }],
    ["a negative weight", { categories: [{ name: "A", weight_percent: -1 }] }],
    ["a weight above 100", { categories: [{ name: "A", weight_percent: 100.01 }] }],
    ["a string weight", { categories: [{ name: "A", weight_percent: "100" }] }],
    ["a missing weight", { categories: [{ name: "A" }] }],
    ["a bad category uuid", { categories: [{ id: "nope", name: "A", weight_percent: 100 }] }],
    ["an extra category field", { categories: [{ ...category, extra: 1 }] }],
    ["an extra body field", { categories: [category], extra: 1 }],
  ])("PUT categories rejects %s with 400", async (_name, body) => {
    const { response, connect } = await categories(body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("PUT categories rejects a bad course uuid with 400", async () => {
    const { response } = await call("Instructor", "PUT", "/api/gradebook/courses/nope/categories", {
      categories: [category],
    });
    expect(response.statusCode).toBe(400);
  });

  it.each([
    [
      "a weight with three decimals",
      [
        { name: "A", weight_percent: 99.999 },
        { name: "B", weight_percent: 0.001 },
      ],
      "two decimal",
    ],
    [
      "weights that total 99",
      [
        { name: "A", weight_percent: 50 },
        { name: "B", weight_percent: 49 },
      ],
      "100%",
    ],
    [
      "weights that total 101",
      [
        { name: "A", weight_percent: 50 },
        { name: "B", weight_percent: 51 },
      ],
      "100%",
    ],
    [
      "duplicate names ignoring case",
      [
        { name: "Quiz", weight_percent: 50 },
        { name: "quiz", weight_percent: 50 },
      ],
      "different",
    ],
    [
      "a category listed twice",
      [
        { id, name: "A", weight_percent: 50 },
        { id, name: "B", weight_percent: 50 },
      ],
      "once",
    ],
  ])("PUT categories rejects %s with 422 before the database", async (_name, list, hint) => {
    const { response, connect } = await categories({ categories: list });
    expect(response.statusCode).toBe(422);
    expect(response.json().error).toContain(hint);
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing student_id", { activity_id: id3, score: 1 }],
    ["a missing activity_id", { student_id: id2, score: 1 }],
    ["a missing score", { student_id: id2, activity_id: id3 }],
    ["a bad student uuid", { ...grade, student_id: "nope" }],
    ["a bad activity uuid", { ...grade, activity_id: "nope" }],
    ["a negative score", { ...grade, score: -0.01 }],
    ["a score above 99999.99", { ...grade, score: 100000 }],
    ["a string score", { ...grade, score: "10" }],
    ["an oversize feedback", { ...grade, feedback: "x".repeat(5001) }],
    ["a numeric feedback", { ...grade, feedback: 5 }],
    ["an extra field", { ...grade, instructor_id: id }],
  ])("PUT grades rejects %s with 400", async (_name, body) => {
    const { response, connect } = await call("Instructor", "PUT", `${gradebook}/grades`, body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("PUT grades accepts a null score at the schema level (reaches the database)", async () => {
    const { response, connect } = await call("Instructor", "PUT", `${gradebook}/grades`, {
      ...grade,
      score: null,
    });
    expect(response.statusCode).not.toBe(400);
    expect(connect).toHaveBeenCalled();
  });

  it.each([
    ["a missing category_id", {}],
    ["a bad category uuid", { category_id: "nope" }],
    ["an extra field", { category_id: null, name: "x" }],
  ])("PATCH activity category rejects %s with 400", async (_name, body) => {
    const { response } = await call("Instructor", "PATCH", `${gradebook}/activities/${id2}`, body);
    expect(response.statusCode).toBe(400);
  });

  it("PATCH activity category rejects a bad activity uuid with 400", async () => {
    const { response } = await call("Instructor", "PATCH", `${gradebook}/activities/nope`, {
      category_id: null,
    });
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["GET", "/api/gradebook/courses/nope"],
    ["GET", "/api/gradebook/courses/nope/export.csv"],
    ["GET", `${gradebook}/history?student_id=nope`],
    ["GET", `${gradebook}/history?activity_id=nope`],
  ])("%s %s rejects a bad uuid with 400", async (method, url) => {
    const { response } = await call("Instructor", method as Method, url);
    expect(response.statusCode).toBe(400);
  });
});

describe("return for revision validation", () => {
  const url = `${learning}/activities/${id2}/submissions/${id3}/return`;
  const valid = { comment: "Please cite sources.", revision_due_at: "2030-01-01T00:00:00Z" };

  it.each([
    ["a missing comment", { revision_due_at: valid.revision_due_at }],
    ["a missing due date", { comment: valid.comment }],
    ["an empty comment", { ...valid, comment: "" }],
    ["a whitespace comment", { ...valid, comment: "  \n " }],
    ["an oversize comment", { ...valid, comment: "x".repeat(2001) }],
    ["a naive datetime without an offset", { ...valid, revision_due_at: "2030-01-01T10:00:00" }],
    ["a date-only value", { ...valid, revision_due_at: "2030-01-01" }],
    ["a numeric due date", { ...valid, revision_due_at: 1893456000000 }],
    ["an extra field", { ...valid, score: 0 }],
  ])("rejects %s with 400", async (_name, body) => {
    const { response, connect } = await call("Instructor", "POST", url, body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects a bad submission uuid with 400", async () => {
    const { response } = await call(
      "Instructor",
      "POST",
      `${learning}/activities/${id2}/submissions/nope/return`,
      valid,
    );
    expect(response.statusCode).toBe(400);
  });

  it("rejects a past revision deadline with 422 before the database", async () => {
    const { response, connect } = await call("Instructor", "POST", url, {
      ...valid,
      revision_due_at: "2020-01-01T00:00:00Z",
    });
    expect(response.statusCode).toBe(422);
    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects a deadline more than 60 days away with 422 before the database", async () => {
    const far = new Date(Date.now() + 61 * 86400000).toISOString();
    const { response, connect } = await call("Instructor", "POST", url, {
      ...valid,
      revision_due_at: far,
    });
    expect(response.statusCode).toBe(422);
    expect(connect).not.toHaveBeenCalled();
  });

  it("a student cannot return a submission (403)", async () => {
    const { response } = await call("Student", "POST", url, valid);
    expect(response.statusCode).toBe(403);
  });
});

describe("activity kind and category validation", () => {
  const url = `${learning}/activities`;
  const valid = {
    title: "Quiz 1",
    description: "Answer everything.",
    due_date: "2030-01-01T00:00:00+08:00",
    max_points: 10,
  };

  it.each([
    ["an unknown kind", { ...valid, kind: "exam" }],
    ["zero attempts", { ...valid, kind: "quiz", attempts_allowed: 0 }],
    ["eleven attempts", { ...valid, kind: "quiz", attempts_allowed: 11 }],
    ["a zero time limit", { ...valid, kind: "quiz", time_limit_minutes: 0 }],
    ["a 601 minute time limit", { ...valid, kind: "quiz", time_limit_minutes: 601 }],
    ["a fractional time limit", { ...valid, kind: "quiz", time_limit_minutes: 1.5 }],
    ["a bad category uuid", { ...valid, category_id: "nope" }],
    ["zero max points", { ...valid, max_points: 0 }],
    ["an extra field", { ...valid, weight: 1 }],
  ])("POST activity rejects %s with 400", async (_name, body) => {
    const { response, connect } = await call("Instructor", "POST", url, body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("quiz question validation", () => {
  const post = (body: unknown) => call("Instructor", "POST", `${quiz}/questions`, body);
  const choices = (n: number) => Array.from({ length: n }, (_, i) => `Choice ${i + 1}`);

  it.each([
    ["a multiple choice question with one choice", { ...question, choices: ["only"] }],
    ["a multiple choice question with eleven choices", { ...question, choices: choices(11) }],
    ["a blank choice", { ...question, choices: ["a", "  "] }],
    ["a correct index outside the choices", { ...question, answer: 2 }],
    ["a negative correct index", { ...question, answer: -1 }],
    ["a boolean answer on multiple choice", { ...question, answer: true }],
    [
      "multiple choice without choices",
      { kind: "multiple_choice", prompt: "p", answer: 0, points: 1 },
    ],
    [
      "true/false with a string answer",
      { kind: "true_false", prompt: "p", answer: "true", points: 1 },
    ],
    [
      "true/false with an integer answer",
      { kind: "true_false", prompt: "p", answer: 1, points: 1 },
    ],
    ["true/false with a null answer", { kind: "true_false", prompt: "p", answer: null, points: 1 }],
    [
      "true/false with choices",
      { kind: "true_false", prompt: "p", answer: true, choices: ["a", "b"], points: 1 },
    ],
    [
      "short answer with a boolean answer",
      { kind: "short_answer", prompt: "p", answer: true, points: 1 },
    ],
    [
      "short answer with an empty accepted list",
      { kind: "short_answer", prompt: "p", answer: [], points: 1 },
    ],
    [
      "short answer with a blank accepted answer",
      { kind: "short_answer", prompt: "p", answer: ["  "], points: 1 },
    ],
    [
      "short answer with choices",
      { kind: "short_answer", prompt: "p", answer: null, choices: ["a", "b"], points: 1 },
    ],
    ["zero points", { ...question, points: 0 }],
    ["negative points", { ...question, points: -1 }],
    ["points above 1000", { ...question, points: 1000.01 }],
    ["points with three decimals", { ...question, points: 1.005 }],
    ["string points", { ...question, points: "1" }],
    ["a blank prompt", { ...question, prompt: "   " }],
    ["an oversize prompt", { ...question, prompt: "x".repeat(2001) }],
    ["an unknown kind", { ...question, kind: "essay" }],
    ["a missing kind", { prompt: "p", choices: ["a", "b"], answer: 0, points: 1 }],
    ["a missing answer", { kind: "true_false", prompt: "p", points: 1 }],
    ["an extra field", { ...question, status: "Active" }],
  ])("POST question rejects %s with 400", async (_name, body) => {
    const { response, connect } = await post(body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("POST question rejects a bad activity uuid with 400", async () => {
    const { response } = await call("Instructor", "POST", "/api/quizzes/nope/questions", question);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["true/false", { kind: "true_false", prompt: "p", answer: false, points: 1 }],
    [
      "short answer with accepted answers",
      { kind: "short_answer", prompt: "p", answer: ["x"], points: 0.5 },
    ],
    [
      "manually graded short answer",
      { kind: "short_answer", prompt: "p", answer: null, points: 2 },
    ],
    ["multiple choice with ten choices", { ...question, choices: choices(10), answer: 9 }],
  ])("POST question accepts a valid %s (reaches the database)", async (_name, body) => {
    const { response, connect } = await post(body);
    expect(response.statusCode).not.toBe(400);
    expect(connect).toHaveBeenCalled();
  });

  it.each([
    ["an empty body", {}],
    ["a bad status", { status: "Deleted" }],
    ["zero points", { points: 0 }],
    ["one choice", { choices: ["only"] }],
    ["a kind change", { kind: "true_false" }],
    ["a blank prompt", { prompt: "  " }],
    ["points with three decimals", { points: 1.234 }],
  ])("PATCH question rejects %s with 400", async (_name, body) => {
    const { response } = await call("Instructor", "PATCH", `${quiz}/questions/${id2}`, body);
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["an empty list", { ids: [] }],
    ["duplicate ids", { ids: [id2, id2] }],
    ["a bad uuid", { ids: ["nope"] }],
    ["an extra field", { ids: [id2], extra: 1 }],
  ])("PUT question order rejects %s with 400", async (_name, body) => {
    const { response } = await call("Instructor", "PUT", `${quiz}/questions/order`, body);
    expect(response.statusCode).toBe(400);
  });
});

describe("quiz review and answer validation", () => {
  const review = (body: unknown) =>
    call("Instructor", "PUT", `/api/quizzes/attempts/${id2}/review`, body);
  const answers = (body: unknown) =>
    call("Student", "PUT", `/api/quizzes/attempts/${id2}/answers`, body);

  it.each([
    ["an empty list", { answers: [] }],
    ["negative points", { answers: [{ question_id: id3, points_awarded: -1 }] }],
    ["points above 1000", { answers: [{ question_id: id3, points_awarded: 1001 }] }],
    ["a bad question uuid", { answers: [{ question_id: "nope", points_awarded: 1 }] }],
    ["a missing points_awarded", { answers: [{ question_id: id3 }] }],
    ["an extra field", { answers: [{ question_id: id3, points_awarded: 1, note: "x" }] }],
    ["points with three decimals", { answers: [{ question_id: id3, points_awarded: 0.125 }] }],
    [
      "the same question twice",
      {
        answers: [
          { question_id: id3, points_awarded: 1 },
          { question_id: id3, points_awarded: 2 },
        ],
      },
    ],
  ])("PUT review rejects %s with 400", async (_name, body) => {
    const { response, connect } = await review(body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("PUT review rejects a bad attempt uuid with 400", async () => {
    const { response } = await call("Instructor", "PUT", "/api/quizzes/attempts/nope/review", {
      answers: [{ question_id: id3, points_awarded: 1 }],
    });
    expect(response.statusCode).toBe(400);
  });

  it.each([
    ["an empty list", { answers: [] }],
    ["a null answer", { answers: [{ question_id: id3, answer: null }] }],
    ["an object answer", { answers: [{ question_id: id3, answer: { a: 1 } }] }],
    ["an array answer", { answers: [{ question_id: id3, answer: ["x"] }] }],
    ["an oversize text answer", { answers: [{ question_id: id3, answer: "x".repeat(1001) }] }],
    ["a bad question uuid", { answers: [{ question_id: "nope", answer: 0 }] }],
    ["a missing answer", { answers: [{ question_id: id3 }] }],
    ["a missing answers field", {}],
    ["an extra field", { answers: [{ question_id: id3, answer: 0 }], final: true }],
  ])("PUT answers rejects %s with 400", async (_name, body) => {
    const { response, connect } = await answers(body);
    expect(response.statusCode).toBe(400);
    expect(connect).not.toHaveBeenCalled();
  });

  it("POST submit rejects an empty answers list and extra fields with 400", async () => {
    const empty = await call("Student", "POST", `/api/quizzes/attempts/${id2}/submit`, {
      answers: [],
    });
    expect(empty.response.statusCode).toBe(400);
    const extra = await call("Student", "POST", `/api/quizzes/attempts/${id2}/submit`, {
      score: 10,
    });
    expect(extra.response.statusCode).toBe(400);
  });

  it.each([
    ["GET", "/api/quizzes/nope"],
    ["POST", "/api/quizzes/nope/attempts"],
    ["GET", "/api/quizzes/attempts/nope"],
    ["GET", "/api/quizzes/attempts/nope/result"],
  ])("student %s %s rejects a bad uuid with 400", async (method, url) => {
    const { response } = await call("Student", method as Method, url);
    expect(response.statusCode).toBe(400);
  });
});
