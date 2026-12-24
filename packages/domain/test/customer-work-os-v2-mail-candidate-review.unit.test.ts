import { describe, expect, it } from "vitest";
import { CustomerWorkOsV2Error, UnifiedInboxService, type V2Actor } from "../src/customer-work-os-v2/index.js";

const worker: V2Actor = { principalId: "writer", workspaceId: "ws", kind: "service", stepUpVerified: false };
const owner: V2Actor = { principalId: "owner", workspaceId: "ws", kind: "human", stepUpVerified: true };
const candidate = { id: "candidate", workspaceId: "ws", provider: "GMAIL" as const, mailbox: "mail@example.test",
  sourceLocator: "gmail://thread/1", providerEventId: "message-1", subject: "Proposal", bodyDigest: "a".repeat(64) };

describe("CWOS v2 Mail candidate review", () => {
  it("appends immutable review history and restores pending state after undo", () => {
    const inbox = new UnifiedInboxService();
    inbox.createMailCandidate({ ...candidate, senderCompany: "Acme", summary: "Quote", receivedAt: "2026-10-08T00:00:00.000Z", evidenceUrl: "https://example.test/evidence" }, worker, "2026-10-09T00:00:00.000Z");
    const first = inbox.reviewMailCandidate({ id: "review-1", workspaceId: "ws", candidateId: candidate.id,
      outcome: "DISCARDED", reason: "SPAM" }, owner, "2026-10-09T00:01:00.000Z");
    const undone = inbox.undoMailCandidateReview({ id: "review-2", workspaceId: "ws",
      candidateId: candidate.id, reviewId: first.id }, owner, "2026-10-09T00:02:00.000Z");
    expect(undone).toMatchObject({ outcome: "UNDONE", undoOf: first.id, version: 2 });
    expect(inbox.reviewMailCandidate({ id: "review-3", workspaceId: "ws", candidateId: candidate.id,
      outcome: "NEW_ACCOUNT_CANDIDATE", companyName: "Acme Ltd" }, owner, "2026-10-09T00:03:00.000Z").version).toBe(3);
    const restored = new UnifiedInboxService();
    restored.hydrateState(inbox.exportState());
    expect(restored.mailCandidateReviewHistory("ws", candidate.id).map(item => item.outcome))
      .toEqual(["DISCARDED", "UNDONE", "NEW_ACCOUNT_CANDIDATE"]);
    expect(inbox.exportState().mailCandidates?.[0]).toMatchObject({ status: "CANDIDATE", confirmed: false });
  });

  it("rejects unauthorized, duplicate, stale, and unsafe review attempts", () => {
    const inbox = new UnifiedInboxService();
    inbox.createMailCandidate(candidate, worker, "2026-10-09T00:00:00.000Z");
    expect(() => inbox.createMailCandidate({ ...candidate, id: "bad", providerEventId: "bad", evidenceUrl: "https://u:p@example.test" }, worker, "2026-10-09T00:00:00.000Z")).toThrowError(CustomerWorkOsV2Error);
    expect(() => inbox.reviewMailCandidate({ id: "r1", workspaceId: "ws", candidateId: candidate.id,
      outcome: "DISCARDED" }, { ...owner, stepUpVerified: false }, "2026-10-09T00:00:00.000Z")).toThrowError(CustomerWorkOsV2Error);
    inbox.reviewMailCandidate({ id: "r1", workspaceId: "ws", candidateId: candidate.id, outcome: "DISCARDED" }, owner, "2026-10-09T00:00:00.000Z");
    expect(() => inbox.reviewMailCandidate({ id: "r2", workspaceId: "ws", candidateId: candidate.id,
      outcome: "DISCARDED" }, owner, "2026-10-09T00:00:00.000Z")).toThrowError(expect.objectContaining({ code: "MAIL_CANDIDATE_ALREADY_REVIEWED" }));
    expect(() => inbox.undoMailCandidateReview({ id: "r3", workspaceId: "ws", candidateId: candidate.id,
      reviewId: "wrong" }, owner, "2026-10-09T00:00:00.000Z")).toThrowError(expect.objectContaining({ code: "MAIL_CANDIDATE_REVIEW_NOT_ACTIVE" }));
  });

  it("lets only the creating service link an unreviewed candidate, and never again after an owner undo", () => {
    const inbox = new UnifiedInboxService();
    inbox.createMailCandidate(candidate, worker, "2026-10-09T00:00:00.000Z");
    const input = { id: "auto-1", workspaceId: "ws", candidateId: candidate.id, accountId: "acct-1", senderDomain: "acme.test" };
    for (const actor of [owner, { ...worker, principalId: "another-service" }]) {
      expect(() => inbox.autoLinkMailCandidate(input, actor, "2026-10-09T00:01:00.000Z"))
        .toThrowError(expect.objectContaining({ code: "MAIL_CANDIDATE_WRITER_REQUIRED" }));
    }
    const linked = inbox.autoLinkMailCandidate(input, worker, "2026-10-09T00:01:00.000Z");
    expect(linked).toMatchObject({ outcome: "LINKED", accountId: "acct-1", reason: "SENDER_DOMAIN:acme.test", reviewedByPrincipalId: "writer", version: 1 });
    expect(inbox.undoMailCandidateReview({ id: "undo-1", workspaceId: "ws", candidateId: candidate.id, reviewId: linked.id }, owner, "2026-10-09T00:02:00.000Z"))
      .toMatchObject({ outcome: "UNDONE", version: 2 });
    expect(() => inbox.autoLinkMailCandidate({ ...input, id: "auto-2" }, worker, "2026-10-09T00:03:00.000Z"))
      .toThrowError(expect.objectContaining({ code: "MAIL_CANDIDATE_ALREADY_REVIEWED" }));
  });

  it("maps linked mail to a project once, keeps a person's project, and releases its own when the account link is undone", () => {
    const at = "2026-10-09T00:01:00.000Z";
    const linked = () => {
      const inbox = new UnifiedInboxService();
      inbox.createMailCandidate(candidate, worker, at);
      const review = inbox.autoLinkMailCandidate({ id: "auto-1", workspaceId: "ws", candidateId: candidate.id, accountId: "acct-1", senderDomain: "acme.test" }, worker, at);
      return { inbox, review, input: { id: "link-1", workspaceId: "ws", candidateId: candidate.id, reviewId: review.id, engagementId: "eng-1" } };
    };
    const source = { workspaceId: "ws", provider: candidate.provider, mailbox: candidate.mailbox, sourceLocator: candidate.sourceLocator, sourceEventId: candidate.providerEventId };

    const auto = linked();
    for (const actor of [owner, { ...worker, principalId: "another-service" }]) {
      expect(() => auto.inbox.autoMapMailCandidate(auto.input, actor, at)).toThrowError(expect.objectContaining({ code: "MAIL_CANDIDATE_WRITER_REQUIRED" }));
    }
    expect(() => auto.inbox.autoMapMailCandidate({ ...auto.input, reviewId: "stale" }, worker, at)).toThrowError(expect.objectContaining({ code: "MAIL_CANDIDATE_REVIEW_NOT_ACTIVE" }));
    expect(auto.inbox.autoMapMailCandidate(auto.input, worker, at)).toMatchObject({ workItemId: "eng-1", linkStatus: "ACTIVE" });
    auto.inbox.undoMailCandidateReview({ id: "undo-1", workspaceId: "ws", candidateId: candidate.id, reviewId: auto.review.id }, owner, at);
    expect(auto.inbox.exportState().mailWorkLinks).toMatchObject([{ id: "link-1", linkStatus: "CORRECTED", correctionReason: "REVIEW_UNDONE:undo-1" }]);
    const again = auto.inbox.reviewMailCandidate({ id: "r2", workspaceId: "ws", candidateId: candidate.id, outcome: "LINKED", accountId: "acct-1" }, owner, at);
    expect(() => auto.inbox.autoMapMailCandidate({ ...auto.input, id: "link-2", reviewId: again.id }, worker, at)).toThrowError(expect.objectContaining({ code: "MAIL_ALREADY_MAPPED" }));

    const shared = linked();
    shared.inbox.autoMapMailCandidate(shared.input, worker, at);
    const sibling = shared.inbox.createMailCandidate({ ...candidate, id: "sibling", providerEventId: "sibling-event" }, worker, at);
    const discarded = shared.inbox.reviewMailCandidate({ id: "r-sibling", workspaceId: "ws", candidateId: sibling.id, outcome: "DISCARDED" }, owner, at);
    shared.inbox.undoMailCandidateReview({ id: "undo-sibling", workspaceId: "ws", candidateId: sibling.id, reviewId: discarded.id }, owner, at);
    expect(shared.inbox.exportState().mailWorkLinks).toMatchObject([{ id: "link-1", linkStatus: "ACTIVE" }]);

    const chosen = linked();
    chosen.inbox.mapWork({ ...source, id: "owner-link", workItemId: "eng-2" }, owner, at);
    expect(() => chosen.inbox.autoMapMailCandidate(chosen.input, worker, at)).toThrowError(expect.objectContaining({ code: "MAIL_ALREADY_MAPPED" }));
    chosen.inbox.undoMailCandidateReview({ id: "undo-1", workspaceId: "ws", candidateId: candidate.id, reviewId: chosen.review.id }, owner, at);
    expect(chosen.inbox.exportState().mailWorkLinks).toMatchObject([{ id: "owner-link", workItemId: "eng-2", linkStatus: "ACTIVE" }]);
  });
});
