import { describe, expect, it } from "vitest";
import { ApiError } from "../../src/web/api.js";
import { resourceView, startRequest } from "../../src/web/dashboard/api.js";

const ready = { key: "a|0", status: "ready" as const, data: 1, error: null };

describe("dashboard resource state", () => {
  it("is blank only before the first result", () => {
    const first = {
      key: null,
      status: "loading" as const,
      data: null,
      error: null,
    };
    expect(resourceView(first, "a|0")).toEqual({
      status: "loading",
      data: null,
      error: null,
      refreshing: false,
    });
  });
  it("keeps the previous data visible while another request is in flight", () => {
    const pending = startRequest(ready, "b|0");
    expect(pending).toMatchObject({ key: "b|0", status: "loading", data: 1 });
    expect(resourceView(pending, "b|0")).toEqual({
      status: "ready",
      data: 1,
      error: null,
      refreshing: true,
    });
    // The render before the effect runs still shows the previous result.
    expect(resourceView(ready, "b|0")).toMatchObject({
      status: "ready",
      data: 1,
      refreshing: true,
    });
  });
  it("reports settled results without the busy flag", () => {
    expect(resourceView(ready, "a|0")).toMatchObject({
      status: "ready",
      refreshing: false,
    });
  });
  it("surfaces a failed refetch instead of the previous data", () => {
    const error = new ApiError("FAILED", "nope", 500);
    const failed = { key: "b|0", status: "error" as const, data: null, error };
    expect(resourceView(failed, "b|0")).toEqual({
      status: "error",
      data: null,
      error,
      refreshing: false,
    });
  });
  it("retries from an error with the blank loading state", () => {
    const error = new ApiError("FAILED", "nope", 500);
    const failed = { key: "b|0", status: "error" as const, data: null, error };
    expect(resourceView(startRequest(failed, "b|1"), "b|1")).toMatchObject({
      status: "loading",
      data: null,
      error: null,
    });
    expect(resourceView(failed, "b|1")).toMatchObject({ status: "loading" });
  });
  it("has nothing to show without a path", () => {
    expect(resourceView(ready, null)).toMatchObject({
      status: "loading",
      data: null,
    });
  });
});
