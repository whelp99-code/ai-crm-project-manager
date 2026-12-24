# CRM design

## 1. Atmosphere and identity
A quiet Korean business CRM for one owner. The project list answers four questions per row without a click:
which project, what happened last, what comes next and whose turn it is, and how much money is open.
It shares its tokens with the owner dashboard, so both read as one product.

## 2. Color
Tokens live in `app/crm.css` as `light-dark()` pairs: --bg, --side (navigation), --surface, --surface-2, --ink, --ink-2
(secondary text and control borders), --line, --primary, --on-primary, --primary-wash, --warn, --bad. Color marks actions,
the current stage and things that need attention, never decoration. Page modules map their local names to these tokens.

## 3. Typography
Pretendard Variable, served from `app/fonts` (SIL OFL), then the system Korean stack. Body 16px/1.6, page title 1.75rem
(1.5rem under 640px), group title 1.25rem, card title 1.0625rem, small text .875rem. Tabular numerals on amounts and dates.

## 4. Spacing and layout
Spacing 4/8/12/16/24/40px, panel radius 12px, control radius 8px, controls at least 44px high (38px inside a segmented control).
Layout: app shell with a 15rem sticky side navigation; under 900px it becomes a sticky top bar. Scroll owner: the document.
Layout: project list as rows of four columns, or a five-column board by stage; under 1180px two columns, under 640px one.
Layout: project detail as a stage strip, then 7/5 columns: next action and records on the left, summary and contacts on the right.
No page scrolls sideways at 390px. Login, mail review, account and quote pages keep their single-column panels.

## 5. Components
Reuse shell, panel, stack, status-row, status and meta classes.
Candidate card has heading, source description, evidence link, received/
record date, decision controls and disclosure history. Controls have
default/hover/press/focus/disabled states; pending work disables controls
immediately, errors are adjacent. Empty, loading and expired-session panels
are explicit. Confirm and discard are peer44px controls. Undo remains
visible for a current non-undone review; no destructive delete.
Login reuses the panel as a centered max480px card. Its labeled password and
masked OTP fields and peer buttons are48px high, with16px form gaps. Staged
password, OTP, busy, generic denial, lock, expired and unconfigured states use
the same tokens. Mobile controls use17px and secondary copy15px.

Layout: the optional email form stacks ID, password, sign-in and the alternate
OTP action in the same card. The server never pre-fills the operator address.

| State | Display and action | Request and exit |
| --- | --- | --- |
| Unconfigured | Setup notice, no credentials | None until configured |
| Ready / expired | Email and password, expiry alert if needed | Submit once or switch to OTP and clear secrets |
| Pending | Locked controls and progress | One POST, bounded by 10 seconds |
| Denied / unavailable | Keep ID, clear password, show retry guidance | Edit and resubmit |
| Admitted | Leave login | Open the project list |

### Projects, to-dos and customers
Stages are 문의, 제안, 계약, 수행, 청구, 완료, with 보류 and 실패 apart. Money is shown beside the stage, not as a stage.
A search covers every group, previous project names and other names of a company.

| State | Display and action | Request and exit |
| --- | --- | --- |
| Read failed | Says the data could not be read and that nothing changed | Reload |
| Nothing found | Says so and names what can be searched | Edit the search |
| No customer, amount or record | "확인 필요" in place of the value, never zero | Edit the project |
| Quiet for over 30 days | Days since the last record, in the warning color | A new record |
| Saving | Locked button | One POST with an idempotency key, bounded by 15 seconds |
| Changed elsewhere (409) | Keeps the typed values and explains the conflict | Reload and edit again |
| Result unknown | Says the save is unconfirmed and that a retry is safe | Same key again |
| Session ended | Keeps the typed values and asks for a login in a new window | Retry |
| Viewer account | No edit controls | None |

## 6. Motion and interaction
No decorative animation; retain instant native selection and clear disabled
pending state. Subtle100ms background transition only, reduced-motion
disables transition. Keyboard focus uses a 2px primary outline.

## 7. Depth and surface
Borders only. White cards on a near-white page; the pressed segment of a segmented control carries the only shadow.

## 8. Accessibility and accepted constraints
Korean labels for every input/select, semantic buttons/links, polite result
announcements and alert errors. No color-only statuses. Disclosure audit
history, safe HTTP(S) evidence links with noreferrer. Existing shell is
light-only; user scope requires1440/390 captures, not a theme redesign.
No dev dependencies or broad audit tooling are added under the explicit
related-check-only instruction. CRM-owned login collects a masked password and
either an email ID or a masked OTP. Neither password nor OTP is persisted
in browser storage, rendered in plain text or logged. The existing session
proof is HttpOnly; validated CSRF is obtained separately for review controls.

## 9. Quote, PO and renewal drafting
Use the same owner proof, panels, labels and 44px controls. Three numbered
sections follow the user's task order: quote/PO, source-contract renewal,
side-by-side comparison. Input money has no suggested/default values.
Two-column field groups collapse at 680px; BOM lines are editable fieldsets,
not a horizontally scrolling table. Saved quote and PO previews show exact
input amounts with source/approval state. Comparison pairs keep field labels
on both sides when stacked at 390px, and changed values use text plus a wash.

## 10. Account registration
Reuse the review panels, fields and 44px controls. One panel per new account:
name, optional mail domain, role checkboxes, register. A link fragment can
prefill several panels with the owner's memo; roles always start empty so the
owner chooses them. Success is a polite announcement and removes that panel;
a refused registration shows its alert inside that panel. Viewers see only the registered list.
