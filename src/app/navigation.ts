import {
  BarChart3,
  Bell,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  LayoutDashboard,
  Library,
  MessageCircle,
  NotebookPen,
  TrendingUp,
  UserCheck,
} from "lucide-react";
import type { Role } from "./api";

export type Page =
  | "dashboard"
  | "courses"
  | "course"
  | "materials"
  | "activities"
  | "calendar"
  | "grades"
  | "planner"
  | "discussions"
  | "notes"
  | "announcements"
  | "settings"
  | "help"
  | "attendance"
  | "analytics"
  | "gradebook"
  | "instructor"
  | "admin";
export const navItems = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "courses", label: "My Courses", icon: BookOpen },
  { id: "materials", label: "Learning Materials", icon: Library },
  { id: "activities", label: "Activities & Assessments", icon: ClipboardCheck },
  { id: "calendar", label: "Academic Calendar", icon: CalendarDays },
  { id: "grades", label: "My Grades", icon: BarChart3 },
  { id: "planner", label: "Study Planner", icon: CheckCircle2 },
  { id: "discussions", label: "Class Discussions", icon: MessageCircle },
  { id: "notes", label: "My Notes", icon: NotebookPen },
  { id: "attendance", label: "My Attendance", icon: UserCheck },
  { id: "announcements", label: "Announcements", icon: Bell },
] as const;
type StaffNavItem = {
  id: Page;
  label: string;
  icon: typeof LayoutDashboard;
  /** Section hint passed to the page; "courses" scrolls the instructor course list into view. */
  tab?: string;
};
export const staffNav: Record<"Instructor" | "Administrator", StaffNavItem[]> = {
  Instructor: [
    { id: "instructor", label: "Dashboard", icon: LayoutDashboard },
    { id: "instructor", label: "My Courses", icon: BookOpen, tab: "courses" },
    { id: "gradebook", label: "Gradebook", icon: BarChart3 },
    { id: "attendance", label: "Attendance", icon: UserCheck },
    { id: "analytics", label: "Analytics", icon: TrendingUp },
    { id: "announcements", label: "Announcements", icon: Bell },
    { id: "calendar", label: "Calendar", icon: CalendarDays },
    { id: "discussions", label: "Class Discussions", icon: MessageCircle },
    { id: "planner", label: "Study Planner", icon: CheckCircle2 },
    { id: "notes", label: "My Notes", icon: NotebookPen },
  ],
  Administrator: [
    { id: "admin", label: "Dashboard", icon: LayoutDashboard },
    { id: "analytics", label: "Analytics", icon: TrendingUp },
    { id: "discussions", label: "Class Discussions", icon: MessageCircle },
    { id: "announcements", label: "Announcements", icon: Bell },
  ],
};
export const titles: Record<Page, string> = {
  dashboard: "Dashboard",
  courses: "My Courses",
  course: "Course Details",
  materials: "Learning Materials",
  activities: "Activities & Assessments",
  calendar: "Academic Calendar",
  grades: "My Grades",
  planner: "Study Planner",
  discussions: "Class Discussions",
  notes: "My Notes",
  announcements: "Announcements",
  settings: "Settings",
  help: "Help & Support",
  attendance: "Attendance",
  analytics: "Course Analytics",
  gradebook: "Gradebook",
  instructor: "Instructor Dashboard",
  admin: "Administrator Dashboard",
};

export const workspace: Record<Role, Page> = {
  Administrator: "admin",
  Instructor: "instructor",
  Student: "dashboard",
};

const shared: Page[] = ["settings", "help", "announcements"];
export const rolePages: Record<Role, Page[]> = {
  Student: [
    "dashboard",
    "courses",
    "course",
    "materials",
    "activities",
    "calendar",
    "grades",
    "planner",
    "discussions",
    "notes",
    "attendance",
    ...shared,
  ],
  Instructor: [
    "instructor",
    "calendar",
    "discussions",
    "planner",
    "notes",
    "attendance",
    "analytics",
    "gradebook",
    ...shared,
  ],
  Administrator: ["admin", "analytics", "discussions", ...shared],
};

export function pageForRole(role: Role, page: Page) {
  return rolePages[role].includes(page) ? page : workspace[role];
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}
