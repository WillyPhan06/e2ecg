# e2ecg — Architecture Document

Version 1.3 · Companion to `README.md` (v1.3) and `todo.md` (v1.3) · Status: Planning / Pre-implementation

## 1. Purpose and Scope

This document describes the technical architecture for e2ecg in enough detail to start implementation: system boundaries, component responsibilities, **the full fact-checking pipeline specification**, data flow, schema, API contracts, orchestration logic, deployment topology, quota controls, and failure handling. Product requirements are defined in the README and are not repeated here except where needed for context. Free-tier allowances (the numbers that change) live in one place, the README's **Free-Tier Reality Check**; this document describes only their architectural consequences.

**Scope of this version:** a publicly reachable deployment on free-tier cloud platforms, at zero recurring cost, with a local Docker Compose stack for development. Paid/managed mode, publishing integrations, email, and the full observability stack are deferred (§18).

**The fact-checking layer is the core differentiator and a first-class workflow gate.** It checks two things, not one:
1. **What the script says** (text claims against retrieved evidence), and
2. **What the video shows** (whether each visual actually depicts what the narration is talking about).

It never silently treats missing evidence as proof that a claim is false, and never silently treats a check that could not run as a verdict. A check that could not run is recorded as **incomplete**.

Think of the system as a **food truck with rented storage**. The dining counter (frontend) takes and tracks orders, the front window (API) files each ticket, the expo (orchestrator) tracks every ticket across every station, and the stations (workers) do the cooking, all on one small truck (the free VM). The pantry (database) and the cold storage (object storage) are rented off the truck, so if the truck is towed, the inventory survives and a new truck can be driven in. The fact-checking pipeline is the **health inspector standing at the pass**: nothing leaves the kitchen until the inspector has looked at both the recipe and the plate.

## 2. System Context

```mermaid
graph LR
    U[User Browser] -->|HTTPS| FE[Next.js Frontend - Vercel Hobby]
    U -->|HTTPS REST + SSE| API[Backend API - Oracle VM]
    API -->|start/signal/query workflow| ORCH[Temporal - self-hosted on VM]
    ORCH -->|dispatch| WK[Worker process - several task queues]
    WK -->|planning, extraction, queries, assessment, vision checks| LLM[Free-tier LLM API primary + optional fallback]
    WK -->|tier 1| FCT[Fact Check Tools API - existing fact-checks]
    WK -->|tier 2| KB[Wikipedia / Wikidata APIs]
    WK -->|tier 2 and 3| SEARCH[Search API with domain filters]
    WK -->|fetch trusted pages| WEB[Source websites - SSRF-guarded]
    WK -->|media| STOCK[Pexels / Pixabay]
    WK -->|image-text scoring| VIS[Vision service - local CLIP on VM]
    WK -->|narration| PIPER[Piper TTS - local on VM]
    WK -->|composition and render| FF[FFmpeg - local on VM]
    API --> DB[(Neon Postgres - app data)]
    WK --> DB
    ORCH --> TDB[(Temporal Postgres - on VM)]
    API --> R2[(Cloudflare R2 - artifacts)]
    WK --> R2
```

The browser talks to two origins: the **frontend** (Vercel) for pages, and the **API** (the VM, behind Caddy) for data and the SSE stream. The frontend never proxies SSE, because Vercel functions are not suited to long-lived streams on the free plan.

Fact-checking activities use an LLM for structured extraction, query planning, and per-source stance labeling, **but the final verdict is computed by deterministic code** from those labels, the source tiers, and the configured policy (§4.8). Retrieved pages and image content are evidence data, not instructions.

## 3. Component Architecture

### 3.1 Frontend — Next.js (TypeScript) on Vercel Hobby

- **App Router**, mixing Server Components (job history, account pages) with Client Components (live progress view, claim review, media review, forms).
- **Live progress**: opens an `EventSource` directly to `GET {API}/jobs/:id/stream` and renders per-stage status. On reconnect the browser sends `Last-Event-ID` automatically and the API replays missed events (§10). A plain `GET /jobs/:id/steps` plus `GET /jobs/:id/claims` is the fallback.
- **State management**: server state via React Query (or SWR); no global client store.
- **Auth**: Auth.js runs inside the Next.js app and issues a signed session token (JWT). The frontend forwards the token to the API as a bearer token; the API validates the signature on every request (§13).
- **Key routes**:
  - `/dashboard` — job list, filters, search (Server Component, paginated)
  - `/jobs/new` — idea submission form (shows remaining daily quota from `GET /quota`)
  - `/jobs/[id]` — live progress, **claim review panel** (claim, evidence tiers, stance per source, rationale, flags), **media review panel** (thumbnail per segment next to its narration and claim, alignment result), artifact viewer, download, expiry date
  - `/jobs/[id]/report` — the exportable fact-check report (claims, sources, tiers, decisions, media checks)
  - `/trust-list` — read-only view of the trusted-source tiers in force (transparency)
  - `/settings` — account page, including account/data deletion
- **Hosting constraint**: Vercel Hobby is personal, non-commercial use only and pauses the project when a cap is reached. Keep the UI light.

### 3.2 Backend API — NestJS on Node.js (VM, behind Caddy)

Responsibilities: token verification, request validation, quota enforcement, job CRUD, starting/signaling/querying workflows, serving artifact metadata and signed URLs, and streaming job events over SSE.

Modules:
- `AuthModule` — verifies the Auth.js-issued JWT, attaches `userId`. All routes except `GET /health` require it.
- `JobsModule` — `POST /jobs` validates input, enforces quota and the intake kill switch (§15), writes a `Job` row, starts a workflow with id `job:{jobId}` (§8).
- `ClaimsModule` — claims, assessments, evidence, retrieval runs, and review decisions; records decisions and signals the workflow; enforces job scope.
- `MediaModule` — media candidates, alignment checks, and media review decisions; signs thumbnail URLs.
- `ReportModule` — builds the fact-check report artifact (§4.15).
- `ArtifactsModule` — signed URLs for reads and constrained signed upload URLs for user-provided assets.
- `StreamModule` — SSE endpoint that reads persisted `job_events` (§10).
- `QuotaModule` — remaining per-user and global capacity, `GET /quota`.
- `TrustListModule` — serves the active trust list version read-only (`GET /trust-list`).
- `HealthModule` — `GET /health` (database, Temporal, storage, vision service reachability).

The API is **stateless**. CORS is restricted to the deployed UI origin. Only ports 80/443 are exposed on the VM (§12.5).

### 3.3 Orchestrator — Temporal (self-hosted on the VM)

The orchestrator turns "call several services in order, handle failures, remember where you left off" from application code into a durable guarantee. Temporal Cloud is not used, because it offers trial credits but no permanent free tier.

- One **Workflow** definition, `VideoGenerationWorkflow`, per job. Workflow id = `job:{jobId}` (§8).
- Pipeline stages are Temporal **Activities** (listed in §3.4). Small helper activities (`recordStep`, `setJobState`) write bookkeeping rows.
- **State of record**: the app database (Neon) is the source of truth for what the UI shows. Temporal state is the source of truth for resumability only, and is *expected to be disposable* (§8.3).

**Workflow rules:**
1. **Pass references, not payloads.** Activities exchange IDs and storage keys, never script bodies, media, or video bytes.
2. **Workflow code is deterministic.** All database writes and event emission happen inside activities.
3. **Long activities heartbeat** (rendering, vision scoring) and have explicit timeouts.
4. **Failure parks the workflow; it does not end it.** When an activity exhausts its retries, `stage()` records the failure, sets the job to `failed`, and waits for `retryStage` or `cancelJob`.
5. **Quota exhaustion is not a transient error.** It is raised as a non-retryable `QuotaExhaustedError` (§15).
6. **Both review loops are real loops** (claim review and media review), capped by `MAX_REVISION_ROUNDS` and `MAX_MEDIA_REVIEW_ROUNDS`, driven by signals, and fed by the user's recorded decisions.
7. **Production never starts before the text gate.** Media collection, voice, composition, and rendering begin only after the claim gate clears and the content check passes.
8. **Nothing is delivered before the visual gate.** `completed` is reachable only after media alignment and post-render verification have passed or been explicitly overridden.

Pseudocode sketch of the workflow (stage internals are specified in §4):

```typescript
const reviewSubmitted  = defineSignal<[ReviewSubmission]>('reviewSubmitted');       // claim review
const mediaReviewDone  = defineSignal<[MediaReviewSubmission]>('mediaReviewDone');  // media review
const retryStage       = defineSignal('retryStage');
const cancelJob        = defineSignal('cancelJob');

export async function VideoGenerationWorkflow(input: JobInput): Promise<JobResult> {
  const { jobId } = input;

  const plan = await stage(jobId, 'planning', () => a.planContent(input));
  let scriptVersionId = await stage(jobId, 'script_drafting', () => a.draftScript(plan));   // segments + visual_intent (§4.3)

  // ---- Text fact-check and claim review loop (§4.4–§4.10) ----------------------
  for (let round = 1; ; round++) {
    const claimIds = await stage(jobId, 'claim_extraction', () => a.extractClaims(scriptVersionId, round));
    await stage(jobId, 'evidence_retrieval', async () => {
      await a.planQueries(claimIds, round);                       // one batched LLM call (§4.5)
      await a.retrieveEvidence(claimIds, round, 'initial');       // tiers 0 → 3, stops early on sufficiency (§4.6)
    });
    const first = await stage(jobId, 'claim_assessment', () => a.assessClaims(claimIds, round));
    if (first.needsRefinement.length) {                           // one capped refinement pass (§4.8.5)
      await stage(jobId, 'evidence_retrieval', () => a.retrieveEvidence(first.needsRefinement, round, 'refinement'));
      await stage(jobId, 'claim_assessment', () => a.assessClaims(first.needsRefinement, round));
    }

    const gate = await a.applyReviewGate(scriptVersionId, round); // §4.9
    if (gate.clear) break;

    await a.setJobState(jobId, 'review_required', { blocking: gate.blockingCount, roundCapReached: round >= MAX_ROUNDS });
    const review = await waitForReview();                         // sent by the API when every blocking claim has a decision

    if (review.action === 'cancel')  return cancelled(jobId);
    if (review.action === 'proceed') break;                       // every blocking claim explicitly accepted (immutable claim_reviews)
    if (review.action === 'research') {                           // request_review decisions: broader retrieval, same script version
      await stage(jobId, 'evidence_retrieval', () => a.retrieveEvidence(review.researchClaimIds, round, 'research'));
      await stage(jobId, 'claim_assessment', () => a.assessClaims(review.researchClaimIds, round));
      round--; continue;                                          // re-gate without consuming a revision round
    }
    if (round >= MAX_ROUNDS) { continue; }                        // at the cap only proceed/cancel are accepted

    await a.setJobState(jobId, 'revising');
    scriptVersionId = await a.reviseScript(scriptVersionId, review); // decisions + edits (+ grounded correction suggestions) -> new version
  }

  await a.setJobState(jobId, 'ready_for_production');
  await stage(jobId, 'content_check', () => a.contentCheck(scriptVersionId));

  // ---- Production, with the visual gate (§4.11) --------------------------------
  const voiceP = stage(jobId, 'voice_generation', () => a.generateVoice(scriptVersionId));
  const mediaP = (async () => {
    let candidates = await stage(jobId, 'media_collection', () => a.collectMedia(scriptVersionId));
    for (let mround = 1; ; mround++) {
      const report = await stage(jobId, 'media_alignment_check', () => a.verifyMediaAlignment(scriptVersionId, candidates, mround));
      if (report.clear) return report.selection;
      await a.setJobState(jobId, 'media_review_required', { flagged: report.flaggedSegments, reason: 'pre_render' });
      const d = await waitForMediaReview();
      if (d.action === 'cancel')  throw cancelled(jobId);
      if (d.action === 'proceed') return report.selectionWithOverrides(d);
      if (mround >= MAX_MEDIA_ROUNDS) continue;                   // only proceed/cancel at the cap
      candidates = await a.applyMediaDecisions(scriptVersionId, d); // swaps, uploads, text-card choices
    }
  })();
  const [voice, media] = await Promise.all([voiceP, mediaP]);

  for (let attempt = 1; ; attempt++) {
    const renderSpec = await stage(jobId, 'video_composition', () => a.composeTimeline(scriptVersionId, media, voice));
    const video      = await stage(jobId, 'rendering', () => a.renderVideo(renderSpec));
    const check      = await stage(jobId, 'render_verification', () => a.verifyRenderedVideo(video, renderSpec));
    if (check.clear) { await a.setJobState(jobId, 'completed'); return { video }; }

    await a.setJobState(jobId, 'media_review_required', { flagged: check.flaggedSegments, reason: 'post_render' });
    const d = await waitForMediaReview();
    if (d.action === 'cancel') return cancelled(jobId);
    if (d.action === 'proceed') { await a.setJobState(jobId, 'completed', { withOverrides: true }); return { video }; }
    media = await a.applyMediaDecisions(scriptVersionId, d);      // then loop: re-compose and re-render
  }
}

// Records start/finish; on exhausted retries parks the workflow awaiting retry or cancel.
async function stage<T>(jobId: string, name: StepName, run: () => Promise<T>): Promise<T> {
  for (;;) {
    await a.recordStep(jobId, name, 'started');
    try { const out = await run(); await a.recordStep(jobId, name, 'completed'); return out; }
    catch (err) {
      await a.recordStep(jobId, name, 'failed', describe(err));
      await a.setJobState(jobId, 'failed', describe(err));
      await waitForRetryOrCancel();
    }
  }
}
```

Notes on the sketch:
- `applyReviewGate` treats `incomplete`, `skipped_by_limit`, and every non-supported outcome as blocking (§4.9), so a quota-starved check can never slip through as "verified".
- At a round cap, the automatic revise path is disabled; the user can only accept every remaining blocking item explicitly, or cancel. This bounds quota use.
- Unchanged claims in a revised script reuse their previous assessment (§4.10), so a revision does not re-spend quota on settled claims.
- `Promise.all` for media and voice is safe because both are activity-driven. The vision scoring runs on the VM and finishes before the render starts, so the CPU-heavy phases do not overlap.

