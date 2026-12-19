import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import { embed } from "../src/index/embedder.js";
import { backfillBlobVectors, searchNoteIndex } from "../src/index/indexer.js";
import { listReadableDocsInVault, vaultAccess } from "../src/permissions/vault-docs.js";
import { resetDb } from "./helpers/db.js";
import {
  seedBlob,
  seedBlobText,
  seedFile,
  seedFolder,
  seedMember,
  seedNote,
  seedOrg,
  seedShare,
  seedUser,
  seedVault,
  seedVaultGrant,
} from "./helpers/seed.js";

/**
 * Search over `blob_text`: a file's extracted words rank beside a note's, and
 * a file the caller cannot read is never SCORED — not filtered afterwards.
 *
 * The distinction matters: a hit list you filter still lets an unreadable file
 * influence which readable things surface and how high, which is a slow read of
 * its contents ("my query scored differently once I added a word that appears
 * only in a file I cannot open"). So the visibility rule lives in the WHERE
 * clause, and the oracle test below is what pins it there.
 */

/** A note with an index row, as `indexDoc` would leave it. */
async function seedIndexedNote(vaultId: string, folderId: string, relPath: string, content: string) {
  const docId = await seedNote(vaultId, folderId, relPath);
  await pool.query(
    `INSERT INTO note_index (doc_id, vault_id, title, content, vector)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [docId, vaultId, relPath, content, JSON.stringify(embed(content))],
  );
  return docId;
}

async function search(userId: string, vaultId: string, query: string, k = 10) {
  const readable = await listReadableDocsInVault(userId, vaultId);
  const access = await vaultAccess(pool, userId, vaultId);
  return searchNoteIndex({
    vaultId,
    query,
    k,
    readableDocIds: readable,
    vaultWideReader: access?.vaultWide === true,
  });
}

describe("search over extracted file text", () => {
  let org: string;
  let owner: string;
  let member: string;
  let vault: string;
  let teamFolder: string;
  let secretFolder: string;
  let readableDoc: string;
  let secretDoc: string;

  beforeEach(async () => {
    await resetDb();
    org = await seedOrg("Search Co", `search-${randomUUID().slice(0, 8)}`);
    owner = await seedUser(`owner+${randomUUID()}@filesearch.test`);
    await seedMember(org, owner, "owner");
    member = await seedUser(`member+${randomUUID()}@filesearch.test`);
    await seedMember(org, member, "member");
    vault = await seedVault(org);

    teamFolder = await seedFolder(vault, null, "Team", "Team", owner);
    secretFolder = await seedFolder(vault, null, "Board", "Board", owner);

    readableDoc = await seedFile(vault, teamFolder, "Team/q3.xlsx");
    const readableBlob = await seedBlob(vault, org, "Team/q3.xlsx", { docId: readableDoc });
    await seedBlobText(readableBlob, vault, readableDoc, "quarterly pipeline forecast");

    secretDoc = await seedFile(vault, secretFolder, "Board/comp.xlsx");
    const secretBlob = await seedBlob(vault, org, "Board/comp.xlsx", { docId: secretDoc });
    await seedBlobText(secretBlob, vault, secretDoc, "acquisition severance pipeline");
  });
  afterAll(async () => {
    await pool.end();
  });

  it("returns a kind:'file' hit for a file the caller can read", async () => {
    await seedShare(org, "folder", teamFolder, member, "view");
    const hits = await search(member, vault, "quarterly pipeline forecast");
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      kind: "file",
      docId: readableDoc,
      relPath: "Team/q3.xlsx",
      ext: "xlsx",
    });
    expect(hits[0].blobId).toBeTruthy();
    expect(hits[0].score).toBeGreaterThan(0);
  });

  it("never lets an unreadable file's words reach the ranking (content oracle)", async () => {
    await seedShare(org, "folder", teamFolder, member, "view");

    // A query made of words that appear ONLY in the file the member cannot
    // read. If that file were scored at all it would be the top hit.
    const blind = await search(member, vault, "acquisition severance");
    expect(blind.map((h) => h.relPath)).not.toContain("Board/comp.xlsx");

    // And the readable file's own score must not move when the unreadable one
    // shares a word with the query — i.e. nothing about it is being consulted.
    const withShared = await search(member, vault, "pipeline");
    expect(withShared.map((h) => h.relPath)).toEqual(["Team/q3.xlsx"]);

    // The owner, who can read both, sees both — so the absence above is the
    // ACL and not an indexing accident.
    await seedVaultGrant(org, "edit");
    const all = await search(owner, vault, "pipeline");
    expect(all.map((h) => h.relPath).sort()).toEqual(["Board/comp.xlsx", "Team/q3.xlsx"]);
  });

  it("only a vault-wide reader can match a doc-less attachments/ blob", async () => {
    const loose = await seedBlob(vault, org, "attachments/deadbeef.pdf");
    await seedBlobText(loose, vault, null, "hovercraft eels");

    expect((await search(member, vault, "hovercraft eels")).length).toBe(0);
    await seedVaultGrant(org, "view");
    // Ranked first, not merely present: a zero-scoring candidate is still
    // returned (that is how the note pass has always behaved), so what the
    // grant buys is showing up AND matching.
    const hits = await search(member, vault, "hovercraft eels");
    expect(hits[0].relPath).toBe("attachments/deadbeef.pdf");
    expect(hits[0].score).toBeGreaterThan(0);
    // No registered doc behind it, so no doc id to hand back.
    expect(hits[0].docId).toBeNull();
  });

  it("includeFiles: false leaves files out entirely", async () => {
    await seedVaultGrant(org, "edit");
    const hits = await searchNoteIndex({
      vaultId: vault,
      query: "pipeline",
      k: 10,
      readableDocIds: await listReadableDocsInVault(owner, vault),
      includeFiles: false,
      vaultWideReader: true,
    });
    expect(hits).toEqual([]);
  });

  it("keeps the text of a file whose blob is still pending out of results", async () => {
    await seedVaultGrant(org, "edit");
    await pool.query("UPDATE blobs SET status = 'pending' WHERE rel_path = 'Team/q3.xlsx'");
    const hits = await search(owner, vault, "quarterly forecast");
    expect(hits.map((h) => h.relPath)).not.toContain("Team/q3.xlsx");
  });

  it("re-embeds attachment texts whose vector a tokenizer migration cleared", async () => {
    // What 060/061 do: SQL cannot run the embedder, so it drops the vectors.
    await pool.query("UPDATE blob_text SET vector = NULL");
    expect(await backfillBlobVectors()).toBe(2);
    const { rows } = await pool.query<{ content: string; vector: number[] | null }>(
      "SELECT content, vector FROM blob_text",
    );
    expect(rows).toHaveLength(2);
    // Exactly what the upload route stores, so a re-embedded file ranks like a fresh one.
    for (const r of rows) expect(r.vector).toEqual(embed(r.content));
    // Nothing left to do on the next boot.
    expect(await backfillBlobVectors()).toBe(0);
  });

  it("ranks a note holding the whole query word above one holding only its pieces apart", async () => {
    await seedVaultGrant(org, "edit");
    // Both notes contain the two-character pieces 「공급」 and 「급사」; only one
    // contains 「공급사」 itself. The scattered one is longer and repeats the
    // pieces, so cosine alone would favour it.
    await seedIndexedNote(vault, teamFolder, "Team/scattered.md", "공급 일정 공급 확인. 급사 기록 급사 메모.");
    await seedIndexedNote(vault, teamFolder, "Team/whole.md", "새 공급사 계약을 정리했다.");
    const hits = await search(owner, vault, "공급사");
    const paths = hits.map((h) => h.relPath);
    expect(paths.indexOf("Team/whole.md")).toBeGreaterThanOrEqual(0);
    expect(paths.indexOf("Team/whole.md")).toBeLessThan(paths.indexOf("Team/scattered.md"));
  });

  it("matches a note and a file stored decomposed (NFD) against a precomposed query", async () => {
    await seedVaultGrant(org, "edit");
    const nfd = "쿠팡 발주서 정리".normalize("NFD");
    expect(nfd).not.toBe(nfd.normalize("NFC"));
    await seedIndexedNote(vault, teamFolder, "Team/nfd.md", nfd);
    const fileDoc = await seedFile(vault, teamFolder, "Team/nfd.pdf");
    const fileBlob = await seedBlob(vault, org, "Team/nfd.pdf", { docId: fileDoc });
    await seedBlobText(fileBlob, vault, fileDoc, nfd);

    const hits = await search(owner, vault, "쿠팡 발주서");
    const note = hits.find((h) => h.relPath === "Team/nfd.md");
    const file = hits.find((h) => h.relPath === "Team/nfd.pdf");
    // A keyword hit scores >= 1; cosine alone stays <= SIM_WEIGHT. Without the
    // NFC step in SQL both counts were 0 here.
    expect(note?.score).toBeGreaterThanOrEqual(1);
    expect(file?.score).toBeGreaterThanOrEqual(1);
  });
});
