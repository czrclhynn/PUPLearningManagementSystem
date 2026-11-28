import { describe, expect, it } from "vitest";
import { checkFile, formatBytes, MAX_FILE_BYTES, submissionLabels } from "./fileUtils";

function file(name: string, type: string, size = 10) {
  const result = new File([new Uint8Array(Math.min(size, 10))], name, { type });
  if (size !== 10) Object.defineProperty(result, "size", { value: size });
  return result;
}

describe("formatBytes", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1.0 KB"],
    [1536, "1.5 KB"],
    [1024 * 1024 - 1, "1024.0 KB"],
    [1024 * 1024, "1.0 MB"],
    [20 * 1024 * 1024, "20.0 MB"],
  ])("formats %i as %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe("checkFile", () => {
  it("accepts a PDF with its reported type", () => {
    expect(checkFile(file("a.pdf", "application/pdf"))).toEqual({ type: "application/pdf" });
  });

  it("falls back to the extension when the browser reports no type", () => {
    expect(checkFile(file("report.PDF", ""))).toEqual({ type: "application/pdf" });
    expect(checkFile(file("photo.jpg", ""))).toEqual({ type: "image/jpeg" });
    expect(checkFile(file("photo.jpeg", ""))).toEqual({ type: "image/jpeg" });
    expect(checkFile(file("bundle.zip", ""))).toEqual({ type: "application/zip" });
    expect(checkFile(file("essay.docx", ""))).toEqual({
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
  });

  it("accepts the Windows zip type", () => {
    expect(checkFile(file("a.zip", "application/x-zip-compressed"))).toEqual({
      type: "application/x-zip-compressed",
    });
  });

  it("rejects an unknown extension with no type", () => {
    expect(checkFile(file("virus.exe", ""))).toHaveProperty("error");
    expect(checkFile(file("noextension", ""))).toHaveProperty("error");
  });

  it("rejects a disallowed reported type even with an allowed extension", () => {
    expect(checkFile(file("a.pdf", "application/x-msdownload"))).toHaveProperty("error");
    expect(checkFile(file("a.png", "text/html"))).toHaveProperty("error");
  });

  it("rejects an empty file", () => {
    expect(checkFile(file("a.pdf", "application/pdf", 0))).toEqual({
      error: "The selected file is empty.",
    });
  });

  it("allows exactly 20 MB and rejects one byte more", () => {
    expect(MAX_FILE_BYTES).toBe(20971520);
    expect(checkFile(file("a.pdf", "application/pdf", MAX_FILE_BYTES))).toEqual({
      type: "application/pdf",
    });
    expect(checkFile(file("a.pdf", "application/pdf", MAX_FILE_BYTES + 1))).toEqual({
      error: "File is too large. The limit is 20 MB.",
    });
  });
});

describe("submissionLabels", () => {
  it("names each submission type", () => {
    expect(submissionLabels).toEqual({
      text: "Text response",
      file: "File upload",
      both: "Text and file",
    });
  });
});