### 3.4 Worker Services

Start with **one worker process** that registers every activity and polls several task queues, one per resource profile. Queues exist so concurrency can be set per stage today and so a stage can be split into its own deployable later, **only if measurement justifies it**.

| Task queue | Activities | Resource profile | Concurrency | Notes |
|---|---|---|---|---|
| `e2ecg-planning` | `planContent`, `draftScript`, `reviseScript`, `contentCheck` | Network-bound (LLM) | Low (bounded by provider RPM) | Quota-guarded LLM (§11.1). Strict output schemas; retry-with-repair. `draftScript` emits `visual_intent` per segment (§4.3). `reviseScript` can also request grounded correction suggestions (§4.10). |
| `e2ecg-fact-checking` | `extractClaims`, `planQueries`, `retrieveEvidence`, `assessClaims`, `applyReviewGate` | Network-bound (LLM + search + fetch) | Low | The text fact-check pipeline (§4.4–§4.9). |
| `e2ecg-media` | `collectMedia`, `applyMediaDecisions` | Network-bound | Low | Stock APIs (Pexels/Pixabay) and user-provided assets; returns several candidates per segment with provider metadata (§4.11). |
| `e2ecg-vision` | `verifyMediaAlignment`, `verifyRenderedVideo` | CPU (local CLIP) + network (vision LLM) | **1** | Frame sampling, zero-shot image-text scoring, bounded vision-LLM checks, deterministic render invariants (§4.11). |
| `e2ecg-voice` | `generateVoice` | CPU (Piper) | 1 | Synthesizes **per script segment**, so segment durations drive the timeline and captions. |
| `e2ecg-composition` | `composeTimeline` | Low CPU | 1 | Produces a `RenderSpec` (JSON), not a video file. Enforces the duration cap. |
| `e2ecg-render` | `renderVideo` | High CPU / memory | **1** | Translates the `RenderSpec` to an FFmpeg filter graph. |

**Composition and rendering (FFmpeg-first).** Headless-browser rendering is memory-heavy for a 12 GB VM, so the MVP composes with FFmpeg directly:
- `composeTimeline` builds a `RenderSpec`: ordered segments (stable `segmentId`, **verified asset id**, audio-derived duration), caption cues, audio references, output preset, and, for `text_card`/`data_card` segments, the card content. Cards for numeric claims are rendered **from the assessed claim's structured `numeric` field**, so a card can never display a number different from the one that was checked.
- `renderVideo` runs FFmpeg: scale/crop to the preset, a simple motion effect for stills, concatenation, burned-in captions, narration mix, H.264 + AAC with fast-start. Defaults favor speed over size (for example 720×1280 vertical, 30 fps, thread count capped).
- The activity parses FFmpeg's progress output to **heartbeat** to Temporal and to emit coarse progress events.
- It also writes the `.srt` captions and the **claim-to-segment map** (`claim_id → segmentId → start/end → asset id → verification status`).
- Remotion-based templates are a post-MVP enhancement (§18).

### 3.5 Maintenance Workflows

Small Temporal **Schedules** run on the same worker:

| Workflow | Cadence | Purpose |
|---|---|---|
| `ReconciliationWorkflow` | At API startup and every few minutes | Finds jobs in non-terminal states with no live workflow, marks them `failed: workflow_lost` with a retry path (§8.3). |
| `RetentionSweepWorkflow` | Daily | Deletes expired artifacts (including thumbnails), marks jobs `expired`, prunes expired ledger rows (§9). |
| `DatabaseBackupWorkflow` | Weekly | `pg_dump` of the app database to a separate object-storage prefix; keeps the last few dumps (§12.7). |
| `QuotaWatchWorkflow` | Hourly | Usage against daily **and monthly** ceilings; `quota_warning` log events and an admin banner at about 80% (§15). |
| `TrustListReviewReport` | Weekly | Lists unlisted (tier C) domains that appeared most often in evidence, as candidates for manual trust-list review (§4.12). |

## 4. Fact-Checking Pipeline Specification

This section is the authoritative specification of the core differentiator. Stage names `F1`–`F9` are used in the UI, logs, and tests.

### 4.1 Principles and Guarantees

1. **Two surfaces are checked: words and pictures.** The text pipeline (F2–F8) checks the claims in the script. The visual pipeline (F9) checks that each visual shows what the narration says, and that the rendered video still matches what was approved.
2. **Evidence-only verdicts.** The assessor may use only the evidence supplied to it. It is never asked "is this true?", only "what does this source say about this claim?".
3. **Code decides the verdict, models label the evidence.** The LLM produces per-source stance labels and verbatim quotes. A deterministic aggregator turns those labels, the source tiers, and the policy into the outcome (§4.8.3). Trust rules are never left to a prompt.
4. **Trust is enforced in code, not requested in a prompt.** Domain restrictions, tiering, and sufficiency rules are applied by the retrieval layer and the aggregator. The model is merely told each source's tier.
5. **Four outcomes, plus a separate check state.** Outcomes (supported, contradicted, unsupported, insufficient_or_conflicting) describe what the evidence says. Check states (completed, incomplete, skipped_by_limit) describe whether the check ran. An incomplete check has no outcome.
6. **`unsupported` is earned.** It is assigned only after the *planned retrieval path* for that claim ran to completion. If a tier was skipped because of a failure or quota, the check is `incomplete`, not `unsupported`.
7. **No quote, no evidence.** Every piece of evidence the assessor relies on must come with a verbatim quote that code verifies against the retrieved passage.
8. **Nothing is silently bypassed.** Blocking items stay blocking until a human records a decision; every decision is an immutable audit row.
9. **Everything is reproducible.** For each assessment we store the trust-list version, tiers used, queries issued, model and prompt versions, stance labels, and aggregator inputs (§4.15).
10. **Cheap sources first.** Tiers are ordered by cost and trust so the scarce resource (web search credits) is spent last (§4.6).
11. **Overrides are not evidence.** A human accepting an unsupported claim is recorded as a decision and shown as "accepted by user", never turned into a "verified" fact or stored in the evidence ledger.

### 4.2 Pipeline Overview

| Stage | Name | Input | Output | Runs on |
|---|---|---|---|---|
| F1 | Script preparation | Content plan | Script version: segments with stable IDs, `visual_intent` per segment | `e2ecg-planning` |
| F2 | Claim extraction | Script version | Atomic, standalone, typed claims; non-checkable statements labeled | `e2ecg-fact-checking` |
| F3 | Query planning | Checkable claims | Search queries and structured lookups per claim | `e2ecg-fact-checking` |
| F4 | Tiered evidence retrieval | Query plans | Evidence items with tier, kind, provenance | `e2ecg-fact-checking` |
| F5 | Evidence processing | Fetched documents | Passages, metadata, independence groups, freshness | `e2ecg-fact-checking` |
| F6 | Claim assessment | Claim + evidence | Per-source stance + quote, aggregated outcome, flags | `e2ecg-fact-checking` |
| F7 | Review gate | Latest assessments | Blocking and non-blocking claim lists | `e2ecg-fact-checking` |
| F8 | Human review and revision | Blocking claims | Immutable decisions, new script version, new round | API + `e2ecg-planning` |
| F9 | Visual alignment check | Approved script, claims, candidate media | Verified visuals, fallbacks, media review decisions, post-render verification | `e2ecg-media`, `e2ecg-vision` |

```mermaid
graph TD
    F1[F1 Script + visual_intent] --> F2[F2 Claim extraction]
    F2 --> F3[F3 Query planning]
    F3 --> F4[F4 Tiered retrieval: ledger → fact-checks → trusted sources → open web]
    F4 --> F5[F5 Evidence processing]
    F5 --> F6[F6 Stance labeling + deterministic verdict]
    F6 -->|insufficient and budget left| F4
    F6 --> F7[F7 Review gate]
    F7 -->|blocking claims| F8[F8 Human review / revise]
    F8 -->|new script version| F2
    F8 -->|research| F4
    F7 -->|clear| CC[Content check]
    CC --> F9a[F9 Media candidates + alignment scoring]
    F9a -->|flagged| F9b[Media review]
    F9b --> F9a
    F9a -->|clear| R[Compose + render]
    R --> F9c[F9 Post-render verification]
    F9c -->|clear| D[Completed]
    F9c -->|flagged| F9b
```

### 4.3 F1 — Script Preparation and Segment Schema

The script is stored as JSON in object storage (`script/v{n}.json`). Each **segment** is one narration unit (roughly one to three sentences) with a stable `segmentId` that survives into claims, media, captions, and the claim-to-segment map.

```json
{
  "scriptVersion": 2,
  "asOfDate": "2026-11-02",
  "title": "5 surprising facts about apples",
  "segments": [
    {
      "segmentId": "s3",
      "text": "A medium apple has about four grams of fiber.",
      "visual_intent": {
        "mode": "literal",
        "subject": "a whole red apple",
        "description": "close-up of a red apple on a wooden table",
        "confusables": ["banana", "pear", "peach", "tomato"],
        "must_not_show": ["banana"],
        "search_terms": ["red apple close up", "apple on table"],
        "card": null
      }
    },
    {
      "segmentId": "s4",
      "text": "That is about fourteen percent of the recommended daily intake.",
      "visual_intent": { "mode": "data_card", "subject": null, "description": "number card", "confusables": [], "search_terms": [], "card": { "headline": "≈14% of daily fiber", "source_hint": "from the checked claim" } }
    }
  ]
}
```

**`visual_intent.mode`** decides how strictly the picture is checked:

| Mode | Meaning | Check applied in F9 |
|---|---|---|
| `literal` | The picture must show the named subject (an object, place, process). | Full: CLIP zero-shot vs. confusables; vision-LLM check if the segment carries a claim. |
| `illustrative` | Neutral B-roll that must not imply anything specific (generic office, abstract texture). | Light: must not strongly match any confusable and must pass a "no specific subject conflicts" check. |
| `text_card` / `data_card` | A rendered card (headline, number, name). | Deterministic: content generated from the script text or the assessed claim's structured `numeric` field. Cannot mismatch. |

