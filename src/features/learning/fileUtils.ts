import type { SubmissionType } from "./types";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const FILE_ACCEPT = ".pdf,.docx,.zip,.png,.jpg,.jpeg,.gif,.webp";

const byExtension: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  zip: "application/zip",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const allowedTypes = new Set([...Object.values(byExtension), "application/x-zip-compressed"]);

export const submissionLabels: Record<SubmissionType, string> = {
  text: "Text response",
  file: "File upload",
  both: "Text and file",
};

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Returns the MIME type to use, or an error message. */
export function checkFile(file: File): { type: string } | { error: string } {
  if (file.size === 0) return { error: "The selected file is empty." };
  if (file.size > MAX_FILE_BYTES) return { error: "File is too large. The limit is 20 MB." };
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = file.type || byExtension[extension] || "";
  if (!allowedTypes.has(type))
    return { error: "Unsupported file type. Use PDF, DOCX, ZIP, PNG, JPEG, GIF or WebP." };
  return { type };
}

export function uploadToUrl(
  url: string,
  file: File,
  type: string,
  onProgress: (percent: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", type);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error("The file upload failed. Try again."));
    request.onerror = () => reject(new Error("The file upload failed. Check your connection."));
    request.send(file);
  });
}
