// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { SIM_WEIGHT, queryWords, rankScore, tokenize } from "../src/index/embedder.js";

describe("rankScore", () => {
  it("ranks a text that contains more query tokens first, whatever the cosines", () => {
    expect(rankScore(0.0, 2)).toBeGreaterThan(rankScore(1.0, 1));
    expect(rankScore(0.0, 6)).toBeGreaterThan(rankScore(1.0, 5));
    // A cosine outside 0..1 (a foreign embedder) cannot cross a token either.
    expect(rankScore(0, 3)).toBeGreaterThan(rankScore(7, 2));
  });

  it("orders equal matches by cosine, and ranks by cosine alone when nothing matches", () => {
    expect(rankScore(0.6, 1)).toBeGreaterThan(rankScore(0.4, 1));
    expect(rankScore(0.4, 0)).toBeGreaterThan(rankScore(0.2, 0));
    expect(rankScore(0.5, 0)).toBeCloseTo(SIM_WEIGHT * 0.5);
    expect(SIM_WEIGHT).toBeLessThan(1);
  });

  it("is positive for any match so callers' score > 0 checks still hold", () => {
    expect(rankScore(0, 1)).toBeGreaterThan(0);
    expect(rankScore(0.01, 0)).toBeGreaterThan(0);
  });
});

describe("whole query words", () => {
  it("a text holding more whole words outranks one with more pieces and a higher cosine", () => {
    // 「공급사」: 2 tokens (공급, 급사), 1 word. Whole text vs. pieces-only text.
    const tokenCount = tokenize("공급사").length;
    expect(tokenCount).toBe(2);
    expect(rankScore(0, 2, 1, tokenCount)).toBeGreaterThan(rankScore(1, 2, 0, tokenCount));
    // Even one whole word beats every token matched plus a perfect cosine.
    expect(rankScore(0, 1, 1, 6)).toBeGreaterThan(rankScore(1, 6, 0, 6));
    expect(rankScore(0, 2, 2, 6)).toBeGreaterThan(rankScore(1, 6, 1, 6));
  });

  it("falls back to the token count, then cosine, when whole words tie", () => {
    expect(rankScore(0, 3, 1, 4)).toBeGreaterThan(rankScore(1, 2, 1, 4));
    expect(rankScore(0.6, 2, 1, 4)).toBeGreaterThan(rankScore(0.4, 2, 1, 4));
  });

  it("splits the query into distinct NFC-lowercased words, without bigrams", () => {
    expect(queryWords("쿠팡 공급사 쿠팡")).toEqual(["쿠팡", "공급사"]);
    expect(queryWords("Railway SCHEDULER")).toEqual(["railway", "scheduler"]);
    expect(queryWords("공급사".normalize("NFD"))).toEqual(["공급사"]);
  });
});

describe("tokenize on long input", () => {
  it("handles a very long spaceless Hangul run (attachment text) without throwing", () => {
    const tokens = tokenize("가".repeat(150_000));
    expect(tokens).toHaveLength(149_999);
    expect(tokens[0]).toBe("가가");
  });
});