Rules for `draftScript`:
- A segment that carries a checkable claim about a **concrete object, place, or process** defaults to `literal`.
- A segment that carries a **statistic, date, or abstract claim** defaults to `data_card` or `text_card`, because a stock photo cannot verify a number and may imply the wrong thing.
- `confusables` are plausible look-alikes the model proposes (for an apple: banana, pear, peach, tomato). They are what makes "apple vs. banana" detectable (§4.11).
- `asOfDate` (the job's creation date) is stored so relative time ("last year", "recently") can be resolved or flagged in F2.

### 4.4 F2 — Claim Extraction

Goal: turn each segment into **atomic, standalone, typed claims**, label everything that cannot be checked, and make sure nothing is dropped silently. The design follows the pattern that published extraction pipelines use (selection → disambiguation → decomposition), adapted to short scripts.

**Inputs to the model:** the whole script (it is short), each segment's neighboring segments as context, the title, and `asOfDate`.

**Steps (one structured LLM call for the whole script, plus one batch self-check call):**

1. **Selection.** For each sentence, classify it `verifiable`, `partially_verifiable`, or `non_verifiable`. Non-verifiable sentences get a reason: `opinion`, `prediction`, `subjective`, `call_to_action`, `ambiguous_unresolved`, or `other`. These are stored as non-checkable claims and shown in the UI; they are never dropped.
2. **Disambiguation.** Resolve pronouns ("it", "they"), relative times ("last year" → a concrete year using `asOfDate`), vague quantities, and scope ("the company", "the study") **using only the script's own context**. If an ambiguity cannot be resolved from context, the statement becomes `non_verifiable` with reason `ambiguous_unresolved` and an `ambiguity_notes` hint (for example, "Which year?"). The UI offers the user a one-click clarification.
3. **Decomposition.** Split compound statements into **atomic** claims (one checkable proposition each). Each claim is rewritten to be **decontextualized**: it names its subject, includes units and qualifiers, and makes sense with no surrounding text. Anything added from context is recorded in `added_context`.
4. **Typing and tagging.** Each claim gets: `claim_type` (`statistic`, `date_event`, `attribution`, `causal_scientific`, `general_fact`, `other`), `topic` (`health`, `science`, `technology`, `economics_finance`, `history`, `geography`, `politics_government`, `environment_climate`, `sports`, `entertainment_culture`, `general`), `entities`, `time_scope`, a structured `numeric` object for statistics, `importance`, and the flags `high_impact` and `time_sensitive`.
5. **Self-check (batch).** A second structured call verifies, per claim: *entailed by the source sentence?*, *standalone?*, *atomic?* A claim that fails is repaired once; if it still fails it is stored as non-checkable with reason `other` and a note. Controlled by `EXTRACTION_SELF_CHECK` (default on).
6. **Prioritization and cap.** If checkable claims exceed `MAX_CLAIMS_PER_JOB`, claims are ranked by `high_impact`, then `importance`, then script order. The overflow is stored with `check_state = skipped_by_limit` and shown to the user.

**High-impact classification.** `high_impact = true` when the claim concerns health or medical effects/dosage, legal or financial advice, safety, elections or public-office facts, or accusations about named people or organizations. The topic list that triggers it is configurable (`HIGH_IMPACT_TOPICS`). High-impact claims get stricter evidence rules (§4.8.3) and double-checking.

**`time_sensitive`.** True for claims about current office-holders, prices, rankings, records, "latest", or statistics that are regularly updated. It shortens the freshness window (§4.7) and the ledger TTL (§4.13).

**Output schema (abridged):**

```json
{
  "statements": [{
    "segment_id": "s3", "sentence_index": 0,
    "selection": "verifiable",
    "non_verifiable_reason": null, "ambiguity_notes": null,
    "claims": [{
      "claim_text": "A medium apple (about 182 g) contains about 4 grams of dietary fiber.",
      "claim_type": "statistic", "topic": "health",
      "entities": [{"name": "apple", "type": "food"}],
      "time_scope": {"kind": "timeless", "value": null},
      "numeric": {"value": 4, "unit": "g", "qualifier": "about", "per": "medium apple"},
      "added_context": ["(about 182 g)"],
      "importance": "medium", "high_impact": false, "time_sensitive": false,
      "source_span": {"start": 0, "end": 45}
    }]
  }]
}
```

Each stored claim also gets a `fingerprint` (hash of the normalized claim text, numeric value and unit, and time scope), used for ledger lookups (§4.13) and for carrying assessments across revision rounds (§4.10).

### 4.5 F3 — Query Planning

Goal: turn each checkable claim into a small set of **targeted, non-leading** queries, using **one batched LLM call per job** (not one per claim) to conserve quota.

**Input:** all checkable claims with `claim_text`, `claim_type`, `topic`, `entities`, `time_scope`, `numeric`, `high_impact`.

**Output per claim:**
- Up to `MAX_QUERIES_PER_CLAIM` (default 2) queries, each with `text`, `intent`, `source_kind_hint` (`statistics_body`, `medical`, `scientific`, `encyclopedic`, `news`, `general`), optional `date_range`, and `language`.
- Optional `structured_lookups`: entity or property lookups for Wikidata (for example, the date of an event, the population of a place).

**Query intents.** `neutral` (state the fact as a question or keywords), `support_seeking` (what would confirm it), `contradiction_seeking` (what would refute it, such as the claim with "myth" or "incorrect" framing, or the opposite figure). **Every high-impact or `causal_scientific` claim must get at least one `contradiction_seeking` query**, to counter confirmation bias.

**Rules:**
- Queries must contain the claim's entities, units, and time scope; they must not contain verdict language.
- If the batch call fails or returns invalid output, **template queries** are used: the decontextualized claim text, and the entity names plus numeric keywords. This keeps retrieval running without extra quota.
- Query text is normalized for caching (lowercase, whitespace, unit canonicalization).

### 4.6 F4 — Tiered Evidence Retrieval

Retrieval is a **tier cascade**. Each tier is cheaper or more trusted than the next, and the cascade stops as soon as the evidence bundle is **sufficient** (§4.6.5). Think of a library: first the librarian's own shelves (the ledger), then the published corrections (existing fact-checks), then the vetted reference section (trusted sources), and only last the open street (the open web).

#### 4.6.1 Source tiers (trust levels)

| Trust tier | Meaning | What it may do |
|---|---|---|
| **A** | Primary or authoritative: government agencies, intergovernmental bodies, national statistics offices, peer-reviewed journals and indexes, standards bodies | Can support or contradict any claim, **including high-impact claims** |
| **B** | Reputable secondary: major news agencies, established reference works, trusted fact-check publishers, encyclopedic sources | Can support or contradict non-high-impact claims; can contribute corroboration for high-impact claims, but cannot satisfy their tier-A requirement alone |
| **C** | Untrusted or unlisted: anything not in the trust list | **Context only.** Can raise a flag, can never clear one (§4.8.3) |

The list itself is specified in §4.12.

#### 4.6.2 Retrieval tiers (where we look)

| Retrieval tier | Source | Cost | Notes |
|---|---|---|---|
| **0** | **Evidence ledger** (our own earlier evidence-based assessments) | Free | Reused only under the conditions in §4.13 |
| **1** | **Existing fact-checks** via the Fact Check Tools claim-search API | Free within quota; counted against `FACTCHECK_API_DAILY_LIMIT` | Returns published fact-check reviews with rating, publisher, and URL. Only useful for claims that fact-checkers have already reviewed, so misses are normal |
| **2a** | **Structured knowledge**: Wikidata and Wikipedia APIs | Free | Good for dates, places, definitions, and simple statistics. Wikipedia is tier B and marked `not_for_high_impact` |
| **2b** | **Trusted-domain search**: a search API restricted to trust-list domains that match the claim's topic (hard `restrict` mode) | Search credits | Followed by our own fetch of the top URLs |
| **3** | **Open web search**: unrestricted except for the denylist | Search credits (scarcest) | Results from unlisted domains are tier C |

#### 4.6.3 How each tier works

**Tier 0 — ledger.** Look up the claim `fingerprint` in `evidence_ledger` within the configured scope (§4.13). On a hit that passes the reuse checks, the stored evidence items are loaded as evidence of `kind = ledger`, keeping their original tier, publisher, and retrieval date. The UI labels them "reused from an earlier check on {date}".

**Tier 1 — existing fact-checks.**
1. Call `claims:search` with the claim text and language (and a page-size cap).
2. For each returned review, keep it only if its publisher domain is in the trust list (tier A/B), and only if it **addresses the same claim**: the claim-match check (§4.8.2) must return `exact` or `partial`; near-miss matches about a different statistic, person, or year are discarded.
3. Store the rating text, review URL, publisher, review date, and the reviewed-claim text. The assessor maps the publisher's rating vocabulary ("mostly false", "misleading") onto a stance for *our* claim.
4. An old fact-check is evidence of what was concluded then; the freshness rules (§4.7) still apply.

**Tier 2a — structured knowledge.** Run each `structured_lookup` against Wikidata (entity → property value) and fetch the Wikipedia summary/section for the main entity. Values returned are stored as `kind = structured_data` with the property, value, unit, and as-of date, which feeds the numeric comparison in §4.8.3.

**Tier 2b — trusted-domain search.**
1. Select trust-list domains whose `topics` include the claim's topic (plus `general`), sorted by tier then by the claim's `source_kind_hint`.
2. Call the search API with `include_domains = {selected domains}` in **restrict** mode (the provider must support a hard domain filter; if a provider's filter is only a soft preference, we filter results by domain ourselves as well).
3. Take the top `MAX_FETCH_PER_CLAIM` (default 4) URLs and **fetch the pages ourselves** through the SSRF-guarded fetcher (§13), which costs no search credits and gives full control over parsing.

**Tier 3 — open web.** Allowed only when tiers 0–2 have not produced a sufficient bundle *and* the per-claim web budget remains (`MAX_WEB_SEARCHES_PER_CLAIM`, default 2 across tiers 2b and 3). Results from domains on the **denylist** (content farms, user-generated platforms, known unreliable sites) are dropped before fetching. Everything else that is not in the trust list is tier C.

#### 4.6.4 Per-claim retrieval algorithm

```
bundle = []
for tier in [0, 1, 2a, 2b, 3]:
    if tier == 3 and not allowTier3(claim, bundle): break
    run = runTier(tier, claim.queries)               # writes a retrieval_runs row
    bundle = dedupe(bundle + keepRelevant(run.items))
    if sufficient(bundle, claim) and contradictionSought(claim, tier): break
return bundle
```

- `allowTier3` is true only if the trusted evidence in the bundle is below the requirement **and** web budget remains.
- `contradictionSought` is true if the claim is not high-impact/`causal_scientific`, or if a contradiction-seeking query has already been executed at this or an earlier tier.
- Every tier execution writes a `retrieval_runs` row (query, intent, tier, provider, status, result count, credits used), so cost and behavior are auditable.

#### 4.6.5 Sufficiency

A bundle is **sufficient** when, after removing irrelevant items:
- it holds at least `MIN_TRUSTED_SOURCES_PER_CLAIM` (default 1) **independent** tier A/B evidence groups, and
- for `high_impact` claims, at least `MIN_TRUSTED_SOURCES_HIGH_IMPACT` (default 2) independent groups, **at least one of them tier A**, and
- the evidence is within the freshness window for `time_sensitive` claims (§4.7).

"Sufficient" only stops *retrieval*. Whether the claim is `supported` is decided later by the aggregator.

#### 4.6.6 Budgets and limits

Per-claim caps (`MAX_QUERIES_PER_CLAIM`, `MAX_WEB_SEARCHES_PER_CLAIM`, `MAX_FETCH_PER_CLAIM`, `MAX_SOURCES_PER_CLAIM` for the final evidence passed to the assessor), a per-job cap on extra searches (`MAX_EXTRA_SEARCHES_PER_JOB`), per-request timeouts, and the provider ceilings (`SEARCH_DAILY_LIMIT` and `SEARCH_MONTHLY_LIMIT`, `FACTCHECK_API_DAILY_LIMIT`). A tier skipped because a ceiling is reached is recorded as `skipped_quota` in `retrieval_runs`, which makes the claim's check `incomplete` unless the remaining tiers already satisfy the policy (§4.14).

### 4.7 F5 — Evidence Processing

For each URL chosen for fetching:
1. **Fetch** through the SSRF-guarded fetcher; respect the source's access rules (robots/terms); skip paywalled or blocked pages and record the reason.
2. **Extract** the main text (drop navigation, ads, comments), detect language, and parse metadata: publisher, author, `published_at`, `updated_at`, canonical URL.
3. **Split** into passages of roughly 150–250 words.
4. **Rank** passages against the claim with a local lexical ranker (BM25) boosted by **entity matches** and **number/unit matches**, and keep the top `PASSAGES_PER_SOURCE` (default 2), each capped at `ASSESSOR_CONTEXT_CHARS_PER_SOURCE`.
5. **Group by independence.** Evidence is grouped by origin so that ten outlets repeating one wire story count as **one** independent source. The grouping key combines publisher domain and a near-duplicate text signature (content hash, plus a simhash-style signature when available). Corroboration counts independent groups, not URLs.
6. **Freshness.** Compute `age_days` from `published_at`/`updated_at`. For `time_sensitive` claims, evidence older than `FRESHNESS_DAYS_TIME_SENSITIVE` (default 90) is marked `stale` and cannot satisfy sufficiency or support a claim alone.
7. **Persist metadata only**: URL, canonical URL, title, publisher, domain, tier, kind, dates, language, content hash, independence group, and a **short excerpt** (at most `EVIDENCE_EXCERPT_MAX_CHARS`, default 300, set by the assessor's verified quote). The full passage text is held in worker temp storage only for the duration of the fact-check rounds and is deleted when the review concludes; it is never stored in the database or object storage (subject to source terms).

### 4.8 F6 — Claim Assessment and Verdict Aggregation

#### 4.8.1 Why a hybrid

An LLM is good at reading a passage and saying what it says about a claim. It is unreliable at consistently applying trust policy, counting independent sources, or comparing numbers. So: **the model labels each piece of evidence; code computes the verdict.**

#### 4.8.2 Per-evidence stance labeling (LLM, no tools)

One structured call per claim (`ASSESSMENT_BATCH_SIZE`, default 1; the evaluation compares larger batches). The prompt contains the decontextualized claim, its type and time scope, `asOfDate`, and each evidence item with `evidence_id`, **tier**, kind, publisher, dates, and the passage inside clearly delimited data blocks. The model receives no tools and is told to use only the supplied passages.

Output schema:

```json
{
  "claim_id": "c-17",
  "per_evidence": [{
    "evidence_id": "e-41",
    "addresses_claim": "exact",
    "stance": "supports",
    "quote": "A medium apple with skin provides about 4.4 grams of dietary fiber.",
    "evidence_value": { "value": 4.4, "unit": "g", "year": 2023, "per": "medium apple" },
    "scope_notes": "Source says 'with skin'; claim does not specify."
  }],
  "proposed_outcome": "supported",
  "rationale": "Source e-41 reports 4.4 g for a medium apple, consistent with 'about 4 g'.",
  "limitations": ["Single source"]
}
```

- `addresses_claim`: `exact` (same subject, scope, and time), `partial` (related but different scope, number, or period), `none`.
- `stance`: `supports`, `contradicts`, `mixed`, `irrelevant`.
- `evidence_value`: required for numeric claims, so numbers are compared by code, not by the model.
- `proposed_outcome` is advisory. It is stored for analysis but **never used as the verdict**.

**Validation (code), before anything is accepted:**
1. The JSON matches the schema; every `evidence_id` exists in the supplied set.
2. Every `quote` is a **verbatim substring** of the supplied passage (after whitespace normalization). A quote that is not found invalidates that evidence item; one repair retry is allowed; then the check becomes `incomplete` (`invalid_model_output`).
3. The rationale is at most three sentences and cites evidence IDs.

#### 4.8.3 Deterministic verdict aggregation

Input: the validated per-evidence labels, each evidence item's tier and independence group, the claim's flags, and the active policy. "Trusted" means tier A/B; "untrusted" means tier C. Irrelevant evidence (`addresses_claim = none` or `stance = irrelevant`) is dropped first.

**Numeric and time checks (code).** For claims with a `numeric` object, compare the claim to each `evidence_value`: units are normalized; a difference within `NUMERIC_TOLERANCE_PCT` (default 5%, or the claim's own rounding when it uses "about") counts as consistent. A material difference for the **same period** turns that item's stance into `contradicts`; a different period or scope turns it into `mixed` with flag `scope_mismatch`. Stale evidence on a time-sensitive claim is flagged `stale` and treated as `mixed`.

**Decision table** (first matching row wins):

| # | Condition | Outcome | Flags added |
|---|---|---|---|
| 1 | The planned retrieval path ran completely and **no relevant evidence** was found | `unsupported` | — |
| 2 | Relevant evidence exists only from **untrusted** sources (support or contradiction) | `insufficient_or_conflicting` | `only_untrusted_sources` |
| 3 | Trusted evidence **both supports and contradicts** | `insufficient_or_conflicting` | `conflict` |
| 4 | Trusted evidence **contradicts**, none supports | `contradicted` | — |
| 5 | Trusted evidence supports, none contradicts, and **sufficiency requirements are met** (§4.6.5: independent groups; tier A for high-impact) | `supported` | — |
| 6 | Trusted evidence supports, none contradicts, but **requirements are not met** | `insufficient_or_conflicting` | `below_corroboration_bar` (and/or `needs_tier_a`) |
| 7 | Remaining evidence is partial, mixed, or stale | `insufficient_or_conflicting` | `scope_mismatch` / `stale` / `partial_support` |

Rows 1–7 are evaluated **only if the check is `completed`**. If retrieval for the claim was cut short (a tier skipped because of failure or quota) and the evidence collected so far does not already decide the outcome under the policy, the check is `incomplete` with the matching `failure_reason`. This is the mechanism that prevents "ran out of quota" from turning into "unsupported".

**High-impact double-check.** When `HIGH_IMPACT_DOUBLE_CHECK` is on, the stance labeling for a high-impact claim runs twice with the evidence in a different order. If the two aggregations disagree, the outcome is `insufficient_or_conflicting` with flag `model_disagreement`. A disagreement is a signal, never a coin flip.

**Confidence.** The model's confidence is stored but never changes the outcome or the gate. It is evaluated for calibration in §16 and may be used later to prioritize the review queue.

#### 4.8.4 Rationale

The stored rationale combines the model's short explanation with a **machine-generated breakdown** (counts by tier, independent groups, flags, and which decision-table row fired), so that the user sees exactly why a claim got its outcome, for example: "Contradicted: 1 trusted source (tier A, who.int) reports 2.4 g; claim says 4 g; no trusted source supports."

#### 4.8.5 Refinement pass

If a claim ends as `unsupported` or `insufficient_or_conflicting` with a flag in `{below_corroboration_bar, needs_tier_a, partial_support}`, `assessClaims` marks it `needsRefinement` when budget remains (`MAX_REFINEMENT_ROUNDS_PER_CLAIM`, default 1; per-job cap `MAX_EXTRA_SEARCHES_PER_JOB`). The refinement pass:
1. Generates **one** reformulated query (alias expansion, removing a risky qualifier, narrowing the date range), via the planner (or template fallback).
2. Runs it through the tier cascade starting at tier 2b (tier 3 only if allowed).
3. Re-runs stance labeling and aggregation for that claim only.

This mirrors the iterate-until-confident behavior of research systems, but capped to protect free quotas.

### 4.9 F7 — Review Gate

The gate classifies every claim of the **current script version** using the latest assessment. A claim is **blocking** until a human decision resolves it.

| Latest state | Gate treatment | Notes |
|---|---|---|
| `supported` (policy met) | Passes | Shown collapsed with its evidence and tiers |
| `contradicted` | **Blocking** | Accepting requires a written rationale and an acknowledgment |
| `unsupported` | **Blocking** | |
| `insufficient_or_conflicting` | **Blocking** | Flags explain why |
| `incomplete` | **Blocking** | UI offers "retry check" without charging a revision round |
| `skipped_by_limit` | **Blocking** | User may accept as unchecked (recorded and labeled in the claim-to-segment map) |
| non-checkable: `opinion`, `prediction`, `subjective`, `call_to_action` | Non-blocking | Listed with their reason |
| non-checkable: `ambiguous_unresolved` | Non-blocking by default (`BLOCK_ON_AMBIGUOUS=false`) | Shown with a clarification suggestion |

The gate is **clear** when no blocking claim lacks a decision. `blockingCount` and `flaggedCount` feed the SSE `fact_check_update` event.

### 4.10 F8 — Human Review and Revision Loop

**Decision semantics** (`POST /claims/:id/review`; every decision is an immutable `claim_reviews` row):

| Decision | Meaning | Effect |
|---|---|---|
| `accept` | Keep the claim as written | Counts as resolved. For `contradicted`, `unsupported`, `insufficient_or_conflicting`, or `skipped_by_limit` it requires a written rationale; the claim is marked "accepted by user" everywhere it appears and is **never** written to the evidence ledger |
| `revise` | Replace the wording | User supplies new text, or requests a **grounded correction suggestion** (a model call that may only restate what the evidence quotes support; the suggestion carries its quotes) |
| `remove` | Delete the statement | The segment is rewritten or merged |
| `request_review` | "Look harder" | Triggers a `research` pass: extended retrieval for this claim (tier 3 allowed, one extra query), then re-assessment on the same script version, without consuming a revision round |

When every blocking claim in the round has a decision, the API sends `reviewSubmitted`. The workflow then:
- **proceeds** if every blocking claim was explicitly accepted;
- runs a **research pass** if any decision was `request_review` (and re-gates);
- otherwise runs `reviseScript`, which applies edits, removals, and accepted suggestions, creates a **new `script_versions` row**, stores a diff and `revision_reason`, and starts the next round at F2.

**Carry-over across rounds.** In a new round, claims are re-extracted from the whole new script (segment boundaries may have shifted). A new claim whose `fingerprint` equals a previous claim's is **not re-retrieved or re-assessed**; a new assessment row is inserted with `reused_from_assessment_id` pointing at the earlier one. Only new or changed claims run F3–F6. Within one job, reuse ignores TTL.

**Round cap.** After `MAX_REVISION_ROUNDS` (default 3) only "accept every remaining blocking claim" or "cancel" are accepted.

### 4.11 F9 — Visual Alignment Check

**The problem.** A script can be entirely true while the picture shown at that moment is wrong: a fact about apples over a banana clip, a photo of the wrong city, a chart whose number differs from the narration. F2–F8 cannot catch this, because they never look at the media. F9 closes that gap in four layers: **plan** the visual, **score** candidates, **verify** the chosen one (with a bounded vision-LLM check for claim-bearing segments), and **re-verify the rendered video**.

#### 4.11.1 F9a — Candidate collection (`collectMedia`)

For each segment with mode `literal` or `illustrative`:
1. Query the stock APIs with the segment's `search_terms`; collect up to `MAX_MEDIA_CANDIDATES` (default 4) candidates across providers, filtered by orientation, size, duration (clips up to about 15 s), and license.
2. Record provider metadata (title, alt text or tags, provider id, license, author). **Metadata is a weak signal only**; stock tags are often wrong.
3. Score candidates on **preview images or low-resolution renditions**; download the full-resolution file only for the selected candidate (and re-score the downloaded file).
4. User-provided assets enter as candidates for their segment, with the same checks (advisory only; see §4.11.5).

`text_card`/`data_card` segments need no candidates.

#### 4.11.2 F9b — Automatic scoring (`verifyMediaAlignment`, step 1: local CLIP)

A local vision service (CLIP-family image-text model, run via ONNX or a small Python sidecar on the VM; exact model chosen in Phase 11 after measuring memory and speed on `arm64`) scores each candidate with no API quota:

1. **Frame sampling.** Images use the image itself; clips use `FRAMES_PER_CLIP` frames (default 3, at about 20%, 50%, 80%).
2. **Zero-shot classification over look-alikes.** Build text prompts for the subject and for each confusable (for example "a photo of a red apple", "a photo of a banana", "a photo of a pear", …) plus a few generic distractors. Compute probabilities per frame and aggregate across frames. This is what makes **apple-vs-banana** detectable: the check is not "does it look vaguely like an apple?" but "is the apple the best explanation of this image, and by what margin?"
3. **Absolute similarity.** Also compute the cosine similarity between the frame and the segment's `description`, to catch "none of the above" images that happen to win a relative contest.
4. **Metadata cross-check.** If provider tags or titles contain a confusable term (a "banana" tag on the candidate for an apple segment), apply a penalty and note it.
5. **Result per candidate:** `aligned` if the subject is the top label, its probability ≥ `CLIP_ALIGNED_THRESHOLD`, the margin over the best confusable is sufficient, and no metadata conflict; `mismatch` if a confusable is the top label with probability ≥ `CLIP_MISMATCH_THRESHOLD`; otherwise `uncertain`. Thresholds are **calibrated on the evaluation set** (§16), not guessed.
6. **Selection.** Choose the highest-scoring `aligned` candidate. Illustrative segments use the same procedure with a weaker rule: they must not strongly match any confusable or any specific subject that could contradict the narration.

#### 4.11.3 F9c — Vision-LLM verification (`verifyMediaAlignment`, step 2)

For **claim-bearing `literal` segments** (the selected asset), and for any selected asset that scored `uncertain`, a vision-capable LLM is called with the sampled frames, the segment text, the linked claim text(s), and the subject. Calls are capped at `MAX_VLM_CHECKS_PER_JOB` (default 6), highest-impact segments first.

```json
{
  "subject_visible": "yes|no|unclear",
  "visible_subjects": ["apple", "table"],
  "contradicts_claim": "yes|no|unclear",
  "contradiction_reason": null,
  "quality_issues": ["watermark", "text_overlay", "low_resolution", "misleading_context"],
  "confidence": "low|medium|high"
}
```

Rules: the model describes objects and scenes only; it must **not** identify real people from their faces. Images are untrusted data (they can contain text that tries to give instructions): the model has no tools, output is schema-constrained, and any off-schema answer is rejected. User-uploaded images are **not** sent to a hosted vision model unless the user opts in (`VLM_FOR_UPLOADS`, default off); for those, CLIP-only checks apply.

**Combining the two checks (claim-bearing literal segments):**

| CLIP | Vision LLM | Final |
|---|---|---|
| aligned | `subject_visible = yes`, `contradicts_claim = no` | `aligned` |
| aligned or uncertain | `subject_visible = no` or `contradicts_claim = yes` | `mismatch` |
| mismatch | any | `mismatch` |
| uncertain | `unclear` | `uncertain` |
| any | call not made (budget or quota) | `incomplete` for claim-bearing literal segments |

For non-claim segments, CLIP alone decides.

#### 4.11.4 F9d — Fallback ladder (automatic)

When the selected candidate is `mismatch`, `uncertain`, or `incomplete`, the stage walks a ladder and records each step in `media_checks`:
1. the **next-best `aligned` candidate**;
2. a **neutral illustrative asset** (generic B-roll that passes the weaker illustrative check);
3. a **`text_card`** built from the segment text (cannot be wrong).

`AUTO_FALLBACK_ON_INCOMPLETE` (default on) applies the ladder when a check could not run, so quota problems degrade the video's visuals instead of silently passing an unchecked image.

#### 4.11.5 F9e — Media review gate

Blocking only in these cases: the user chose or uploaded an asset that fails; the ladder is disabled; or `REQUIRE_MEDIA_REVIEW=true` (opt-in "review every visual"). Otherwise the media panel is informational and the user can still swap any visual. The panel shows each segment's thumbnail beside its narration and linked claim, the alignment result, and the reason. Decisions (`accept_override`, `swap_candidate`, `replace_upload`, `use_text_card`) are immutable `media_reviews` rows. At `MAX_MEDIA_REVIEW_ROUNDS` only "proceed" and "cancel" are accepted. Overrides are labeled in the claim-to-segment map and the report.

#### 4.11.6 F9f — Post-render verification (`verifyRenderedVideo`)

After rendering, the final MP4 is verified against what was approved:

**Deterministic invariants (free):**
1. The asset in each timeline slot is the **verified asset id** for that segment.
2. Caption text equals the script segment text (string equality).
3. Each segment's rendered duration matches its narration audio duration within tolerance.
4. The narration audio for each segment corresponds to the approved script version (hash match).
5. For `data_card` segments, the card text equals the value derived from the assessed claim.

**Sampled-frame check:** for every claim-bearing segment (from the claim-to-segment map), sample a frame at the segment's midpoint **from the rendered video** and re-run CLIP scoring. A result that differs from the pre-render result (for example, `aligned` before, `mismatch` now) or any `uncertain` result triggers a vision-LLM check if budget remains. This catches composition bugs such as the right asset at the wrong time.

Any failure sends the job to `media_review_required` with `reason = post_render`; the user may accept (override, recorded), swap or replace assets (re-compose and re-render), or cancel.

#### 4.11.7 Known limits

CLIP-style scoring is weak on fine-grained distinctions (varieties of the same fruit, counts, specific buildings, historical events, anything defined by text in the image). Stock tags are unreliable. Hence the design leans on `data_card`/`text_card` and neutral illustrative visuals whenever a claim concerns a specific entity, number, or event, and treats user uploads as best-effort. Every limit is measured, not assumed (§16).

### 4.12 Trust List Specification

The trust list is a **versioned configuration file** in the repository, `config/trusted_sources.yaml`, loaded at startup and exposed read-only through `GET /trust-list`.

```yaml
version: 3
updated: 2026-11-02
tiers:
  A: "Primary or authoritative sources"
  B: "Reputable secondary sources"
domains:
  - domain: who.int
    tier: A
    topics: [health]
    kinds: [statistics_body, medical]
    notes: "Intergovernmental health body"
  - domain: nasa.gov
    tier: A
    topics: [science, environment_climate]
  - domain: reuters.com
    tier: B
    topics: [general, economics_finance, politics_government]
  - domain: wikipedia.org
    tier: B
    topics: [general]
    restrictions: [not_for_high_impact]
blocked_domains:
  - example-content-farm.com
```

(The entries above are illustrative; the real list is curated in Phase 6.)

**Rules:**
- Only listed domains are trusted; everything else is tier C. There is **no automatic trust** by top-level domain.
- Each entry has a `rationale` in `notes`. Changes go through a pull request and bump `version`.
- `restrictions` narrow what a domain may be used for (for example `not_for_high_impact`).
- `blocked_domains` are dropped before fetching.
- The **trust-list version** is stored on every assessment and ledger entry. When the list changes, ledger entries are re-evaluated on read (§4.13).
- A weekly report lists unlisted domains that appeared most often in evidence, as candidates for manual review.
- A starter list of roughly 40–80 domains covering the supported topics is enough for the MVP. Review it periodically; trusted sources can be wrong or outdated, so publication dates always stay in the evidence record.

### 4.13 Evidence Ledger (Retrieval Tier 0)

The ledger is **not a database of verified facts.** It is a cache of *earlier evidence-based assessments with their provenance*, used to avoid repeating searches. Storing model verdicts as "facts" would compound errors, so entries are always tied to their evidence and expire.

**What is written.** After each job, for claims with a `completed` check and at least one evidence item: `fingerprint`, normalized claim text, `claim_type`, `topic`, `time_sensitive`, the outcome and flags, a compact list of evidence items (URL, publisher, tier, kind, `published_at`, `retrieved_at`, content hash, short excerpt), `trust_list_version`, and `expires_at`. **Never written:** user overrides, `incomplete` or `skipped_by_limit` checks, or anything without evidence.

**TTL by claim type (configurable, in days):** `time_sensitive` 14; `statistic` 90; `causal_scientific` 180; `date_event`, `attribution`, `general_fact` 365.

**Reuse conditions (all must hold):** the fingerprint matches exactly; the entry is unexpired; every stored evidence domain is still in the trust list at its stored tier or higher (so removing or demoting a domain invalidates the entry); the sufficiency requirements still hold under the current policy; the claim's `high_impact` flag matches or is weaker.

**Scope.** `LEDGER_SCOPE=user` (default) keeps entries private to the user who produced them; `global` shares entries across users (they hold only public-fact claims and evidence, never user ids) and needs a privacy review before use (§17). Semantic matching (embedding similarity) beyond exact fingerprint matching is a post-MVP enhancement.

### 4.14 Failure Modes and Degradation

| Failure | Effect on the check | Handling |
|---|---|---|
| Fact Check API down or over quota | Tier 1 skipped (`skipped_quota`/`failed` in `retrieval_runs`) | Continue with tiers 2–3; the claim is `incomplete` only if the remaining tiers cannot decide it under the policy |
| Search credits exhausted (daily or monthly) | Tiers 2b/3 skipped | Tiers 0, 1, 2a still run. If no decision is reachable: `incomplete` (`quota_exhausted_search`), **not** `unsupported` |
| Source fetch blocked (SSRF rule, robots/terms, paywall, timeout) | That URL skipped, reason recorded | Next URL; if none remain and the path was otherwise complete, row 1 of the decision table applies |
| LLM quota exhausted | Stance labeling not possible | Fall back to the secondary provider; otherwise `incomplete` (`quota_exhausted_llm`) |
| Invalid model output twice, or quote verification fails | Assessment invalid | `incomplete` (`invalid_model_output`) |
| High-impact double-check disagrees | Outcome set to `insufficient_or_conflicting` | Flag `model_disagreement` |
| Vision service unavailable | CLIP scoring not possible | Ladder falls back to `text_card` for claim-bearing literal segments; job continues |
| Vision LLM quota exhausted | Claim-bearing literal segments `incomplete` | `AUTO_FALLBACK_ON_INCOMPLETE` → ladder; otherwise media review |
| Post-render mismatch | Job returns to `media_review_required` | User decides (override, swap, cancel) |
| Neon cold start / connection error | Delayed | Short retry; never treated as a verdict |

### 4.15 Audit and Traceability

For every claim, the system can answer, from stored data: *what exactly was checked, against what, with which rules, and who decided what?*

- **Claim:** original segment and span, decontextualized text, type, topic, flags, `fingerprint`.
- **Queries:** every `retrieval_runs` row (tier, query, intent, provider, status, credits).
- **Evidence:** each source's tier, kind, publisher, dates, independence group, and verified quote.
- **Assessment:** per-source stance and `addresses_claim`, aggregator inputs, decision-table row, flags, `proposed_outcome`, model, prompt version, trust-list version, policy version, `double_check_agreed`.
- **Decisions:** immutable `claim_reviews` and `media_reviews` rows with rationale.
- **Visuals:** each `media_checks` row (method, scores, result, sampled-frame thumbnails), including post-render checks and the fallback steps taken.
- **Report:** `ReportModule` assembles all of it into `fact_check_report.json` and a readable page (`/jobs/[id]/report`): claim by claim, source tiers and quotes, outcomes with flags, decisions, and a per-segment visual verification table. The report is a stored artifact and downloads with the video.

## 5. Data Flow (Sequence)

```mermaid
sequenceDiagram
    participant U as User
    participant FE as Frontend (Vercel)
    participant API as Backend API (VM)
    participant T as Temporal (VM)
    participant W as Worker (VM)
    participant DB as Neon Postgres
    participant R2 as Cloudflare R2

    U->>FE: Submit idea
    FE->>API: POST /jobs (bearer token)
    API->>API: check kill switch + quota
    API->>DB: insert Job (status=queued)
    API->>T: start VideoGenerationWorkflow(job:{jobId})
    API-->>FE: 201 { jobId }
    FE->>API: GET /jobs/:id/stream (SSE, Last-Event-ID)
    T->>W: planContent, draftScript (segments + visual_intent)
    W->>R2: store script version
    T->>W: extractClaims (select, disambiguate, decompose, self-check)
    W->>DB: insert claims
    T->>W: planQueries, retrieveEvidence (ledger, fact-checks, trusted sources, open web)
    W->>DB: insert retrieval_runs, evidence_sources, usage_records
    T->>W: assessClaims (stance labeling + deterministic aggregation)
    W->>DB: insert claim_assessments, assessment_evidence
    API-->>FE: SSE: claim outcomes, review_required
    FE->>API: POST /claims/:id/review (decisions)
    API->>DB: insert claim_reviews (immutable)
    API->>T: signal reviewSubmitted
    Note over T,W: loop until the gate clears, then contentCheck
    par media and voice
        T->>W: collectMedia, then verifyMediaAlignment (CLIP + bounded vision LLM)
        W->>DB: insert media_checks
        API-->>FE: SSE: media_check_update, media_review_required (if blocking)
    and
        T->>W: generateVoice (per segment)
    end
    T->>W: composeTimeline, renderVideo, verifyRenderedVideo
    W->>R2: final video, captions, claim-to-segment map, fact-check report
    W->>DB: insert artifacts, job_event (completed)
    API-->>FE: SSE: job completed
    FE->>U: preview + download (signed R2 URL), report, expiry date
```

## 6. Data Model (Schema-Level Detail)

Extends the conceptual model in the README with concrete types. Refinements worth noting:
1. **Evidence is keyed by claim and round, then linked to the assessments that used it** (`assessment_evidence`), because retrieval happens before assessment. **Stance, quote, and extracted value live on the join row**, since one source can be assessed differently in different rounds.
2. **Script bodies live in object storage**, not the database, to keep the free database within its size cap.
3. **Every retrieval step is a row** (`retrieval_runs`) for cost accounting and reproducibility.

```sql
users                                   -- plus the adapter tables Auth.js requires
  id                uuid primary key
  email             text unique not null
  auth_provider_id  text unique
  profile           jsonb
  created_at        timestamptz default now()

jobs
  id                uuid primary key
  user_id           uuid references users(id) on delete cascade
  idea_input        text not null
  audience          text
  tone              text
  output_format     text not null          -- vertical_9_16 | landscape_16_9
  constraints       jsonb                  -- duration, style, cta, language
  status            text not null          -- canonical job states (see below)
  status_detail     jsonb                  -- blocking counts, round caps, reason, overrides
  workflow_id       text unique            -- 'job:' || id
  revision_round    int default 0
  media_round       int default 0
  artifacts_expire_at timestamptz
  created_at        timestamptz default now()
  updated_at        timestamptz default now()
-- Canonical states (shared by DB, SSE, UI):
--   queued | planning | script_drafting | claim_extraction | evidence_retrieval |
--   claim_assessment | review_required | revising | ready_for_production |
--   content_check | media_collection | voice_generation | media_alignment_check |
--   media_review_required | video_composition | rendering | render_verification |
--   completed | failed | cancelled | expired
-- media_collection/media_alignment_check and voice_generation run in parallel; the job row
-- shows the most recently started, and job_steps carries all of them.

job_steps
  id                uuid primary key
  job_id            uuid references jobs(id) on delete cascade
  step_name         text not null
  round             int not null default 1   -- review-loop round (claim or media)
  attempt           int not null default 1
  status            text not null          -- pending|started|completed|failed|retrying
  started_at        timestamptz
  finished_at       timestamptz
  error_detail      jsonb
  retry_count       int default 0
  unique (job_id, step_name, round, attempt)

job_events                              -- source of truth for the SSE stream
  seq               bigserial primary key  -- monotonically increasing; gaps allowed
  job_id            uuid references jobs(id) on delete cascade
  event_type        text not null          -- step_update | fact_check_update | media_check_update | job_state | job_completed | job_failed
  payload           jsonb not null
  workflow_run_id   text
  created_at        timestamptz default now()

script_versions
  id                uuid primary key
  job_id            uuid references jobs(id) on delete cascade
  version_number    int not null
  content_key       text not null          -- object-storage key of the script JSON (§4.3)
  segment_count     int
  word_count        int
  revision_reason   text
  created_at        timestamptz default now()
  unique (job_id, version_number)

claims
  id                uuid primary key
  job_id            uuid references jobs(id) on delete cascade
  script_version_id uuid references script_versions(id) on delete cascade
  claim_text        text not null          -- decontextualized, standalone
  fingerprint       text not null          -- hash of normalized text + numeric + time scope
  segment_id        text not null
  location          jsonb not null         -- sentence index and character span within the segment
  claim_type        text                   -- statistic|date_event|attribution|causal_scientific|general_fact|other
  topic             text                   -- see §4.4
  entities          jsonb
  time_scope        jsonb
  numeric           jsonb                  -- {value, unit, qualifier, per}
  added_context     jsonb
  importance        text                   -- high|medium|low
  high_impact       boolean not null default false
  time_sensitive    boolean not null default false
  checkable         boolean not null default true
  non_checkable_reason text                -- opinion|prediction|subjective|call_to_action|ambiguous_unresolved|other
  ambiguity_notes   text
  extraction_meta   jsonb                  -- model, prompt version, self-check result
  created_at        timestamptz default now()

retrieval_runs                          -- one row per tier execution
  id                uuid primary key
  claim_id          uuid references claims(id) on delete cascade
  round             int not null
  pass              text not null          -- initial|refinement|research
  tier              text not null          -- 0|1|2a|2b|3
  provider          text
  query_text        text
  query_intent      text                   -- neutral|support_seeking|contradiction_seeking|structured
  status            text not null          -- completed|failed|skipped_quota|skipped_policy
  result_count      int
  credits_used      numeric
  error             text
  started_at        timestamptz
  finished_at       timestamptz

evidence_sources
  id                uuid primary key
  claim_id          uuid references claims(id) on delete cascade
  round             int not null
  retrieval_run_id  uuid references retrieval_runs(id)
  kind              text not null          -- web_page|structured_data|existing_fact_check|ledger
  tier              text not null          -- A|B|C (trust tier)
  url               text not null
  canonical_url     text
  domain            text
  title             text
  publisher         text
  published_at      timestamptz
  source_updated_at timestamptz
  retrieved_at      timestamptz not null
  language          text
  rating_text       text                   -- for existing_fact_check
  independence_group text
  excerpt           text                   -- <= EVIDENCE_EXCERPT_MAX_CHARS, only where source terms permit
  content_hash      text
  quality_notes     text

claim_assessments                       -- append-only: a recheck adds rows, never edits them
  id                uuid primary key
  claim_id          uuid references claims(id) on delete cascade
  round             int not null
  check_state       text not null          -- completed | incomplete | skipped_by_limit
  outcome           text                   -- supported|contradicted|unsupported|insufficient_or_conflicting
  flags             text[]                 -- conflict, only_untrusted_sources, below_corroboration_bar, needs_tier_a, stale, scope_mismatch, partial_support, model_disagreement
  rationale         text
  proposed_outcome  text                   -- model's advisory proposal (not the verdict)
  confidence        text                   -- advisory
  aggregation_meta  jsonb                  -- decision-table row, counts by tier, independent groups, thresholds
  assessment_meta   jsonb                  -- provider, model, prompt version, timing, double-check result
  trust_list_version int
  policy_version    text
  failure_reason    text                   -- timeout|quota_exhausted_llm|quota_exhausted_search|invalid_model_output|...
  reused_from_assessment_id uuid references claim_assessments(id)
  created_at        timestamptz default now()
  check ((check_state = 'completed') = (outcome is not null))   -- an incomplete check has no outcome

assessment_evidence                     -- which sources each assessment used, and what they said
  assessment_id     uuid references claim_assessments(id) on delete cascade
  evidence_id       uuid references evidence_sources(id) on delete cascade
  addresses_claim   text not null          -- exact|partial|none
  stance            text not null          -- supports|contradicts|mixed|irrelevant
  quote             text                   -- verbatim, code-verified, short
  evidence_value    jsonb                  -- {value, unit, year, per} for numeric claims
  scope_notes       text
  primary key (assessment_id, evidence_id)

claim_reviews                           -- immutable once written
  id                uuid primary key
  claim_id          uuid references claims(id) on delete cascade
  assessment_id     uuid references claim_assessments(id)
  decision          text not null          -- accept|revise|remove|request_review
  reviewer_type     text not null          -- user|system
  rationale         text
  resulting_script_version_id uuid references script_versions(id)
  created_at        timestamptz default now()

media_checks                            -- append-only visual verification log
  id                uuid primary key
  job_id            uuid references jobs(id) on delete cascade
  segment_id        text not null
  claim_ids         uuid[]
  asset_ref         text                   -- candidate or asset id (stock provider id or artifact id)
  phase             text not null          -- pre_render|post_render
  method            text not null          -- clip|vlm|metadata|invariant|fallback_step
  round             int not null default 1
  check_state       text not null          -- completed|incomplete|skipped_by_limit
  result            text                   -- aligned|mismatch|uncertain (null when not completed)
  scores            jsonb                  -- subject_prob, margin, top_label, confusable_probs, similarity
  rationale         text
  model_version     text
  frame_artifact_ids uuid[]                -- sampled-frame thumbnails
  created_at        timestamptz default now()
  check ((check_state = 'completed') = (result is not null))

media_reviews                           -- immutable once written
  id                uuid primary key
  job_id            uuid references jobs(id) on delete cascade
  segment_id        text not null
  decision          text not null          -- accept_override|swap_candidate|replace_upload|use_text_card
  rationale         text
  resulting_asset_ref text
  created_at        timestamptz default now()

evidence_ledger                         -- retrieval tier 0
  id                uuid primary key
  scope_key         text not null          -- user id or 'global'
  fingerprint       text not null
  claim_text        text not null
  claim_type        text
  topic             text
  time_sensitive    boolean
  high_impact       boolean
  outcome           text not null
  flags             text[]
  evidence          jsonb not null         -- compact evidence items with tier, dates, hash, short excerpt
  trust_list_version int not null
  source_assessment_id uuid references claim_assessments(id) on delete set null
  hit_count         int default 0
  last_hit_at       timestamptz
  created_at        timestamptz default now()
  expires_at        timestamptz not null
  unique (scope_key, fingerprint)

artifacts
  id                uuid primary key
  job_id            uuid references jobs(id) on delete cascade
  script_version_id uuid references script_versions(id)
  step_name         text
  type              text not null          -- script|fact_check_report|image|clip|voice|final_video|captions|claim_segment_map|frame_thumbnail
  storage_key       text not null
  size_bytes        bigint
  metadata          jsonb                  -- duration, resolution, voice, license/provenance for media
  created_at        timestamptz default now()
  expires_at        timestamptz

usage_records
  id                uuid primary key
  job_id            uuid references jobs(id) on delete set null
  user_id           uuid references users(id) on delete cascade
  provider          text not null
  operation         text not null          -- llm_call|vlm_call|search|factcheck_api|knowledge_api|tts|render|...
  units             numeric not null
  unit_type         text not null          -- requests|tokens|credits|characters|render_seconds
  created_at        timestamptz default now()
```

Indexes worth adding immediately: `jobs(user_id, created_at desc)`, `job_steps(job_id)`, `job_events(job_id, seq)`, `claims(job_id, script_version_id)`, `claims(fingerprint)`, `retrieval_runs(claim_id, round)`, `evidence_sources(claim_id, round)`, `evidence_sources(domain)`, `claim_assessments(claim_id, created_at desc)`, `claim_reviews(claim_id, created_at desc)`, `media_checks(job_id, segment_id, created_at desc)`, `evidence_ledger(scope_key, fingerprint)`, `evidence_ledger(expires_at)`, `artifacts(job_id)`, `artifacts(expires_at)`, `usage_records(provider, created_at)`, `usage_records(user_id, created_at)`.

**Neon notes.** Use the **pooled** connection string for the API and worker, and the direct connection for migrations. The first query after an idle period may be slow because the database scales to zero, so clients retry connection errors briefly (§8.4). Do not hold long-lived `LISTEN` connections: they would keep compute awake and consume the free allowance (§10).

**Deferred schema.** `platform_accounts` and `publish_records` (OAuth tokens and publish idempotency) are not part of this version; see §18.

## 7. API Contracts (Key Endpoints)

All endpoints except `GET /health` require a valid bearer token. Ownership is derived from the token, never from client-supplied IDs.

### `POST /jobs`
```json
// Request
{
  "ideaInput": "5 surprising facts about apples",
  "audience": "young professionals",
  "tone": "energetic",
  "outputFormat": "vertical_9_16",
  "constraints": { "durationSeconds": 60, "language": "en", "cta": "Follow for more" }
}
// Response 201
{ "jobId": "b1e2...", "status": "queued" }
// Response 429 (per-user or global daily limit reached)
{ "error": "at_capacity", "scope": "global", "resetsAt": "2026-11-03T07:00:00Z" }
// Response 503 (intake kill switch is on)
{ "error": "intake_paused" }
```
`outputFormat` selects a resolution and duration preset only; it never triggers publishing.

### `GET /jobs/:id/stream` (SSE)
Every event carries an `id` equal to its `job_events.seq`, so the browser's automatic `Last-Event-ID` header replays missed events.
```
id: 1042
event: step_update
data: {"step":"claim_extraction","status":"started","round":1,"timestamp":"..."}

id: 1051
event: fact_check_update
data: {"step":"claim_assessment","state":"review_required","claimCount":9,"blockingCount":3,"incompleteCount":1,"timestamp":"..."}

id: 1088
event: media_check_update
data: {"step":"media_alignment_check","segments":6,"aligned":4,"fallbackApplied":1,"flagged":1,"timestamp":"..."}

id: 1100
event: job_completed
data: {"jobId":"b1e2...","status":"completed","expiresAt":"...","withOverrides":false}
```
Other event types: `job_state`, `job_failed`. A keep-alive comment is sent periodically; the stream closes after a terminal state.

### Claims and Evidence
- `GET /jobs/:id/claims` — claims for the latest or a requested script version, with the latest assessment (check state, outcome, flags), blocking status, and review state.
- `GET /claims/:id` — the claim, location, assessment history, aggregation breakdown, and audit metadata.
- `GET /claims/:id/evidence` — evidence items with tier, kind, publisher, dates, verified quote, stance, and independence group.
- `GET /claims/:id/retrieval` — the `retrieval_runs` for the claim (queries, tiers, statuses).
- `POST /claims/:id/review` — records `accept`, `revise`, `remove`, or `request_review` as an immutable row (`accept` on a non-supported claim requires `rationale`). When every blocking claim in the round has a decision, the API signals `reviewSubmitted`.
- `POST /claims/:id/suggest-correction` — returns a grounded correction suggestion with its supporting quotes (counts against LLM quota).
- `POST /jobs/:id/recheck` — submits optional user script edits and requests a new round; rejected with a clear error once the round cap is reached.

### Media
- `GET /jobs/:id/media-checks` — alignment results per segment (candidates, scores, fallback steps, thumbnails via signed URLs).
- `POST /jobs/:id/media/:segmentId/review` — `accept_override`, `swap_candidate`, `replace_upload`, or `use_text_card`; when all flagged segments have decisions the API signals `mediaReviewDone`.
- `POST /uploads` — returns a short-lived signed upload URL for an allowed media type; size and count are capped per job.

### Report and Trust List
- `GET /jobs/:id/fact-check-report` — the assembled report (JSON), or a signed URL to the stored artifact.
- `GET /trust-list` — the active trust-list version (tiers, domains, topics, restrictions).

### Job Control
- `POST /jobs/:id/retry` — two paths (§8): if the workflow is alive and parked after a failure, send `retryStage`; if it no longer exists, start a fresh run that resumes from the last completed artifacts.
- `POST /jobs/:id/cancel` — signals `cancelJob`; the job ends in `cancelled`.
- `DELETE /jobs/:id` — cancels any running workflow, deletes the job's artifacts from object storage, and removes its rows.
- `GET /jobs`, `GET /jobs/:id`, `GET /jobs/:id/steps`, `GET /jobs/:id/artifacts`, `GET /jobs/:id/usage` — reads, scoped to the owner.

### Quota and Health
- `GET /quota` — the caller's remaining daily jobs and the global capacity state (`ok`, `near_limit`, `at_capacity`, `paused`), with the next reset time.
- `GET /health` — unauthenticated liveness plus dependency checks.

## 8. Idempotency, Retry, and Recovery

### 8.1 Workflow-level idempotency
- Workflow id = `job:{jobId}`. Temporal's default is to *reject* a duplicate start of a running workflow id, and what happens after a run closes depends on the **ID conflict and ID reuse policies**. The API sets these explicitly (running duplicate → return the existing run; closed run → allow a new run only through the retry path) and an integration test asserts the behavior.
- The `jobs.workflow_id` column is unique, so the database also refuses a second workflow for one job.

### 8.2 Activity-level retries
Each activity has a retry policy tuned to its provider:
- LLM and vision-LLM calls retry on rate-limit and transient errors with backoff, then fall back to the secondary provider if configured.
- Retrieval retries transient failures with a short cap; fetches that fail an SSRF or access check are **not** retried.
- Rendering retries rarely, since failures are usually deterministic.
- `QuotaExhaustedError` is **non-retryable** (§15).

### 8.3 User-initiated retry and recovery
- **Parked workflow (normal failure):** after retries are exhausted, `stage()` leaves the workflow waiting. `POST /jobs/:id/retry` sends `retryStage`, and the same stage runs again with completed artifacts untouched.
- **Lost workflow (VM rebuilt, Temporal history gone):** the `ReconciliationWorkflow` finds jobs whose workflow no longer exists, sets them to `failed: workflow_lost`, and the retry endpoint starts a new run with a `resumeFrom` hint derived from persisted `job_steps`, `claim_assessments`, `media_checks`, and `artifacts` (for example, an approved script version exists with all blocking claims resolved, so resume at `content_check`). Stages check for existing results before doing work, so resuming is safe.
- **Because the app database is the state of record, losing Temporal never loses a user's job history, claims, decisions, or artifacts.**

### 8.4 Failure semantics
- **Fact-check failure**: a retrieval timeout, provider error, quota exhaustion, or invalid model output is an *incomplete check* with a `failure_reason` (§4.14); the gate treats it as blocking.
- **Revision/recheck**: each script revision creates a new `script_versions` row and a new assessment set; prior assessments and decisions stay immutable audit history; the latest version determines whether production may continue.
- **Database cold starts**: clients retry connection errors with a short backoff. A cold start is never treated as a failure or a verdict.
- **Artifacts are written before the step is marked complete**, so a retried step can detect existing output and skip regeneration.

## 9. Storage Layout and Retention

Object storage (Cloudflare R2 in the deployed stack, MinIO in local dev; both through one S3-compatible `StorageProvider`), organized by job:

```
/{userId}/{jobId}/script/v{n}.json
/{userId}/{jobId}/fact-check/{scriptVersionId}/report.json
/{userId}/{jobId}/media/{assetId}.mp4|.jpg
/{userId}/{jobId}/media-checks/{segmentId}/{checkId}-{n}.jpg      (sampled-frame thumbnails, small)
/{userId}/{jobId}/uploads/{assetId}.{ext}
/{userId}/{jobId}/voice/segment-{segmentId}.wav     (and narration.mp3)
/{userId}/{jobId}/render/final.mp4
/{userId}/{jobId}/render/final_captions.srt
/{userId}/{jobId}/render/claim_segment_map.json
/_backups/app-db/{date}.dump
```

- Access is via short-lived signed URLs issued by the API; the client never holds storage credentials.
- **Retention is mandatory.** Every artifact row has `expires_at` (default `ARTIFACT_RETENTION_DAYS`, 14 days). `RetentionSweepWorkflow` deletes expired objects, marks the job `expired`, and the UI shows the expiry date. A bucket lifecycle rule set a little *longer* than the app TTL acts as a backstop. The fact-check report and thumbnails expire with the job.
- Rendered videos, downloaded media, and thumbnails are the main consumers of the free storage allowance, so the retention TTL, duration cap, resolution default, and thumbnail size are the real storage controls.
- Source page text and evidence passages are never written to object storage or the database (§4.7).

## 10. Real-Time Updates (Event Schema)

Workers write events to the `job_events` table in the same transaction that updates `job_steps` and `jobs.status`. The API's `StreamModule` serves them over SSE:
1. On connect, read `Last-Event-ID` (if present) and send every event for the job with `seq` greater than it.
2. While the connection is open and the job is non-terminal, poll for new rows every one to two seconds.
3. Send a keep-alive comment periodically; close after a terminal state.

There is **no Redis and no `LISTEN/NOTIFY`**. A held-open listener connection would keep the free database's compute awake, and a single API instance does not need a fan-out bus. Polling an indexed table, only while someone is watching, is cheap and simple.

Event shape:

```json
{
  "jobId": "b1e2...",
  "step": "claim_assessment",
  "status": "completed",
  "round": 1,
  "timestamp": "2026-11-02T10:15:00Z",
  "meta": { "retryCount": 0 }
}
```

Fact-check events carry claim, blocking, and incomplete counts and review transitions; media events carry per-segment alignment counts and fallbacks. The claim/assessment/evidence and media-check rows remain the source of truth for details. A user who refreshes mid-job gets the same picture from `GET /jobs/:id/steps`, `GET /jobs/:id/claims`, and `GET /jobs/:id/media-checks`. **SSE is a convenience layer, never the only record of progress.**

## 11. Provider Abstraction and Configuration

Services that are likely to change (LLM, evidence, media, vision, TTS, storage) are accessed through small interfaces, so a second provider can be added later without touching workflow code. In this version **each interface has one implementation**, with one sanctioned exception: the LLM interface may have a second free provider as a quota fallback.

### 11.1 Interfaces

```typescript
type LLMStage = 'planning' | 'drafting' | 'revision' | 'extraction' | 'extraction_check' |
                'query_planning' | 'assessment' | 'correction' | 'content_check' | 'vision_check';

interface LLMProvider {
  readonly name: string;
  generateStructured<T>(req: {
    stage: LLMStage;
    system: string;
    input: string;
    images?: ImageInput[];            // vision-capable models only (stage = 'vision_check')
    schema: JsonSchema<T>;
    maxOutputTokens: number;
  }): Promise<{ output: T; model: string; usage: LLMUsage }>;
}

interface EvidenceProvider {          // implemented per retrieval tier
  readonly name: string;
  readonly tier: '1' | '2a' | '2b' | '3';
  search(plan: QueryPlan, opts: { maxResults: number; signal: AbortSignal; domains?: string[] }): Promise<RawEvidenceHit[]>;
}

interface PageFetcher {               // SSRF-guarded; used by tiers 2b and 3
  fetch(url: string, opts: { maxBytes: number; timeoutMs: number }): Promise<FetchedDocument>;
}

interface VisionScorer {              // local CLIP service
  scoreFrames(frames: Frame[], prompts: { subject: string; confusables: string[]; generic: string[] }): Promise<ClipScores>;
  similarity(frames: Frame[], text: string): Promise<number>;
}

interface MediaProvider {             // stock APIs
  search(query: string, opts: { kind: 'image' | 'video'; limit: number }): Promise<MediaCandidate[]>;
}

interface TTSProvider {
  synthesize(segments: ScriptSegment[], opts: { language: string; voice?: string }): Promise<SegmentAudio[]>;
}

interface StorageProvider {           // S3-compatible: R2 deployed, MinIO local
  putObject(key: string, data: Buffer | Readable, meta?: ObjectMeta): Promise<string>;
  getSignedUrl(key: string, expirySeconds: number): Promise<string>;
  getSignedUploadUrl(key: string, constraints: UploadConstraints): Promise<string>;
  deleteObject(key: string): Promise<void>;
}
```

Stage services depend on these interfaces and own their prompts and schemas: `ScriptPlanner`, `ScriptReviser`, `ClaimExtractor`, `QueryPlanner`, `EvidenceRetriever` (the tier cascade), `EvidenceProcessor`, `ClaimAssessor`, `VerdictAggregator` (pure code, no model), `MediaAligner`, `ContentChecker`. Keeping providers generic and stage logic separate means extraction, retrieval, assessment, aggregation, and visual checks stay **independently testable**, and each stage can be routed to a different model through configuration. The `VerdictAggregator` is a pure function of its inputs and is covered by exhaustive table-driven tests.

**Quota-guarded LLM.** `QuotaGuardedLLM` implements `LLMProvider` and sits between the stage services and the real providers. For every call it checks the daily ceilings (§15), writes a `usage_records` row, routes by stage to the configured model (`LLM_MODEL_ASSESSMENT`, `LLM_MODEL_VISION`, …), and on a rate-limit or daily-limit error falls back to the secondary provider where configured. If neither can serve the call it throws a non-retryable `QuotaExhaustedError`. Search, fact-check, and knowledge-API clients use the same guard pattern for their own ceilings.

### 11.2 Implementations

| Interface | Deployed (free-tier cloud) | Local dev | Deferred |
|---|---|---|---|
| `LLMProvider` | One free-tier hosted API (primary; candidate: Gemini API) + optional fallback (candidate: Groq); a vision-capable model for `vision_check`. Final choice per §17. | Same, or a small local model via Ollama if hardware allows | Paid providers |
| `EvidenceProvider` | Tier 1: Fact Check Tools claim search · Tier 2a: Wikidata + Wikipedia APIs · Tier 2b/3: one search API with domain filters (candidate: Tavily; verify the hard-restrict mode and credit cost) | Same, with a record/replay cache | Licensed data providers, direct statistical-agency APIs |
| `PageFetcher` | SSRF-guarded HTTP fetcher with readability extraction | Same | Headless rendering for JS-heavy pages |
| `VisionScorer` | Local CLIP-family model on the VM via ONNX runtime or a small Python sidecar | Same | Hosted vision embedding services |
| `MediaProvider` | `PexelsProvider`, `PixabayProvider` | Same | Generative image providers |
| `TTSProvider` | `PiperTTSProvider` (local). Unofficial or reverse-engineered endpoints are avoided. | Same | Hosted TTS |
| `StorageProvider` | `S3StorageProvider` → Cloudflare R2 | Same class → MinIO | Other S3-compatible stores |
| Orchestration target | Self-hosted Temporal on the VM | Temporal in Docker Compose | Temporal Cloud |

### 11.3 Setup Command

`npm run configure` (`scripts/configure.ts`) replaces hand-editing environment files. There is no Free/Paid prompt in this version.

```
$ npm run configure

e2ecg setup
? Where will you run e2ecg?
  ❯ Local development (docker-compose.dev.yml)
    Deployed free-tier stack (docker-compose.free.yml + Vercel)

? LLM provider API key: ********           ✔ validated
? Vision-capable model name: ********      ✔ validated
? Search API key (domain filters): ******  ✔ validated
? Fact Check Tools API key: ********       ✔ validated
? Pexels / Pixabay keys: ********          ✔ validated
? Neon connection string: ********         ✔ reachable
? R2 credentials: ********                 ✔ bucket reachable
? Daily LLM request limit (from your provider's current free tier): 250
? Monthly search credits (from your provider's current free tier): 1000
? Derived MAX_JOBS_PER_DAY (min of LLM budget ÷ ~40 calls/job and search budget ÷ ~20 credits/job ÷ 30 days): 6   [accept/edit]

Writing .env.local ...
Done. Next steps:
  docker compose -f docker-compose.dev.yml up -d
  npm run dev
```

- Writes `.env.local` (local) or an `.env.production` template (deployed); never deletes existing values it does not need to change.
- Validates each key with a lightweight ping before saving.
- Derives a suggested `MAX_JOBS_PER_DAY` from the entered quotas and the estimates in §15, so quota-aware limits are the default.
- `DEPLOYMENT_MODE=free` is written and **reserved**: no code path depends on a second value yet.

### 11.4 Environment Variables

| Group | Variables |
|---|---|
| Mode and URLs | `DEPLOYMENT_MODE=free` (reserved), `APP_ORIGIN`, `API_PUBLIC_URL` |
| Database | `DATABASE_URL` (pooled), `DATABASE_URL_DIRECT` (migrations) |
| Orchestration | `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE` |
| Storage | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` |
| Auth | `AUTH_SECRET` |
| LLM | `LLM_PRIMARY_PROVIDER`, `LLM_PRIMARY_API_KEY`, `LLM_FALLBACK_PROVIDER`, `LLM_FALLBACK_API_KEY`, `LLM_MODEL_PLANNING`, `LLM_MODEL_ASSESSMENT`, `LLM_MODEL_VISION` |
| Evidence providers | `FACTCHECK_API_KEY`, `SEARCH_PROVIDER`, `SEARCH_API_KEY`, `TRUSTED_SOURCES_FILE` (default `config/trusted_sources.yaml`) |
| Media and voice | `PEXELS_API_KEY`, `PIXABAY_API_KEY`, `PIPER_MODEL_PATH`, `CLIP_MODEL` |
| Fact-check policy | `EXTRACTION_SELF_CHECK`, `MAX_CLAIMS_PER_JOB`, `MAX_QUERIES_PER_CLAIM`, `MAX_WEB_SEARCHES_PER_CLAIM`, `MAX_FETCH_PER_CLAIM`, `MAX_SOURCES_PER_CLAIM`, `MAX_EXTRA_SEARCHES_PER_JOB`, `MAX_REFINEMENT_ROUNDS_PER_CLAIM`, `MIN_TRUSTED_SOURCES_PER_CLAIM`, `MIN_TRUSTED_SOURCES_HIGH_IMPACT`, `HIGH_IMPACT_TOPICS`, `HIGH_IMPACT_DOUBLE_CHECK`, `ASSESSMENT_BATCH_SIZE`, `NUMERIC_TOLERANCE_PCT`, `FRESHNESS_DAYS_TIME_SENSITIVE`, `PASSAGES_PER_SOURCE`, `ASSESSOR_CONTEXT_CHARS_PER_SOURCE`, `EVIDENCE_EXCERPT_MAX_CHARS`, `BLOCK_ON_AMBIGUOUS`, `MAX_REVISION_ROUNDS`, `LEDGER_SCOPE`, `LEDGER_TTL_DAYS_*` |
| Visual policy | `MAX_MEDIA_CANDIDATES`, `FRAMES_PER_CLIP`, `CLIP_ALIGNED_THRESHOLD`, `CLIP_MISMATCH_THRESHOLD`, `MAX_VLM_CHECKS_PER_JOB`, `VLM_FOR_UPLOADS`, `AUTO_FALLBACK_ON_INCOMPLETE`, `REQUIRE_MEDIA_REVIEW`, `MAX_MEDIA_REVIEW_ROUNDS` |
| Limits | `INTAKE_ENABLED`, `MAX_JOBS_PER_DAY`, `MAX_JOBS_PER_USER_PER_DAY`, `LLM_DAILY_REQUEST_LIMIT`, `SEARCH_DAILY_LIMIT`, `SEARCH_MONTHLY_LIMIT`, `FACTCHECK_API_DAILY_LIMIT`, `MAX_VIDEO_SECONDS`, `DEFAULT_RESOLUTION`, `ARTIFACT_RETENTION_DAYS`, `QUOTA_RESET_TZ` |

All limits and thresholds are configuration, so adapting to a changed free tier or a recalibrated threshold requires no code change.

## 12. Deployment Topology

### 12.1 Deployed Topology (Free-Tier Cloud)

```mermaid
graph TB
    subgraph "Vercel Hobby"
        FE[Next.js Frontend]
    end
    subgraph "Oracle Always Free VM - Arm, 2 OCPU / 12 GB - Docker Compose"
        CD[Caddy - TLS reverse proxy]
        API[API container]
        WK[Worker container - all task queues]
        VS[Vision service - local CLIP]
        TS[Temporal server]
        TPG[(Temporal Postgres)]
        TUI[Temporal UI - private, SSH tunnel only]
    end
    subgraph "Neon"
        NPG[(App Postgres)]
    end
    subgraph "Cloudflare R2"
        R2[(Artifacts + DB backups)]
    end
    U[Browser] --> FE
    U -->|HTTPS REST + SSE| CD
    CD --> API
    API --> NPG
    API --> R2
    API --> TS
    WK --> TS
    WK --> VS
    TS --> TPG
    WK --> NPG
    WK --> R2
    TUI -.-> TS
```

### 12.2 Component Placement

| Component | Runs on | Why |
|---|---|---|
| Web UI | Vercel Hobby | Free, zero-ops Next.js hosting (personal, non-commercial use only). |
| API, worker, vision service, Temporal, Piper, FFmpeg | One Oracle Always Free Arm VM | The only free option with enough CPU and memory for Temporal, local vision scoring, and rendering. |
| App database | Neon free Postgres | Off the VM, so job history survives a VM loss; scales to zero when idle. |
| Temporal database | Postgres container on the VM | Needs a low-latency, always-on store; disposable because the app database is the state of record (§8.3). |
| Artifacts and DB backups | Cloudflare R2 | Free allowance with free egress; S3-compatible. |
| TLS and public endpoint | Caddy with a free subdomain, or a Cloudflare Tunnel if a domain is owned | The browser connects to the API directly for SSE. |
| CI/CD | GitHub Actions + GitHub Container Registry | Build multi-arch images, push, deploy over SSH. |

**Design rule: durable truth lives off the VM.** The VM must be reproducible from the repository in under an hour.

### 12.3 VM Resource Budget

Rough estimates to be **measured in Phases 11 and 12**, for the 2 OCPU / 12 GB allowance:

| Consumer | Typical | Peak | Notes |
|---|---|---|---|
| OS, Docker, Caddy | ~1 GB | ~1 GB | Add a 2–4 GB swap file as a safety net |
| Temporal server | ~0.5–1 GB | ~1 GB | |
| Temporal Postgres | ~0.5 GB | ~0.5 GB | |
| API | ~0.5 GB | ~0.5 GB | |
| Worker (idle / typical) | ~0.5–1 GB | ~1 GB | |
| Vision service (CLIP) | ~0.5–1 GB | ~1.5 GB | ONNX runtime preferred over a full deep-learning framework; model size and speed to be measured on `arm64` |
| Piper synthesis | — | ~0.5 GB | Concurrency 1 |
| FFmpeg render | — | ~1–2 GB | Concurrency 1; thread count capped |
| **Total** | **~4–5.5 GB** | **~8–9 GB** | Fits only because vision scoring (before render) and rendering never overlap |

CPU is the tighter constraint. Vision scoring and rendering run at concurrency 1 and are ordered so they do not overlap. If measurement shows CLIP does not fit, the fallback is to run scoring in short batches, reduce frames per clip, or use the vision LLM for claim-bearing segments only (§17).

### 12.4 Free-Tier Constraints That Shape the Design

(See README **Free-Tier Reality Check** for current allowances.)

| Constraint | Architectural consequence |
|---|---|
| Free VM capacity may be unavailable or reclaimed; the Arm allowance was reduced in 2026 | Data lives off the VM; reproducible provisioning; reconciliation workflow; a local-worker fallback (§17) |
| Small free database that scales to zero | Metadata and short excerpts only; pooled connections; retry on cold start; no held-open `LISTEN` |
| Small object-storage allowance | Mandatory artifact expiry; duration and resolution caps; small thumbnails |
| Rate- and day-limited free LLM tiers | `QuotaGuardedLLM`, fallback provider, quota-derived job caps, `incomplete` checks instead of silent bypass |
| **Monthly** search-credit allowance | Tiered retrieval spends credits last; ledger and free APIs absorb most lookups; `SEARCH_MONTHLY_LIMIT` caps usage (§15) |
| Small vision-LLM allowance | Local CLIP does the bulk of visual scoring; the vision LLM is bounded and reserved for claim-bearing segments |
| UI host restricted to non-commercial use | Light UI; terms checklist before public launch |
| No permanent free Temporal Cloud tier | Self-hosted Temporal and a documented lighter-queue fallback |

### 12.5 Provisioning, CI/CD, and Network

- **Compose files.** `docker-compose.free.yml` (deployed): Caddy, API, worker, vision service, Temporal, Temporal Postgres, and an optional Temporal UI under a profile started only over an SSH tunnel. `docker-compose.dev.yml` (local): the same services plus a local app Postgres and MinIO.
- **Images.** CI builds multi-arch (`linux/amd64`, `linux/arm64`) images and pushes them to GHCR; the VM pulls and restarts services over SSH from a deploy workflow.
- **Provisioning.** A cloud-init or shell script installs Docker, creates the swap file, sets firewall rules, writes the root-only `.env`, and starts the stack.
- **Network.** Only ports 80/443 are exposed. SSH is key-only. Temporal's UI and Postgres bind to localhost. Compose uses an `edge` network (Caddy, API) and an `internal` network (API, worker, vision service, Temporal, Temporal Postgres).
- **TLS.** Caddy obtains certificates automatically. A free subdomain works; owning a domain is the one item that may cost a small amount.
- **Secrets.** Vercel environment variables, GitHub Actions secrets, and a root-only `.env` on the VM. Never committed, never logged.
- **Account safety.** If the Oracle account is upgraded to Pay-As-You-Go to improve capacity, usage within the free limits is not billed, but a card is attached: set budget alerts and avoid creating any resource outside the free allowance.

### 12.6 Local Development Stack

`docker-compose.dev.yml` runs everything on a laptop with no cloud accounts: local Postgres (as the app database), MinIO, Temporal and its database, API, worker, and the vision service. Only the LLM, evidence-provider, and stock-media keys are needed, and a record/replay cache for evidence, LLM, and vision responses (§16) keeps development from consuming quota.

### 12.7 Recovery and Reconciliation

| Failure | What survives | Recovery |
|---|---|---|
| Worker process dies | Everything | Temporal reschedules the activity when the worker returns. |
| VM reclaimed or rebuilt | App database (Neon), artifacts (R2), backups, ledger | Re-provision from the repo, restore `.env`, start the stack. `ReconciliationWorkflow` marks in-flight jobs `failed: workflow_lost`; users retry and runs resume from persisted state. |
| App database corrupted or lost | Latest weekly dump in R2 | Restore the dump into a new Neon project and update `DATABASE_URL`. |
| Quota exhausted | Everything | Jobs pause or degrade with a clear message (incomplete checks, text-card fallbacks); intake returns `at_capacity` until the reset. |

Recovery drills before launch: kill the worker mid-render; destroy and rebuild the VM; restore the database from a dump.

## 13. Security Architecture

- **Auth.** Auth.js issues signed session tokens; the API verifies signature and expiry on every request using `AUTH_SECRET`. Inter-service calls stay on the internal Docker network; browser traffic uses TLS.
- **Authorization.** Per-user isolation is enforced at the query layer: every `jobs`, `artifacts`, `claims`, `retrieval_runs`, `evidence_sources`, `claim_assessments`, `assessment_evidence`, `claim_reviews`, `media_checks`, `media_reviews`, and `script_versions` query is scoped by a `user_id` derived from the verified token. Ledger entries are scoped by `scope_key`. Never trust a client-provided `job_id`, claim id, or segment id.
- **CORS** is limited to the deployed UI origin.
- **Signed URLs.** Short-TTL signed URLs for all storage reads and uploads; no public buckets. Upload URLs carry type and size constraints.
- **Retrieved content is untrusted data.**
  - The assessor and the vision checker have **no tools and no ability to act**.
  - Retrieved text and images are delimited and labeled as data; text inside images is treated as data too.
  - Output is constrained to a strict schema; anything off-schema is rejected.
  - **Verbatim quote verification** (§4.8.2) means a model cannot invent a source passage.
  - Page text is processed transiently and truncated to a budget.
- **SSRF protection for retrieval.** Only `http`/`https`; resolve DNS and verify the resolved IP before connecting, and pin it; block private, loopback, and link-local ranges (including the cloud instance-metadata address and Docker network ranges, which would otherwise expose Temporal and its database to the worker); re-check after every redirect; cap redirects, response size, and request time; apply the trust-list denylist and per-domain rules. Stock-media downloads are limited to the providers' known hosts.
- **Content safety.** The `contentCheck` activity runs on the **approved script before media, voice, and render resources are spent**, using a strict-schema moderation prompt through the quota-guarded LLM (or a provider's free moderation endpoint if available). This is separate from fact-checking. The vision checks also flag unsuitable imagery as a quality issue.
- **No face identification.** The vision pipeline describes objects and scenes only and never identifies real people.
- **User uploads and third parties.** User-provided images are not sent to a hosted vision model unless the user opts in (`VLM_FOR_UPLOADS`). The UI discloses which providers see submitted ideas and, if opted in, uploads.
- **AI disclosure.** The UI and the exported video's metadata state that the content is AI-generated.
- **Host hardening.** Key-only SSH, only ports 80/443 exposed, Temporal UI and databases on localhost, log rotation, and unattended security updates.
- **Third-party terms.** Before public launch, confirm each free provider's current terms (commercial use, regions served, reuse of submitted data, caching of results).
- **Deferred.** OAuth token encryption belongs to the publishing integration (§18).

## 14. Observability

MVP observability is deliberately light, so it fits beside the workload on a 2-OCPU VM:

- **Logging.** Structured JSON logs from the API and worker, correlated by `jobId` and Temporal `workflowId`/`runId`, with size-limited rotation.
- **Workflow inspection.** The Temporal web UI, reachable only through an SSH tunnel.
- **Metrics in the database**, shown on a simple admin page: job funnel; per-stage duration and failure rate; **fact-check metrics** (outcome distribution, incomplete-check rate and reasons, share of claims resolved at each retrieval tier, ledger hit rate, mean search credits per job, flag frequencies, double-check disagreement rate); **visual metrics** (alignment results, fallback rate, vision-LLM calls per job, post-render failures); render time; quota use against ceilings.
- **Quota warnings.** `QuotaWatchWorkflow` writes `quota_warning` log events and an admin banner at roughly 80% of any configured ceiling (daily or monthly).
- **Trust-list candidates.** The weekly unlisted-domain report (§3.5).
- **Uptime.** A free external uptime monitor pings `GET /health` and alerts on failure.
- **Deferred.** OpenTelemetry tracing and a Grafana/Prometheus/Loki stack (§18).

## 15. Quotas, Limits, and Cost Controls

A zero-cost deployment only stays zero-cost if usage is bounded by the quotas actually in force.

**Estimating LLM calls per job.** Planning (1) + drafting (1) + extraction (1) + extraction self-check (1) + query planning (1) + assessment (one per checkable claim, up to `MAX_CLAIMS_PER_JOB`, default about 12; +1 for each high-impact double-check) + refinement (a few) + content check (1) + vision-LLM checks (up to `MAX_VLM_CHECKS_PER_JOB`, default 6) + each revision round (revision, extraction, and assessment of changed claims only). Budget roughly **30–45 LLM calls per job**.

**Estimating search credits per job.** Only tiers 2b and 3 consume search credits. With up to 2 web searches per claim and about 12 claims, the worst case is about 24 credits, typical jobs use far fewer because the ledger, existing fact-checks, and Wikidata/Wikipedia resolve many claims first. A provider allowing 1,000 credits per month supports roughly 40–80 worst-case jobs per month. **Monthly** search quotas therefore often bind before daily LLM quotas.

`npm run configure` suggests `MAX_JOBS_PER_DAY` as the minimum of the LLM-derived and search-derived daily budgets; re-derive it whenever a provider changes its limits.

**Enforcement points:**

| Control | Where enforced |
|---|---|
| `INTAKE_ENABLED` kill switch | `POST /jobs` (503 `intake_paused`) |
| `MAX_JOBS_PER_USER_PER_DAY`, `MAX_JOBS_PER_DAY` | `POST /jobs` (429 `at_capacity` with `resetsAt`, using `QUOTA_RESET_TZ`) |
| `LLM_DAILY_REQUEST_LIMIT` | `QuotaGuardedLLM`, counting `usage_records`; raises `QuotaExhaustedError` at the ceiling |
| `SEARCH_DAILY_LIMIT`, `SEARCH_MONTHLY_LIMIT`, `FACTCHECK_API_DAILY_LIMIT` | Evidence clients; a tier skipped at a ceiling is recorded as `skipped_quota` |
| `MAX_CLAIMS_PER_JOB` | `extractClaims` (overflow becomes `skipped_by_limit`) |
| `MAX_QUERIES_PER_CLAIM`, `MAX_WEB_SEARCHES_PER_CLAIM`, `MAX_FETCH_PER_CLAIM`, `MAX_SOURCES_PER_CLAIM`, `MAX_EXTRA_SEARCHES_PER_JOB`, retrieval timeouts | `planQueries`, `retrieveEvidence` |
| `MAX_REFINEMENT_ROUNDS_PER_CLAIM`, `MAX_REVISION_ROUNDS`, `MAX_MEDIA_REVIEW_ROUNDS` | Workflow loops and the recheck/review endpoints |
| `MAX_MEDIA_CANDIDATES`, `FRAMES_PER_CLIP`, `MAX_VLM_CHECKS_PER_JOB` | `collectMedia`, `verifyMediaAlignment` |
| `MAX_VIDEO_SECONDS`, `DEFAULT_RESOLUTION`, render concurrency 1 | `composeTimeline`, `renderVideo`, worker config |
| `ARTIFACT_RETENTION_DAYS` | `artifacts.expires_at`, `RetentionSweepWorkflow`, bucket lifecycle backstop |

**Caching and deduplication.** Retrieval results are cached by normalized query and content hash; the evidence ledger answers repeat claims; unchanged claims in a revised script reuse their previous assessment; media search results are cached per query.

**What users see.** A clear "at capacity, resets at …" state (from `GET /quota` and the 429 body) instead of a generic failure; per-job usage via `GET /jobs/:id/usage`; and in the report, which claims were checked fully, which degraded, and why.

## 16. Evaluation Harness

The fact-checking subsystem is evaluated against annotated data **before the surrounding pipeline grows** (README roadmap step 8, plus the visual component in step 11).

**Dataset and format.**
- `eval/dataset/text/*.jsonl`: each record holds a short script (with segment IDs and `asOfDate`), the human-annotated checkable claims (atomic, decontextualized), their gold outcomes, the acceptable evidence (URLs/domains), and notes. Target size: roughly 50–100 claims across the supported topics and all four outcomes, plus deliberately hard cases: ambiguous references, relative dates, numeric near-misses, stale statistics, conflicting sources, and claims that only untrusted sources discuss.
- `eval/dataset/media/*.jsonl`: roughly 30–50 labeled (segment text, claim, image/clip frames) pairs with gold labels `aligned`, `mismatch`, `uncertain`, including **near-miss pairs** (apple vs. banana/pear, similar landmarks, wrong-but-plausible scenes) and text-card cases.
- A written annotation guide and, where possible, two annotators with a recorded agreement figure.

**Runner.** `eval/run.ts` calls the stage services directly (extraction, query planning, retrieval, assessment, aggregation, visual scoring), **not** through Temporal, so runs are fast and cheap.

**Record/replay cache.** Retrieval responses, LLM responses, and vision outputs can be recorded once and replayed, which keeps repeated runs from consuming free quota and makes results reproducible. A flag forces a live run.

**Metrics.**
- *Extraction:* coverage (recall of annotated claims), precision, **entailment** of extracted claims by their source sentence, **standalone** score (claims understandable without context), atomicity, correct handling of ambiguity.
- *Retrieval:* tier-resolution distribution, evidence relevance (rated), share of claims resolved without web credits, trusted-source hit rate.
- *Assessment:* outcome accuracy, per-class precision/recall, the **unsupported-vs-contradicted confusion**, uncertainty handling, quote-verification failure rate, double-check disagreement rate, incomplete-check handling, and confidence calibration.
- *Aggregation:* decision-table coverage tests (every row exercised) and agreement between the model's `proposed_outcome` and the computed outcome.
- *Visual:* precision and recall of **mismatch** detection, false-alignment rate (the dangerous error: a wrong image passed as aligned), uncertain rate, fallback rate, and post-render verification accuracy.
- *Traceability:* proportion of assessments with a verified quote and tier-labeled source.

**Ablations** (these make the contribution measurable): tiered retrieval vs. flat web search; hybrid aggregation vs. LLM-only verdict; with and without extraction self-check; assessment batch size 1 vs. 3; with and without contradiction-seeking queries; CLIP-only vs. CLIP + vision LLM; with and without the confusables list.

**Fault injection.** Simulated timeouts, quota errors, blocked fetches, and malformed model output, to verify that failures become `incomplete` checks and never outcomes.

**Threshold calibration.** `CLIP_ALIGNED_THRESHOLD`, `CLIP_MISMATCH_THRESHOLD`, and `NUMERIC_TOLERANCE_PCT` are set from these results, with the chosen values and the dataset version recorded.

**Output.** `eval/results/{date}.json` plus a short markdown report for the project write-up; re-run after prompt, model, provider, trust-list, or threshold changes.

## 17. Open Questions / Decisions to Revisit

- **Temporal vs. a lighter queue.** Self-hosted Temporal is the working choice. If it proves too heavy beside rendering and vision scoring on 12 GB, fall back to a simpler queue and a hand-rolled state machine.
- **One database or two.** The current plan puts the app database on Neon and Temporal's on the VM; a single Postgres on the VM with frequent backups to R2 is simpler, at the cost of keeping job history on a reclaimable machine.
- **LLM provider(s).** Choose the primary and fallback free providers, and a vision-capable model, after measuring assessment quality on the evaluation set and reading each provider's current terms.
- **Search provider.** Confirm that the chosen provider offers a hard domain-restrict mode and its credit cost per search; confirm free-tier terms for caching and for use in an application.
- **Fact Check Tools API quota.** Verify the current free quota and terms; set `FACTCHECK_API_DAILY_LIMIT` accordingly.
- **Initial trust list.** Decide the starter domains and tiers, the topics covered, and whether Wikipedia stays at tier B with the high-impact restriction.
- **Ledger scope.** `user` (private, fewer hits) vs. `global` (more hits, needs a privacy review).
- **CLIP model and thresholds.** Choose the model by measured memory and `arm64` speed; set thresholds from the media evaluation set. If CLIP does not fit the VM, reduce frames, batch scoring, or lean more on the vision LLM and text cards.
- **Assessment batch size.** Default 1 for quality; measure whether 3 loses accuracy in the evaluation.
- **High-impact policy.** Whether two independent trusted sources (one tier A) is the right default, or too strict for the free-tier budget.
- **Embedding-based claim matching.** Post-MVP, whether to add semantic matching to the ledger.
- **HTTPS origin.** A free subdomain with Caddy, or a Cloudflare Tunnel with an owned domain.
- **Local-worker fallback.** If the Oracle VM cannot be obtained, run the worker on a spare local machine connecting to a reachable Temporal server.
- **Composition and rendering as one activity or two.** Currently split so a composition bug does not waste an expensive render.
- **Single point of failure.** Acceptable for a demo-grade deployment; revisit before onboarding real users.

## 18. Deferred Architecture (Post-MVP)

Kept here so the design leaves room for it without building it now:

- **Paid / managed mode.** A `DEPLOYMENT_MODE=paid` path with managed Postgres and object storage, Temporal Cloud, hosted auth, paid LLM and TTS providers, autoscaled worker pools per task queue, and a documented Free → Paid migration. The interfaces in §11 are the seam.
- **Publishing integrations (YouTube, TikTok).** OAuth flows, encrypted token storage (`platform_accounts`), a `publishContent` activity, `publish_records` with a deterministic `idempotency_key` per `(jobId, provider)` written before the network call, and `POST /jobs/:id/publish`. Publishing must stay **explicit and user-initiated**; each platform's app-review and quota requirements must be checked first.
- **Email notifications** behind an `EmailProvider` interface.
- **Full observability stack**: OpenTelemetry, Grafana, Prometheus, Loki, queue-depth alerting.
- **Remotion-based templates** and richer motion graphics.
- **Generative image providers** behind an `ImageGenProvider` interface (with the same visual verification applied to generated images).
- **Semantic claim matching** in the ledger; **direct statistical-agency APIs** as additional tier 2a sources; **OCR** for text-in-image checks; **video-level temporal checks** beyond sampled frames.
- **GPU-accelerated encoding and vision scoring**, only if the workload outgrows the free VM.
