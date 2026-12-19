import { describe, expect, it } from "vitest";
import { cosineSimilarity, embed, tokenize } from "../src/index/embedder.js";

describe("tokenize", () => {
  it("splits Hangul runs into overlapping two-character pieces", () => {
    expect(tokenize("발주서 상세 처리 기준")).toEqual(["발주", "주서", "상세", "처리", "기준"]);
    expect(tokenize("월결산 2026-10 Close_v2")).toEqual(["월결", "결산", "2026", "10", "close_v2"]);
    expect(tokenize("가".normalize("NFD"))).toEqual(["가"]);
    expect(tokenize("흰 여백")).toEqual(["흰", "여백"]);
  });

  it("matches a word with a particle or ending attached", () => {
    const withParticle = new Set(tokenize("쿠팡에서 공급사를 바꿨다"));
    for (const t of tokenize("쿠팡 공급사")) expect(withParticle.has(t)).toBe(true);
  });

  it("splits mixed-script words and spaceless Japanese/Chinese", () => {
    expect(tokenize("쿠팡api2 연동")).toEqual(["쿠팡", "api2", "연동"]);
    expect(tokenize("在庫管理")).toEqual(["在庫", "庫管", "管理"]);
    expect(tokenize("カタカナ")).toEqual(["カタ", "タカ", "カナ"]);
    expect(tokenize("Café résumé")).toEqual(["café", "résumé"]);
  });

  it("gives Korean text a non-zero vector that matches the same words", () => {
    const doc = embed("디자인 기준: 흰 여백과 골드 포인트");
    expect(cosineSimilarity(embed("디자인 기준"), doc)).toBeGreaterThan(0);
    expect(cosineSimilarity(embed("디자인을 기준으로"), doc)).toBeGreaterThan(0);
  });
});
