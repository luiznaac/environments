import { describe, expect, it } from "vitest";
import { isIsoDay, parseDateInput } from "./dates.ts";

describe("isIsoDay", () => {
  it("accepts a zero-padded ISO calendar day", () => {
    expect(isIsoDay("2026-01-09")).toBe(true);
  });

  it("rejects an unpadded ISO-shaped value", () => {
    expect(isIsoDay("2026-1-9")).toBe(false);
  });

  it("rejects the day-first display order", () => {
    expect(isIsoDay("09/01/2026")).toBe(false);
  });

  it("rejects an empty value", () => {
    expect(isIsoDay("")).toBe(false);
  });
});

describe("parseDateInput", () => {
  it("turns a day-first Brazilian entry into the canonical ISO day", () => {
    expect(parseDateInput("31/12/2026")).toBe("2026-12-31");
  });

  it("accepts a single-digit day and month", () => {
    expect(parseDateInput("1/2/2026")).toBe("2026-02-01");
  });

  it("passes a valid ISO day through unchanged", () => {
    expect(parseDateInput("2026-12-31")).toBe("2026-12-31");
  });

  it("rejects an impossible calendar day", () => {
    expect(parseDateInput("31/02/2026")).toBeNull();
  });

  it("treats a blank entry as the cleared value", () => {
    expect(parseDateInput("   ")).toBe("");
  });

  it("rejects text that is not a date", () => {
    expect(parseDateInput("not a date")).toBeNull();
  });
});
