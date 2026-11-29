export type QuestionKind = "multiple_choice" | "true_false" | "short_answer";

/** Numeric values may arrive as strings from the API. */
export type Num = number | string;

export type QuizActivity = {
  id: string;
  course_id: string;
  title: string;
  max_points: Num;
  time_limit_minutes: number | null;
  attempts_allowed: number | null;
  due_date: string | null;
};

export type BuilderQuestion = {
  id: string;
  kind: QuestionKind;
  prompt: string;
  choices: string[] | null;
  answer: number | boolean | string[] | null;
  points: Num;
  position: number;
  status: "Active" | "Inactive";
};

export type BuilderData = {
  activity: QuizActivity;
  questions: BuilderQuestion[];
  has_attempts: boolean;
  total_points: Num;
};

export type ReviewAnswer = {
  question_id: string;
  prompt: string;
  kind: QuestionKind;
  answer: unknown;
  points_awarded: Num | null;
  max_points: Num;
  accepted: string[] | null;
};

export type StaffAttempt = {
  id: string;
  student_name: string;
  attempt_no: number;
  started_at: string;
  submitted_at: string | null;
  auto_score: Num | null;
  needs_review: boolean;
  answers: ReviewAnswer[];
};

export type StudentAttemptRow = {
  id: string;
  attempt_no: number;
  started_at: string;
  submitted_at: string | null;
  score: Num | null;
  needs_review: boolean;
  deadline: string | null;
};

export type QuizOverview = {
  activity: QuizActivity;
  attempts: StudentAttemptRow[];
  attempts_remaining: number | null;
  open_attempt_id: string | null;
  can_start: boolean;
  closes_at: string | null;
  total_points: Num;
  grade: Num | null;
  results_visible: boolean;
};

export type TakerQuestion = {
  id: string;
  kind: QuestionKind;
  prompt: string;
  choices: string[] | null;
  points: Num;
  position: number;
};

export type AttemptStart = {
  attempt: { id: string; attempt_no: number; started_at: string; deadline: string | null };
  questions: TakerQuestion[];
  saved_answers: Record<string, unknown>;
};

export type QuizAnswer = number | boolean | string;

export type QuizResult = {
  score?: Num | null;
  total_points?: Num;
  needs_review?: boolean;
  grade?: Num | null;
  questions?: (TakerQuestion & {
    answer?: unknown;
    correct_answer?: unknown;
    points_awarded?: Num | null;
    correct?: boolean | null;
  })[];
} | null;

/** Shape returned by GET /quizzes/attempts/:id/result. */
export type ResultResponse = {
  attempt?: { score?: Num | null; total_points?: Num; needs_review?: boolean };
  answers_revealed?: boolean;
  questions?:
    | (TakerQuestion & {
        given_answer?: unknown;
        correct_answer?: unknown;
        points_awarded?: Num | null;
        max_points?: Num;
      })[]
    | null;
};

/** Maps the API's nested result into the flat QuizResult the result view renders. */
export function toQuizResult(response: ResultResponse | null | undefined): QuizResult {
  if (!response?.attempt) return null;
  return {
    score: response.attempt.score ?? null,
    total_points: response.attempt.total_points,
    needs_review: response.attempt.needs_review,
    questions: (response.questions ?? []).map((item) => ({
      ...item,
      answer: item.given_answer,
      points: (item.max_points ?? item.points) as TakerQuestion["points"],
    })),
  };
}

export const num = (value: Num | null | undefined) =>
  value === null || value === undefined ? 0 : Number(value);

/** True when the activity is a quiz (field supplied by the activities API). */
export const isQuiz = (activity: object) => (activity as { kind?: string }).kind === "quiz";
