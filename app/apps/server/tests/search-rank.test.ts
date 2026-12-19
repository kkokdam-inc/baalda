// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SIM_WEIGHT, rankScore } from "../src/index/embedder.js";

describe("rankScore", () => {
  it("puts a note that contains every query token above a closer-sounding one that contains fewer", () => {
    // Cosine between long notes and a short query clusters around 0.3–0.5, so a
    // 0.2 cosine gap is noise; containing the words is not.
    expect(rankScore(0.3, 2, 2)).toBeGreaterThan(rankScore(0.5, 1, 2));
    expect(rankScore(0.0, 3, 3)).toBeGreaterThan(rankScore(1.0, 2, 3));
  });

  it("orders equal coverage by cosine, and ranks by cosine alone when nothing matches", () => {
    expect(rankScore(0.6, 1, 2)).toBeGreaterThan(rankScore(0.4, 1, 2));
    expect(rankScore(0.4, 0, 2)).toBeGreaterThan(rankScore(0.2, 0, 2));
    expect(rankScore(0.5, 0, 0)).toBeCloseTo(SIM_WEIGHT * 0.5);
  });

  it("is positive for any match so callers' score > 0 checks still hold", () => {
    expect(rankScore(0, 1, 4)).toBeGreaterThan(0);
    expect(rankScore(0.01, 0, 3)).toBeGreaterThan(0);
  });
});
