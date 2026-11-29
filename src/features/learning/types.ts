export type RecordStatus = "Active" | "Inactive";

export type LearningCourse = {
  id: string;
  course_code: string;
  course_name: string;
  instructor_name: string;
  description: string;
  status: RecordStatus;
  term_id?: string | null;
  term_name?: string | null;
};

export type SubmissionType = "text" | "file" | "both";

export type Activity = {
  id: string;
  course_id: string;
  title: string;
  description: string;
  due_date: string | null;
  max_points: number;
  material_url: string | null;
  created_at: string;
  status: RecordStatus;
  submission_type: SubmissionType;
  kind?: "assignment" | "quiz";
  time_limit_minutes?: number | null;
  attempts_allowed?: number;
  category_id?: string | null;
  category_name?: string | null;
};

export type SubmissionVersion = {
  version_no: number;
  submitted_at: string;
  has_file: boolean;
  file_name: string | null;
  return_comment: string | null;
};

export type Submission = {
  returned_at?: string | null;
  return_comment?: string | null;
  revision_due_at?: string | null;
  revision_count?: number;
  submission_id: string | null;
  submission_content: string | null;
  submitted_at: string | null;
  submission_status: "Submitted" | "Returned" | "Graded" | null;
  score: number | null;
  feedback: string | null;
  graded_at: string | null;
  file_name: string | null;
  file_size: number | null;
  file_type: string | null;
  has_file: boolean;
};

export type StudentActivity = Activity & Submission;
export type StudentLearning = { courses: LearningCourse[]; activities: StudentActivity[] };
export type InstructorCourse = LearningCourse & {
  enrolled: number;
  activity_count: number;
  review_count: number;
};
export type StaffSubmission = Submission & {
  activity_id: string;
  student_id: string;
  graded_by: string | null;
  versions?: SubmissionVersion[];
};
export type StaffCourse = {
  course: LearningCourse;
  roster: {
    student_id: string;
    student_name: string;
    enrollment_date: string;
    status: RecordStatus;
    student_status: RecordStatus;
  }[];
  activities: Activity[];
  submissions: StaffSubmission[];
};
