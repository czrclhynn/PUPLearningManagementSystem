import { describe, expect, it } from "vitest";
import { parseCsv } from "./csv.js";

describe("parseCsv basics", () => {
  it("parses a header and rows", () => {
    expect(parseCsv("name,email\nAna,ana@example.test\nBen,ben@example.test")).toEqual([
      ["name", "email"],
      ["Ana", "ana@example.test"],
      ["Ben", "ben@example.test"],
    ]);
  });

  it("returns no rows for empty input", () => {
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("\n\n")).toEqual([]);
    expect(parseCsv("\r\n\r\n")).toEqual([]);
  });

  it("does not add a row for a trailing newline", () => {
    expect(parseCsv("a,b\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv("a,b\r\n1,2\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps the last row when there is no trailing newline", () => {
    expect(parseCsv("a\nb")).toEqual([["a"], ["b"]]);
  });

  it("keeps empty fields, including a trailing comma", () => {
    expect(parseCsv("a,,c\n,,\nx,y,")).toEqual([
      ["a", "", "c"],
      ["", "", ""],
      ["x", "y", ""],
    ]);
  });

  it("preserves surrounding spaces inside unquoted fields", () => {
    expect(parseCsv(" a , b ")).toEqual([[" a ", " b "]]);
  });

  it("keeps non-ASCII text intact", () => {
    expect(parseCsv("Peña,Muñoz\n日本,ñ")).toEqual([
      ["Peña", "Muñoz"],
      ["日本", "ñ"],
    ]);
  });
});

describe("parseCsv quoting", () => {
  it("handles embedded commas", () => {
    expect(parseCsv('"Dela Cruz, Juan",juan@example.test')).toEqual([
      ["Dela Cruz, Juan", "juan@example.test"],
    ]);
  });

  it("handles doubled quotes", () => {
    expect(parseCsv('"say ""hi""",x')).toEqual([['say "hi"', "x"]]);
    expect(parseCsv('""""')).toEqual([['"']]);
  });

  it("handles embedded newlines of every kind and keeps them verbatim", () => {
    expect(parseCsv('"line1\nline2",b')).toEqual([["line1\nline2", "b"]]);
    expect(parseCsv('"line1\r\nline2",b')).toEqual([["line1\r\nline2", "b"]]);
    expect(parseCsv('"a\rb",c')).toEqual([["a\rb", "c"]]);
  });

  it("handles an empty quoted field between others", () => {
    expect(parseCsv('a,"",c')).toEqual([["a", "", "c"]]);
  });

  it("handles a quoted field at the end of input and at the end of a line", () => {
    expect(parseCsv('a,"b"')).toEqual([["a", "b"]]);
    expect(parseCsv('"a","b"\n"c","d"')).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("treats a comma inside quotes as data, not a separator", () => {
    expect(parseCsv('"a,b,c"')).toEqual([["a,b,c"]]);
  });
});

describe("parseCsv line endings, BOM and blank lines", () => {
  it("splits on CRLF, LF and a lone CR", () => {
    expect(parseCsv("a\r\nb\nc\rd")).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });

  it("does not create an empty row for the LF of a CRLF pair", () => {
    expect(parseCsv("a,b\r\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("strips a leading byte order mark", () => {
    expect(parseCsv("﻿name,email\nAna,a@example.test")).toEqual([
      ["name", "email"],
      ["Ana", "a@example.test"],
    ]);
    expect(parseCsv("﻿")).toEqual([]);
  });

  it("does not strip a byte order mark that is not at the start", () => {
    expect(parseCsv("a\n﻿b")).toEqual([["a"], ["﻿b"]]);
  });

  it("strips the BOM so a quoted first header still parses", () => {
    expect(parseCsv('﻿"name",email')).toEqual([["name", "email"]]);
  });

  it("skips blank lines anywhere", () => {
    expect(parseCsv("\n\na\n\n\nb\r\n\r\nc\n\n")).toEqual([["a"], ["b"], ["c"]]);
  });

  it("does not skip a line that holds only separators", () => {
    expect(parseCsv("a,b\n,\nc,d")).toEqual([
      ["a", "b"],
      ["", ""],
      ["c", "d"],
    ]);
  });

  it("does not skip a whitespace-only line (it is data)", () => {
    expect(parseCsv("a\n \nb")).toEqual([["a"], [" "], ["b"]]);
  });
});

describe("parseCsv ragged rows", () => {
  it("returns rows with differing column counts untouched", () => {
    expect(parseCsv("a,b,c\n1,2\n3,4,5,6\n7")).toEqual([
      ["a", "b", "c"],
      ["1", "2"],
      ["3", "4", "5", "6"],
      ["7"],
    ]);
  });
});

describe("parseCsv malformed input returns null", () => {
  it.each([
    ["an unterminated quote", '"abc'],
    ["an unterminated quote after a comma", 'a,"b'],
    ["an unterminated quote that swallowed later rows", '"a\nb\nc'],
    ["a quote inside an unquoted field", 'ab"c'],
    ["a quote after unquoted text", 'a,b"c,d'],
    ["text after a closing quote", '"a"b'],
    ["a space after a closing quote", '"a" ,b'],
    ["a quote right after a closed quoted field", '"a""'],
  ])("%s", (_name, text) => {
    expect(parseCsv(text)).toBeNull();
  });
});
