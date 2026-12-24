import { CustomerWorkOsV2Error, assertHuman, assertStepUp, assertWorkspace, copy, mapValues, required, sorted, type V2Actor } from "./shared.js";
export type SourceKind = "GMAIL" | "OUTLOOK" | "CALENDAR" | "DRIVE" | "ONEDRIVE" | "NOTION" | "MESSAGE";
export interface SourceEvent { id: string; workspaceId: string; source: SourceKind; providerEventId: string; occurredAt: string; subject: string; bodyDigest: string; sender: string; promptInjectionSuspected: boolean; status: "NEW" | "TRIAGED" | "QUARANTINED"; version: number; }
export interface InboxAttachment { id: string; workspaceId: string; sourceEventId: string; contentHash: string; mediaType: string; malwareStatus: "CLEAN" | "INFECTED" | "UNKNOWN"; evidenceRef: string; version: number; }
export interface InboxLink { id: string; workspaceId: string; sourceEventId: string; accountId: string; engagementId: string | null; confidence: number; linkedByPrincipalId: string; version: number; }
export interface InboxDraft { id: string; workspaceId: string; sourceEventId: string; kind: "COMMITMENT" | "REQUIREMENT"; title: string; evidenceRefs: string[]; reviewedByPrincipalId: string; status: "DRAFT" | "APPROVED"; version: number; }
export interface MailWorkLink { id: string; workspaceId: string; provider: string; mailbox: string; sourceLocator: string; sourceEventId: string; workItemId: string; linkedByPrincipalId: string; correctionReason: string | null; linkStatus: "ACTIVE" | "CORRECTED"; version: number; }
export interface MailInboxReceipt { id: string; workspaceId: string; provider: string; mailbox: string; sourceLocator: string; providerEventId: string; receivedAt: string; version: number; }
export interface MailOutboxEvent { id: string; workspaceId: string; kind: "WORK_LINKED" | "INBOX_RECEIVED" | "WORK_LINK_CORRECTED"; workItemId: string | null; sourceEventId: string | null; linkId: string | null; status: "PENDING" | "EMITTED"; createdAt: string; version: number; }
export interface MailCandidate { readonly id: string; readonly workspaceId: string; readonly provider: "GMAIL" | "OUTLOOK"; readonly mailbox: string; readonly sourceLocator: string; readonly providerEventId: string; readonly subject: string; readonly bodyDigest: string; readonly senderCompany?: string | null; readonly summary?: string | null; readonly receivedAt?: string | null; readonly evidenceUrl?: string | null; readonly status: "CANDIDATE"; readonly confirmed: false; readonly freshness: "producer_unverified"; readonly createdByPrincipalId: string; readonly createdAt: string; readonly version: 1; }
export type MailCandidateReviewOutcome = "LINKED" | "NEW_ACCOUNT_CANDIDATE" | "DISCARDED" | "UNDONE";
export interface MailCandidateReview { readonly id: string; readonly workspaceId: string; readonly candidateId: string; readonly outcome: MailCandidateReviewOutcome; readonly accountId: string | null; readonly companyName: string | null; readonly reason: string | null; readonly reviewedByPrincipalId: string; readonly reviewedAt: string; readonly undoOf: string | null; readonly version: number; }
export interface InboxState { schemaVersion: 1; events: SourceEvent[]; attachments: InboxAttachment[]; links: InboxLink[]; drafts: InboxDraft[]; mailWorkLinks: MailWorkLink[]; mailInboxReceipts: MailInboxReceipt[]; mailOutbox: MailOutboxEvent[]; mailCandidates?: MailCandidate[]; mailCandidateReviews?: MailCandidateReview[]; }
export class UnifiedInboxService {
  private events = new Map<string, SourceEvent>(); private attachments = new Map<string, InboxAttachment>(); private links = new Map<string, InboxLink>(); private drafts = new Map<string, InboxDraft>(); private mailWorkLinks = new Map<string, MailWorkLink>(); private mailInboxReceipts = new Map<string, MailInboxReceipt>(); private mailOutbox = new Map<string, MailOutboxEvent>(); private mailCandidates = new Map<string, MailCandidate>(); private mailCandidateReviews = new Map<string, MailCandidateReview>();
  ingest(input: Omit<SourceEvent, "version" | "status">): SourceEvent {
    assertWorkspace(input.workspaceId, input.workspaceId); const duplicate = [...this.events.values()].find((item) => item.workspaceId === input.workspaceId && item.source === input.source && item.providerEventId === input.providerEventId);
    if (duplicate) return copy(duplicate);
    const status = input.promptInjectionSuspected ? "QUARANTINED" : "NEW";
    const event: SourceEvent = { ...copy(input), id: required(input.id, "event.id"), providerEventId: required(input.providerEventId, "providerEventId"), bodyDigest: required(input.bodyDigest, "bodyDigest"), status, version: 1 };
    this.events.set(event.id, event); return copy(event);
  }
  attach(input: Omit<InboxAttachment, "version">): InboxAttachment {
    const event = this.event(input.workspaceId, input.sourceEventId); if (event.status === "QUARANTINED") throw new CustomerWorkOsV2Error("SOURCE_QUARANTINED", "attachment cannot bypass quarantined source");
    if (input.malwareStatus !== "CLEAN") throw new CustomerWorkOsV2Error("ATTACHMENT_QUARANTINED", "only clean attachments may enter evidence storage");
    const duplicate = [...this.attachments.values()].find((item) => item.workspaceId === input.workspaceId && item.contentHash === input.contentHash); if (duplicate) return copy(duplicate);
    const item: InboxAttachment = { ...copy(input), id: required(input.id, "attachment.id"), evidenceRef: required(input.evidenceRef, "evidenceRef"), version: 1 }; this.attachments.set(item.id, item); return copy(item);
  }
  triage(input: Omit<InboxLink, "version" | "linkedByPrincipalId">, actor: V2Actor): InboxLink {
    assertHuman(actor); assertWorkspace(actor.workspaceId, input.workspaceId); const event = this.event(input.workspaceId, input.sourceEventId); if (event.status === "QUARANTINED") throw new CustomerWorkOsV2Error("SOURCE_QUARANTINED", "quarantined source cannot be linked");
    if (!Number.isFinite(input.confidence) || input.confidence < 0 || input.confidence > 1) throw new CustomerWorkOsV2Error("INVALID_CONFIDENCE", "confidence must be between 0 and 1");
    const item: InboxLink = { ...copy(input), id: required(input.id, "link.id"), accountId: required(input.accountId, "accountId"), linkedByPrincipalId: actor.principalId, version: 1 }; this.links.set(item.id, item); this.events.set(event.id, { ...event, status: "TRIAGED", version: event.version + 1 }); return copy(item);
  }
  draft(input: Omit<InboxDraft, "version" | "status" | "reviewedByPrincipalId">, actor: V2Actor): InboxDraft {
    assertHuman(actor); assertWorkspace(actor.workspaceId, input.workspaceId); const event = this.event(input.workspaceId, input.sourceEventId); if (event.status !== "TRIAGED") throw new CustomerWorkOsV2Error("TRIAGE_REQUIRED", "source must be human-triaged before drafting");
    const refs = [...new Set(input.evidenceRefs.map((ref) => required(ref, "evidenceRef")))]; if (refs.length === 0) throw new CustomerWorkOsV2Error("EVIDENCE_REQUIRED", "draft requires evidence");
    const item: InboxDraft = { ...copy(input), id: required(input.id, "draft.id"), title: required(input.title, "title"), evidenceRefs: refs, reviewedByPrincipalId: actor.principalId, status: "DRAFT", version: 1 }; this.drafts.set(item.id, item); return copy(item);
  }
  mapWork(input: Omit<MailWorkLink, "version" | "linkedByPrincipalId" | "correctionReason" | "linkStatus"> & { correctionReason?: string }, actor: V2Actor, createdAt: string): MailWorkLink {
    assertHuman(actor); assertWorkspace(actor.workspaceId, input.workspaceId);
    const provider = required(input.provider, "provider"); const mailbox = required(input.mailbox, "mailbox"); const sourceLocator = required(input.sourceLocator, "sourceLocator"); const workItemId = required(input.workItemId, "workItemId");
    const duplicate = [...this.mailWorkLinks.values()].find((item) => item.workspaceId === input.workspaceId && item.provider === provider && item.mailbox === mailbox && item.sourceLocator === sourceLocator && item.linkStatus !== "CORRECTED");
    if (duplicate && duplicate.workItemId === workItemId) return copy(duplicate);
    if (duplicate && duplicate.workItemId !== workItemId) {
      if (!input.correctionReason?.trim()) throw new CustomerWorkOsV2Error("CORRECTION_REASON_REQUIRED", "correcting a mail work mapping requires a reason");
      const corrected = { ...duplicate, correctionReason: input.correctionReason.trim(), linkStatus: "CORRECTED" as const, version: duplicate.version + 1 };
      this.mailWorkLinks.set(corrected.id, corrected);
      const replacement: MailWorkLink = { ...copy(input), provider, mailbox, sourceLocator, workItemId, linkedByPrincipalId: actor.principalId, correctionReason: null, linkStatus: "ACTIVE", version: 1 };
      this.mailWorkLinks.set(replacement.id, replacement);
      this.enqueue({ id: `outbox-correction-${corrected.id}-${corrected.version}`, workspaceId: input.workspaceId, kind: "WORK_LINK_CORRECTED", workItemId, sourceEventId: input.sourceEventId, linkId: replacement.id, status: "PENDING", createdAt, version: 1 });
      return copy(replacement);
    }
    const item: MailWorkLink = { ...copy(input), provider, mailbox, sourceLocator, workItemId, linkedByPrincipalId: actor.principalId, correctionReason: input.correctionReason?.trim() || null, linkStatus: "ACTIVE", version: 1 };
    this.mailWorkLinks.set(item.id, item);
    this.enqueue({ id: `outbox-link-${item.id}`, workspaceId: item.workspaceId, kind: "WORK_LINKED", workItemId: item.workItemId, sourceEventId: item.sourceEventId, linkId: item.id, status: "PENDING", createdAt, version: 1 });
    return copy(item);
  }
  receiveMail(input: Omit<MailInboxReceipt, "version"> & { event?: Omit<SourceEvent, "version" | "status"> }, createdAt: string): MailInboxReceipt {
    assertWorkspace(input.workspaceId, input.workspaceId); const key = `${input.workspaceId}\0${required(input.provider, "provider")}\0${required(input.mailbox, "mailbox")}\0${required(input.sourceLocator, "sourceLocator")}\0${required(input.providerEventId, "providerEventId")}`;
    const prior = [...this.mailInboxReceipts.values()].find((item) => `${item.workspaceId}\0${item.provider}\0${item.mailbox}\0${item.sourceLocator}\0${item.providerEventId}` === key); if (prior) return copy(prior);
    if (input.event) this.ingest(input.event);
    const receipt: MailInboxReceipt = { ...copy(input), id: required(input.id, "receipt.id"), provider: required(input.provider, "provider"), mailbox: required(input.mailbox, "mailbox"), sourceLocator: required(input.sourceLocator, "sourceLocator"), providerEventId: required(input.providerEventId, "providerEventId"), receivedAt: required(input.receivedAt, "receivedAt"), version: 1 };
    this.mailInboxReceipts.set(receipt.id, receipt); this.enqueue({ id: `outbox-inbox-${receipt.id}`, workspaceId: receipt.workspaceId, kind: "INBOX_RECEIVED", workItemId: null, sourceEventId: input.event?.id ?? null, linkId: null, status: "PENDING", createdAt, version: 1 }); return copy(receipt);
  }
  createMailCandidate(input: { id: string; workspaceId: string; provider: "GMAIL" | "OUTLOOK"; mailbox: string; sourceLocator: string; providerEventId: string; subject: string; bodyDigest: string; senderCompany?: string | null; summary?: string | null; receivedAt?: string | null; evidenceUrl?: string | null }, actor: V2Actor, createdAt: string): MailCandidate {
    if (actor.kind !== "service") throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_WRITER_REQUIRED", "mail candidates may only be created by a service actor");
    assertWorkspace(actor.workspaceId, input.workspaceId);
    const id = required(input.id, "candidate.id");
    const safeUrl = input.evidenceUrl == null || input.evidenceUrl.trim() === "" ? null : input.evidenceUrl.trim();
    if (safeUrl) {
      let parsed: URL;
      try { parsed = new URL(safeUrl); } catch { throw new CustomerWorkOsV2Error("INVALID_INPUT", "evidenceUrl must be a safe HTTP(S) URL"); }
      if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) throw new CustomerWorkOsV2Error("INVALID_INPUT", "evidenceUrl must be a safe HTTP(S) URL");
    }
    const content = { id, workspaceId: input.workspaceId, provider: input.provider, mailbox: required(input.mailbox, "mailbox"), sourceLocator: required(input.sourceLocator, "sourceLocator"), providerEventId: required(input.providerEventId, "providerEventId"), subject: input.subject, bodyDigest: required(input.bodyDigest, "bodyDigest"), senderCompany: input.senderCompany?.trim() || null, summary: input.summary?.trim() || null, receivedAt: input.receivedAt?.trim() || null, evidenceUrl: safeUrl };
    const sameSource = [...this.mailCandidates.values()].find((item) => item.workspaceId === content.workspaceId && item.provider === content.provider && item.mailbox === content.mailbox && item.providerEventId === content.providerEventId);
    if (sameSource) {
      if (sameSource.id === content.id && sameSource.sourceLocator === content.sourceLocator && sameSource.subject === content.subject && sameSource.bodyDigest === content.bodyDigest && (sameSource.senderCompany ?? null) === content.senderCompany && (sameSource.summary ?? null) === content.summary && (sameSource.receivedAt ?? null) === content.receivedAt && (sameSource.evidenceUrl ?? null) === content.evidenceUrl) return copy(sameSource);
      throw new CustomerWorkOsV2Error("CANDIDATE_CONFLICT", "mail candidate source or content conflicts with an existing candidate");
    }
    const reusedId = this.mailCandidates.get(id);
    if (reusedId) throw new CustomerWorkOsV2Error("CANDIDATE_CONFLICT", "mail candidate id is already used for another source");
    const item: MailCandidate = { ...content, status: "CANDIDATE", confirmed: false, freshness: "producer_unverified", createdByPrincipalId: actor.principalId, createdAt: required(createdAt, "createdAt"), version: 1 };
    this.mailCandidates.set(item.id, item);
    return copy(item);
  }
  reviewMailCandidate(input: { id: string; workspaceId: string; candidateId: string; outcome: Exclude<MailCandidateReviewOutcome, "UNDONE">; accountId?: string | null; companyName?: string | null; reason?: string | null }, actor: V2Actor, reviewedAt: string): MailCandidateReview {
    assertStepUp(actor); assertWorkspace(actor.workspaceId, input.workspaceId);
    const candidate = this.getMailCandidate(input.workspaceId, input.candidateId);
    const history = [...this.mailCandidateReviews.values()].filter(item => item.candidateId === candidate.id).sort((left, right) => left.version - right.version);
    if (history.at(-1)?.outcome !== undefined && history.at(-1)?.outcome !== "UNDONE") throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_ALREADY_REVIEWED", "mail candidate already has an active review");
    if (input.outcome === "LINKED" && !input.accountId) throw new CustomerWorkOsV2Error("INVALID_INPUT", "linked review requires accountId");
    if (input.outcome === "NEW_ACCOUNT_CANDIDATE" && !input.companyName?.trim()) throw new CustomerWorkOsV2Error("INVALID_INPUT", "new account candidate requires companyName");
    const item: MailCandidateReview = { id: required(input.id, "review.id"), workspaceId: input.workspaceId, candidateId: candidate.id, outcome: input.outcome, accountId: input.accountId ?? null, companyName: input.companyName?.trim() || null, reason: input.reason?.trim() || null, reviewedByPrincipalId: actor.principalId, reviewedAt: required(reviewedAt, "reviewedAt"), undoOf: null, version: (history.at(-1)?.version ?? 0) + 1 };
    if (this.mailCandidateReviews.has(item.id)) throw new CustomerWorkOsV2Error("INVALID_STATE", "review id already exists");
    this.mailCandidateReviews.set(item.id, item); return copy(item);
  }
  /** Service-side LINK for a candidate nobody has reviewed yet. An owner's undo stays in the history, so it is never linked again. */
  autoLinkMailCandidate(input: { id: string; workspaceId: string; candidateId: string; accountId: string; senderDomain: string }, actor: V2Actor, reviewedAt: string): MailCandidateReview {
    assertWorkspace(actor.workspaceId, input.workspaceId);
    const candidate = this.getMailCandidate(input.workspaceId, input.candidateId);
    if (actor.kind !== "service" || candidate.createdByPrincipalId !== actor.principalId) {
      throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_WRITER_REQUIRED", "only the service that created the candidate may link it automatically");
    }
    if ([...this.mailCandidateReviews.values()].some(item => item.candidateId === candidate.id)) {
      throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_ALREADY_REVIEWED", "mail candidate already has a review");
    }
    const item: MailCandidateReview = { id: required(input.id, "review.id"), workspaceId: input.workspaceId, candidateId: candidate.id, outcome: "LINKED", accountId: required(input.accountId, "accountId"), companyName: null, reason: `SENDER_DOMAIN:${required(input.senderDomain, "senderDomain")}`, reviewedByPrincipalId: actor.principalId, reviewedAt: required(reviewedAt, "reviewedAt"), undoOf: null, version: 1 };
    this.mailCandidateReviews.set(item.id, item); return copy(item);
  }
  /** Service-side project link for a candidate already linked to an account. A project a person chose or corrected is never replaced. */
  autoMapMailCandidate(input: { id: string; workspaceId: string; candidateId: string; reviewId: string; engagementId: string }, actor: V2Actor, createdAt: string): MailWorkLink {
    assertWorkspace(actor.workspaceId, input.workspaceId);
    const candidate = this.getMailCandidate(input.workspaceId, input.candidateId);
    if (actor.kind !== "service" || candidate.createdByPrincipalId !== actor.principalId) {
      throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_WRITER_REQUIRED", "only the service that created the candidate may link it automatically");
    }
    const active = this.mailCandidateReviewHistory(input.workspaceId, candidate.id).at(-1);
    if (active?.outcome !== "LINKED" || active.id !== input.reviewId) {
      throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_REVIEW_NOT_ACTIVE", "a project link needs the active account link it was checked against");
    }
    const source = { workspaceId: candidate.workspaceId, provider: candidate.provider, mailbox: candidate.mailbox, sourceLocator: candidate.sourceLocator };
    if ([...this.mailWorkLinks.values()].some(item => item.workspaceId === source.workspaceId && item.provider === source.provider && item.mailbox === source.mailbox && item.sourceLocator === source.sourceLocator)) {
      throw new CustomerWorkOsV2Error("MAIL_ALREADY_MAPPED", "mail already has a project link");
    }
    const item: MailWorkLink = { ...source, id: required(input.id, "link.id"), sourceEventId: candidate.providerEventId, workItemId: required(input.engagementId, "engagementId"), linkedByPrincipalId: actor.principalId, correctionReason: null, linkStatus: "ACTIVE", version: 1 };
    this.mailWorkLinks.set(item.id, item);
    this.enqueue({ id: `outbox-link-${item.id}`, workspaceId: item.workspaceId, kind: "WORK_LINKED", workItemId: item.workItemId, sourceEventId: item.sourceEventId, linkId: item.id, status: "PENDING", createdAt, version: 1 });
    return copy(item);
  }
  undoMailCandidateReview(input: { id: string; workspaceId: string; candidateId: string; reviewId: string }, actor: V2Actor, reviewedAt: string): MailCandidateReview {
    assertStepUp(actor); assertWorkspace(actor.workspaceId, input.workspaceId);
    const candidate = this.getMailCandidate(input.workspaceId, input.candidateId);
    const history = [...this.mailCandidateReviews.values()].filter(item => item.candidateId === candidate.id).sort((left, right) => left.version - right.version);
    const active = history.at(-1);
    if (!active || active.id !== input.reviewId || active.outcome === "UNDONE") throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_REVIEW_NOT_ACTIVE", "only the latest active review can be undone");
    const item: MailCandidateReview = { id: required(input.id, "review.id"), workspaceId: input.workspaceId, candidateId: candidate.id, outcome: "UNDONE", accountId: null, companyName: null, reason: null, reviewedByPrincipalId: actor.principalId, reviewedAt: required(reviewedAt, "reviewedAt"), undoOf: active.id, version: active.version + 1 };
    this.mailCandidateReviews.set(item.id, item);
    // The automatic project link rested on this account link. A project a person chose stays.
    for (const link of this.mailWorkLinks.values()) {
      if (link.linkStatus !== "ACTIVE" || link.linkedByPrincipalId !== candidate.createdByPrincipalId || link.sourceEventId !== candidate.providerEventId || link.workspaceId !== candidate.workspaceId || link.provider !== candidate.provider || link.mailbox !== candidate.mailbox || link.sourceLocator !== candidate.sourceLocator) continue;
      const corrected: MailWorkLink = { ...link, linkStatus: "CORRECTED", correctionReason: `REVIEW_UNDONE:${item.id}`, version: link.version + 1 };
      this.mailWorkLinks.set(corrected.id, corrected);
      this.enqueue({ id: `outbox-correction-${corrected.id}-${corrected.version}`, workspaceId: corrected.workspaceId, kind: "WORK_LINK_CORRECTED", workItemId: null, sourceEventId: corrected.sourceEventId, linkId: corrected.id, status: "PENDING", createdAt: reviewedAt, version: 1 });
    }
    return copy(item);
  }
  getMailCandidate(workspaceId: string, candidateId: string): MailCandidate {
    const candidate = this.mailCandidates.get(required(candidateId, "candidateId"));
    if (!candidate) throw new CustomerWorkOsV2Error("MAIL_CANDIDATE_NOT_FOUND", "mail candidate not found");
    assertWorkspace(workspaceId, candidate.workspaceId);
    return copy(candidate);
  }
  mailCandidateReviewHistory(workspaceId: string, candidateId: string): MailCandidateReview[] {
    const candidate = this.getMailCandidate(workspaceId, candidateId);
    return [...this.mailCandidateReviews.values()].filter(item => item.candidateId === candidate.id).sort((left, right) => left.version - right.version).map(copy);
  }
  pendingMailOutbox(workspaceId: string): MailOutboxEvent[] {
    assertWorkspace(workspaceId, workspaceId);
    return sorted([...this.mailOutbox.values()].filter((item) => item.workspaceId === workspaceId && item.status === "PENDING"));
  }
  markMailOutboxEmitted(workspaceId: string, id: string): MailOutboxEvent {
    const item = this.mailOutbox.get(required(id, "outbox.id"));
    if (!item) throw new CustomerWorkOsV2Error("OUTBOX_NOT_FOUND", "mail outbox event not found");
    assertWorkspace(workspaceId, item.workspaceId);
    if (item.status === "EMITTED") return copy(item);
    const next: MailOutboxEvent = { ...item, status: "EMITTED", version: item.version + 1 };
    this.mailOutbox.set(item.id, next);
    return copy(next);
  }
  private enqueue(event: MailOutboxEvent): void { if (!this.mailOutbox.has(event.id)) this.mailOutbox.set(event.id, event); }
  exportState(): InboxState { return { schemaVersion: 1, events: sorted(this.events.values()), attachments: sorted(this.attachments.values()), links: sorted(this.links.values()), drafts: sorted(this.drafts.values()), mailWorkLinks: sorted(this.mailWorkLinks.values()), mailInboxReceipts: sorted(this.mailInboxReceipts.values()), mailOutbox: sorted(this.mailOutbox.values()), mailCandidates: sorted(this.mailCandidates.values()), mailCandidateReviews: sorted(this.mailCandidateReviews.values()) }; }
  hydrateState(input: InboxState): void { if (input.schemaVersion !== 1) throw new CustomerWorkOsV2Error("UNSUPPORTED_STATE", "unsupported inbox state"); this.events = mapValues(input.events, "sourceEvent"); this.attachments = mapValues(input.attachments, "attachment"); this.links = mapValues(input.links, "inboxLink"); this.drafts = mapValues(input.drafts, "inboxDraft"); this.mailWorkLinks = mapValues(input.mailWorkLinks ?? [], "mailWorkLink"); this.mailInboxReceipts = mapValues(input.mailInboxReceipts ?? [], "mailInboxReceipt"); this.mailOutbox = mapValues(input.mailOutbox ?? [], "mailOutbox"); this.mailCandidates = mapValues(input.mailCandidates ?? [], "mailCandidate"); this.mailCandidateReviews = mapValues(input.mailCandidateReviews ?? [], "mailCandidateReview"); }
  private event(workspaceId: string, id: string): SourceEvent { const item = this.events.get(id); if (!item) throw new CustomerWorkOsV2Error("SOURCE_EVENT_NOT_FOUND", "source event not found"); assertWorkspace(workspaceId, item.workspaceId); return item; }
}
