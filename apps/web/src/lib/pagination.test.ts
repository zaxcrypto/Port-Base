import { describe, expect, it } from "vitest";
import { pageItems } from "./pagination";

describe("pageItems", () => {
  it("lists every page when there are five or fewer", () => {
    expect(pageItems(1, 1)).toEqual([1]);
    expect(pageItems(3, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("keeps the first page, last page and current window", () => {
    expect(pageItems(6, 20)).toEqual([1, "ellipsis", 5, 6, 7, "ellipsis", 20]);
  });

  it("compresses the ends without a duplicate gap", () => {
    expect(pageItems(1, 20)).toEqual([1, 2, "ellipsis", 20]);
    expect(pageItems(20, 20)).toEqual([1, "ellipsis", 19, 20]);
    expect(pageItems(3, 20)).toEqual([1, 2, 3, 4, "ellipsis", 20]);
  });
});
