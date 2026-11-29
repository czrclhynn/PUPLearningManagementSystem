export const attendanceStatuses = ["Present", "Late", "Absent", "Excused"] as const;
export type AttendanceStatus = (typeof attendanceStatuses)[number];

/** Today's date in the Philippines as YYYY-MM-DD. */
export const manilaToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());

/** Formats a 0-1 rate as a whole percentage, or a dash when there is no data. */
export const percent = (rate: string | number | null) =>
  rate === null ? "—" : `${Math.round(Number(rate) * 100)}%`;
