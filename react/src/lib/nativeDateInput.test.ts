import { describe, expect, it } from "vitest";
import { findNativeDateInputs } from "./nativeDateInput.ts";

describe("findNativeDateInputs", () => {
  it("flags a double-quoted native date input", () => {
    expect(findNativeDateInputs('<input type="date" value={day} />')).toHaveLength(1);
  });

  it("flags a single-quoted native date input", () => {
    expect(findNativeDateInputs("<input type='date' value={day} />")).toHaveLength(1);
  });

  it("allows a datetime-local input", () => {
    expect(findNativeDateInputs('<input type="datetime-local" />')).toHaveLength(0);
  });

  it("allows a text input", () => {
    expect(findNativeDateInputs('<input type="text" />')).toHaveLength(0);
  });

  it("ignores a mention inside a line comment", () => {
    expect(
      findNativeDateInputs('// never use <input type="date"> here\nconst x = 1;'),
    ).toHaveLength(0);
  });

  it("ignores a mention inside a block comment", () => {
    expect(findNativeDateInputs('/* <input type="date"> */\nconst x = 1;')).toHaveLength(0);
  });
});
