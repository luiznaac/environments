import { describe, expect, it } from "vitest";
import { formatHealthStatus, formatIsoDate } from "./format.ts";

describe("formatHealthStatus", () => {
  it("formats a healthy result", () => {
    expect(formatHealthStatus(true)).toBe("healthy");
  });

  it("formats an unhealthy result", () => {
    expect(formatHealthStatus(false)).toBe("unhealthy");
  });
});

describe("formatIsoDate", () => {
  it("renders an ISO day in the Brazilian day-first order", () => {
    expect(formatIsoDate("2026-01-09")).toBe("09/01/2026");
  });

  it("passes a value that is not an ISO day through untouched", () => {
    expect(formatIsoDate("n/a")).toBe("n/a");
  });

  it("renders an empty value as empty", () => {
    expect(formatIsoDate("")).toBe("");
  });
});
