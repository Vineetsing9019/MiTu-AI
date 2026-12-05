package com.mitu.ai.rag;

import java.util.List;

/**
 * A document a visitor uploaded.
 *
 * @param smartSearch true when its chunks have AI embeddings (meaning search), false for keyword search only
 * @param owner       the visitor's private workspace id: only they can see, search or open this document
 * @param sha256      fingerprint of the file's bytes, so uploading the same file again is instant
 * @param summary     a two-sentence AI summary (null without an AI key)
 * @param questions   three questions the document answers, shown as tap-to-ask chips
 * @param ocr         true when the text was read from page images (a scanned PDF)
 * @param type        file type: pdf, docx, txt or md
 * @param pending     true while the AI is still reading it in the background: keyword search already works,
 *                    the summary, the questions and meaning search are on the way
 */
public record DocumentInfo(String id, String name, int pages, int chunks, long uploadedAt, boolean smartSearch,
                           String owner, String sha256, String summary, List<String> questions, boolean ocr,
                           String type, boolean pending) {

    /** A finished document (not pending). */
    public DocumentInfo(String id, String name, int pages, int chunks, long uploadedAt, boolean smartSearch,
                        String owner, String sha256, String summary, List<String> questions, boolean ocr, String type) {
        this(id, name, pages, chunks, uploadedAt, smartSearch, owner, sha256, summary, questions, ocr, type, false);
    }

    /** A document with only the basics (used by tests and by older saved indexes). */
    public DocumentInfo(String id, String name, int pages, int chunks, long uploadedAt, boolean smartSearch) {
        this(id, name, pages, chunks, uploadedAt, smartSearch, null, null, null, List.of(), false, "pdf");
    }

    @Override
    public List<String> questions() {
        return questions == null ? List.of() : questions;
    }

    /** The same document with the AI's summary and suggested questions. */
    public DocumentInfo withSummary(String summary, List<String> questions) {
        return new DocumentInfo(id, name, pages, chunks, uploadedAt, smartSearch, owner, sha256, summary, questions, ocr,
                type, pending);
    }

    /** The same document once the background reading is over; smart: its passages now have embeddings. */
    public DocumentInfo done(boolean smart) {
        return new DocumentInfo(id, name, pages, chunks, uploadedAt, smart, owner, sha256, summary, questions, ocr,
                type, false);
    }
}
