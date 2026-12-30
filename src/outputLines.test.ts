import { describe, expect, it } from "vitest";
import { appendOutputLine, MAX_OUTPUT_LINES } from "./outputLines";
import type { OutputLine } from "./types";

describe("appendOutputLine", () => {
  it("añade líneas conservando el orden", () => {
    const lines: OutputLine[] = [];
    const first = appendOutputLine(lines, { stream: "stdout", line: "uno" });
    const second = appendOutputLine(first, { stream: "stderr", line: "dos" });
    expect(second.map((line) => line.line)).toEqual(["uno", "dos"]);
    expect(lines).toEqual([]);
  });

  it("recorta las líneas más antiguas al superar el tope", () => {
    let lines: OutputLine[] = [];
    for (let index = 0; index < MAX_OUTPUT_LINES + 10; index += 1) {
      lines = appendOutputLine(lines, { stream: "stdout", line: `l${index}` });
    }
    expect(lines).toHaveLength(MAX_OUTPUT_LINES);
    expect(lines[0].line).toBe("l10");
    expect(lines[lines.length - 1].line).toBe(`l${MAX_OUTPUT_LINES + 9}`);
  });
});
