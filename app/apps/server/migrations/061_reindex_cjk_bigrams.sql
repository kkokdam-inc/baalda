-- SPDX-License-Identifier: Apache-2.0
--
-- tokenize() now splits Hangul/Han/kana runs into overlapping two-character
-- pieces, so 「쿠팡」 matches 「쿠팡에서」 and Japanese/Chinese text without spaces
-- splits at all. Vectors stored before that hashed whole Korean words, which a
-- bigram query vector no longer lines up with. Both tables are a rebuildable
-- cache, handled exactly like 060:
--  - note_index: age every row so the boot-time backfillIndex() re-embeds each
--    live note from its stored state (stale = ni.updated_at < notes.updated_at).
--  - blob_text: drop the stale vector; keyword matching still ranks the file and
--    the boot-time backfillBlobVectors() re-embeds each stored text.
UPDATE note_index SET updated_at = to_timestamp(0);
UPDATE blob_text SET vector = NULL WHERE vector IS NOT NULL;
