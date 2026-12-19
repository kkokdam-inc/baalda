/**
 * Pluggable text embedder for semantic search (see indexer.ts / search route).
 *
 * The DEFAULT embedder is fully local and offline: a 256-dim hashed
 * bag-of-words. Tokens are lowercased word runs, each hashed into a bucket via
 * fnv1a; buckets accumulate term counts and the vector is L2-normalized so
 * cosine similarity == dot product. Deterministic (same text → same vector) and
 * dependency-free, so tests and air-gapped deploys work without any API.
 *
 * If OPENAI_API_KEY is set the caller MAY swap in a real embedder, but the local
 * one stays the default and everything must work with it alone.
 */

export const EMBED_DIM = 256;

export interface Embedder {
  readonly dim: number;
  embed(text: string): number[];
}

/** Scripts written without spaces between words, or (Korean) with particles and
 *  endings glued onto the word: 「쿠팡에서」, 「쿠팡을」 and 「쿠팡」 are one word to a
 *  reader but three different whole-word tokens. */
const SPACELESS_RUN = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

/** Overlapping two-character pieces of a run; a one-character run stays whole. */
function bigrams(run: string): string[] {
  const chars = Array.from(run);
  if (chars.length < 2) return chars;
  const out: string[] = [];
  for (let i = 0; i < chars.length - 1; i++) out.push(chars[i] + chars[i + 1]);
  return out;
}

/** Split into lowercase tokens: letter/digit/underscore runs in any script.
 *  Runs of Hangul/Han/kana become overlapping two-character pieces, so a query
 *  word matches the same word with a particle attached (「쿠팡」 ⊂ 「쿠팡에서」 —
 *  both yield 「쿠팡」) and Japanese/Chinese text without spaces still splits.
 *  Other runs (Latin, digits, `_`) stay whole words. */
export function tokenize(text: string): string[] {
  // NFC first: the same Hangul word typed precomposed or decomposed is one token.
  const words = text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const out: string[] = [];
  for (const word of words) {
    let last = 0;
    for (const m of word.matchAll(SPACELESS_RUN)) {
      if (m.index > last) out.push(word.slice(last, m.index));
      // One push per piece: spreading a long spaceless run (a 150k-character
      // attachment) into push(...) would exceed the engine's argument limit.
      for (const piece of bigrams(m[0])) out.push(piece);
      last = m.index + m[0].length;
    }
    if (last < word.length) out.push(word.slice(last));
  }
  return out;
}

/** The query's whole words — NFC, lowercased, distinct — before any splitting
 *  into two-character pieces. A text that contains a whole word ranks above
 *  one that only contains its pieces scattered (「공급사」 vs 「공급 … 급사」). */
export function queryWords(text: string): string[] {
  const words = text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return Array.from(new Set(words));
}

/**
 * How one note (or file) ranks for a query.
 *
 * Three keys, compared in order (all computed against the same query, so every
 * candidate shares `tokenCount`):
 *
 *   1. `whole` — how many of the query's whole words (`queryWords`) appear in
 *      the text as one unbroken string. 「공급사」 must outrank a text that has
 *      「공급」 and 「급사」 only far apart, which the pieces alone cannot tell.
 *   2. `matched` — how many of the query's distinct tokens (`tokenize`: whole
 *      Latin words, two-character Hangul/Han/kana pieces) appear. Lets 「쿠팡」
 *      find 「쿠팡에서」 and orders texts that hold no whole word.
 *   3. `SIM_WEIGHT * sim` — cosine 0..1, weight < 1: only orders texts tied on
 *      both counts, and ranks everything when nothing matches anywhere.
 *
 * `matched <= tokenCount`, so `whole * (tokenCount + 1)` can never be closed by
 * a larger `matched` plus the cosine term: the order is strictly lexicographic.
 * The old `sim + 0.1 * share` let cosine noise between long notes (≈0.3–0.5 for
 * any query) bury the notes that actually contain the words.
 */
export const SIM_WEIGHT = 0.5;

export function rankScore(sim: number, matched: number, whole = 0, tokenCount = matched): number {
  const step = Math.max(tokenCount, matched) + 1;
  return whole * step + matched + SIM_WEIGHT * Math.min(Math.max(sim, 0), 1);
}

/** 32-bit FNV-1a hash of a string (unsigned). */
export function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    // h *= 16777619, kept in 32-bit unsigned range without BigInt.
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** L2-normalize in place; leaves an all-zero vector unchanged. */
export function l2normalize(vec: number[]): number[] {
  let sum = 0;
  for (const v of vec) sum += v * v;
  const norm = Math.sqrt(sum);
  if (norm === 0) return vec;
  for (let i = 0; i < vec.length; i++) vec[i] /= norm;
  return vec;
}

/** Local hashed bag-of-words embedder — the default. */
export const localEmbedder: Embedder = {
  dim: EMBED_DIM,
  embed(text: string): number[] {
    const vec = new Array<number>(EMBED_DIM).fill(0);
    for (const token of tokenize(text)) {
      vec[fnv1a(token) % EMBED_DIM] += 1;
    }
    return l2normalize(vec);
  },
};

/** Active embedder. Local by default; overridable for a real provider. */
export let embedder: Embedder = localEmbedder;

export function setEmbedder(next: Embedder): void {
  embedder = next;
}

/** Convenience wrapper used by the indexer and search route. */
export function embed(text: string): number[] {
  return embedder.embed(text);
}

/** Cosine similarity of two equal-length vectors (0 if either is degenerate). */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
