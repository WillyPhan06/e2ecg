# e2ecg

**Evidence-Grounded AI Video Generation and Fact-Checking Platform**

> e2ecg (End-to-End Content Generation) turns a user's idea into a short video draft while fact-checking **both what the script says and what the video shows**: factual claims are checked against tiered, trust-listed evidence, and every visual is verified against the narration it accompanies, before anything is finalized.

Version 1.3 · Scope: **Publicly deployed on free-tier cloud platforms** · Status: Planning / Pre-implementation

## Overview

e2ecg is a web-first platform for planning, generating, reviewing, and exporting short-form video content. A user submits a topic or idea, and the system coordinates an asynchronous workflow that can:

1. Create a content plan and draft script with an AI model, including a planned visual for each segment.
2. Break the script into atomic, standalone factual claims.
3. Retrieve evidence from a tiered set of sources (earlier checks, published fact-checks, a curated trust list, and only then the open web) and assess each claim against it.
4. Flag claims that are contradicted, unsupported, conflicting, or could not be checked, and route them to revision or human review.
5. Gather media, then **verify that each visual actually depicts what the narration says** (an apple fact must not sit on a banana clip), with a fallback to safe text cards when it cannot be verified.
6. Generate narration, compose and render the video, then **re-verify the rendered video** against what was approved.
7. Show progress, evidence, source tiers, decisions, visual checks, artifacts, and job history in the web app, and export a fact-check report.

The key differentiator is **evidence-grounded fact-checking within the content-generation workflow, covering text and visuals**. The goal is not to promise that every generated statement is always correct. Instead, the system makes factual claims and visuals inspectable, links each claim to evidence with a stated trust level, distinguishes different evidence outcomes, never lets a failed check pass as a verdict, and provides a review path before a video is finalized.

## Scope of This Version

This version targets **one deployment option only: a publicly reachable deployment on free-tier cloud platforms, with zero recurring cost.** "Free" here means *free within quotas*: every platform below has limits, some of which changed during 2026, so the design treats quotas as a first-class constraint. A fully local development stack (Docker Compose) mirrors the deployed one so the project can be built and demoed without any cloud account.

Think of it as a food truck with rented storage. The truck (a free VM) does the cooking. The pantry (managed database) and the cold storage (object storage) live *off* the truck, so if the truck is towed, the inventory survives and a new truck can be driven in. The fact-check pipeline is the inspector at the pass: nothing leaves until both the recipe and the plate have been checked.

| Area | In scope (this version) | Deferred (post-MVP) |
|---|---|---|
| Deployment | Hybrid free-tier cloud: Vercel Hobby (UI) + Oracle Always Free VM (API, workers, Temporal, local vision scoring) + Neon (app database) + Cloudflare R2 (artifacts). Local Compose stack for development. | Paid / managed mode, `DEPLOYMENT_MODE` switch, Free → Paid migration |
| Auth | Auth.js (sessions or tokens backed by the app database) | Clerk or other hosted auth |
| Orchestration | Self-hosted Temporal on the VM | Temporal Cloud (trial credits only, no permanent free tier) |
| LLM | One free-tier hosted API behind one interface (including a vision-capable model), plus an optional second free provider as a quota fallback | Paid providers |
| Evidence | **Tiered retrieval**: evidence ledger → existing fact-checks → trusted sources (Wikidata/Wikipedia, trust-list-restricted search) → open web, governed by a versioned trust list | Licensed data providers, direct statistical-agency APIs |
| Visual verification | Local CLIP-family scoring on the VM + a bounded vision-LLM check for claim-bearing segments + deterministic post-render checks | Hosted vision services, OCR, video-level temporal checks |
| Voice | Local TTS (Piper) on the VM | Hosted TTS |
| Media | Stock APIs (Pexels/Pixabay) + user-provided assets; text/data cards as the safe fallback | Generative image providers |
| Storage | Cloudflare R2 (MinIO only in the local dev stack) | Other S3-compatible stores |
| Composition | FFmpeg-first composition sized for a small VM | Remotion templates if resources and license terms allow |
| Output | Preview, **download** of the rendered video and captions, and an exportable fact-check report | One-click publishing to YouTube/TikTok |
| Notifications | In-app status (SSE + job history) | Email notifications |
| Observability | Structured JSON logs, private Temporal UI, DB-backed stage and fact-check metrics, a free uptime monitor | Grafana/Prometheus/Loki, OpenTelemetry tracing |

Provider interfaces are kept for the services most likely to change (LLM, evidence, vision scoring, media, TTS, storage), but each gets one implementation in this version. The single sanctioned exception is the LLM interface, which may have a second free provider as a fallback, because exhausted free quotas are the most likely way for this system to fail.

## Product Goals

- Reduce the manual work required to create social-ready short videos.
- Integrate claim-level fact-checking into generation rather than treating it as a disconnected final proofreading step.
- **Check what the video shows, not only what the script says.**
- Make evidence, source trust levels, and uncertainty inspectable, with source links, quotes, and clear claim statuses.
- Route contradicted, unsupported, conflicting, or uncheckable claims and visuals to revision or human review before production is finalized.
- Provide end-to-end automation with human-visible checkpoints and user control.
- Support resumable workflows, per-user data isolation, and observable job execution.
- Stay at zero recurring cost by enforcing explicit per-job and per-user limits derived from free-tier quotas, so usage never silently exceeds them.

## Core User Experience

### 1. Submit an Idea

Users provide:
- Content idea or topic.
- Optional target audience and tone.
- Output format preset (e.g., vertical 9:16 short, landscape 16:9). Platform names are used only to choose format and duration presets; they do not trigger publishing.
- Optional constraints such as duration, style, call-to-action, and language.

### 2. Generate a Plan and Draft Script

The planning service turns the idea into a structured content plan and draft script. The script is split into **segments** with stable IDs. Each segment carries a **visual intent**: what should be on screen, how strictly it will be checked (`literal`, `illustrative`, or a rendered `text_card`/`data_card`), and a list of plausible look-alikes the visual must not be mistaken for. Later stages use these IDs to connect claims, visuals, captions, and the final video.

### 3. Review Claim-Level Fact-Checks

For each checkable claim the interface shows:
- The claim, rewritten to stand alone, and where it appears in the script.
- The sources used, each labeled with its **trust tier**, its type (web page, structured data, existing fact-check, earlier check), publisher, dates, a verified quote, and its stance toward the claim.
- The assessment outcome, the flags that explain it, and a plain-language breakdown of how the outcome was reached.
- Whether the claim can proceed, needs revision, or needs research.

Use these outcome labels consistently:

| Status | Meaning | Expected handling |
|---|---|---|
| **Supported** | Trusted evidence supports the claim and the sufficiency requirements are met. | May proceed. |
| **Contradicted** | Trusted evidence conflicts with the claim. | Blocking: correct it, remove it, or accept it with a written rationale. |
| **Unsupported** | The full planned search found no adequate evidence. This does not by itself prove the claim is false. | Blocking: request a source, revise, remove, or accept with a rationale. |
| **Insufficient / conflicting evidence** | Evidence is too limited, only from untrusted sources, ambiguous, stale, partial, or trusted sources disagree. | Blocking: flags state which, and the user decides. |

**Check state (separate from the outcome).** A claim's *outcome* describes what the evidence says. Its *check state* describes whether the check actually ran: `completed`, `incomplete` (search timeout, quota exhausted, provider error, invalid model output), or `skipped_by_limit` (the per-job claim cap was reached). An incomplete check has **no outcome** and is shown as "Check incomplete", never as Unsupported. Think of a lab report: "negative" and "inconclusive" are results, while "sample lost in transit" is a different kind of fact and needs its own box on the form. On free tiers this matters even more, because quota exhaustion will be a routine cause of incomplete checks.

**Flags** explain an outcome: `conflict`, `only_untrusted_sources`, `below_corroboration_bar`, `needs_tier_a`, `stale`, `scope_mismatch`, `partial_support`, and `model_disagreement`.

These labels describe the system's evidence assessment, not a guarantee of truth. Source quality, recency, context, and retrieval coverage can affect the result. A lack of retrieved evidence must not automatically be treated as proof that a claim is false.

### 4. Review Visuals

After media is collected, the interface shows each segment's chosen visual next to its narration and linked claim, with the alignment result (`aligned`, `mismatch`, `uncertain`, or "Check incomplete") and the reason. If a visual cannot be verified, the system automatically falls back to a better candidate, a neutral visual, or a text card. The user can swap any visual, upload their own, or switch to a text card. The review is blocking only when a user-chosen visual fails, when the fallback is disabled, or when the user opts in to "review every visual".

### 5. Continue Through Video Production

Once the script passes the claim gate (or the user explicitly resolves flagged claims) and the content check, the workflow continues through voice-over, composition, rendering, **post-render verification**, and manual review and download. The system preserves traceability from a claim to its script segment, to the verified asset shown during that segment, and to its time range in the rendered video.

### 6. Track Jobs and Review History

Users can:
- View overall and per-stage progress.
- Inspect logs, outputs, evidence, source tiers, retrieval queries, visual checks, and errors.
- Watch generated videos and review scripts, media, and audio artifacts.
- See which claims and visuals were flagged and how they were resolved, and which were accepted by the user as overrides.
- Download a **fact-check report** with every claim, source, quote, outcome, decision, and visual verification.
- Retry a failed stage or revise and rerun a previous job.
- Browse job history with filtering and search.
- Delete a job and its stored artifacts and evidence.
- See when a job or artifact will expire under the retention policy.

## Fact-Checking Pipeline

This is the project's core contribution. The full specification is in `ARCHITECTURE.md` §4; this section states what it does.

### Guarantees

1. **Two surfaces are checked: words and pictures.**
2. **Evidence-only verdicts.** The assessor never answers "is this true?"; it reports what each supplied source says about the claim.
3. **Models label evidence; code decides the verdict.** Per-source stance labels come from a model, but the outcome is computed by a deterministic aggregator using source tiers and policy.
4. **Trust is enforced in code**, through domain restrictions and tier rules, never merely requested in a prompt.
5. **No quote, no evidence.** Every quote a model cites is verified by code to appear verbatim in the retrieved passage.
6. **A failed check is not a verdict.** `unsupported` is assigned only after the planned retrieval path ran to completion; otherwise the check is `incomplete`.
7. **Nothing passes silently.** Blocking items stay blocking until a human records an immutable decision, and user overrides are never turned into "verified" facts.
8. **Everything is reproducible and auditable**: queries, tiers, models, prompt versions, trust-list version, and decisions are stored.

### Stages (F1–F9)

**F1 — Script preparation.** The script is stored as segments with stable IDs and per-segment `visual_intent`. Segments carrying statistics, dates, or abstract claims default to rendered cards, because a stock photo cannot verify a number and may imply the wrong thing.

**F2 — Claim extraction.** One structured pass plus a batch self-check:
- *Selection:* each sentence is labeled verifiable, partially verifiable, or non-verifiable (opinion, prediction, subjective, call to action, or unresolved ambiguity). Nothing is dropped silently.
- *Disambiguation:* pronouns, relative times ("last year"), and vague scope are resolved from the script's own context; what cannot be resolved is flagged with a clarification hint.
- *Decomposition:* compound statements become **atomic, standalone** claims with units, qualifiers, and subjects spelled out.
- *Tagging:* each claim gets a type (statistic, date/event, attribution, causal/scientific, general fact, other), a topic, entities, a time scope, a structured numeric value where relevant, and `high_impact` (health, legal/financial, safety, elections, accusations) and `time_sensitive` flags.
- *Cap:* if claims exceed the per-job cap, they are ranked by impact and importance; the overflow is shown as `skipped_by_limit`.

**F3 — Query planning.** One batched model call plans up to two non-leading queries per claim, tagged `neutral`, `support_seeking`, or `contradiction_seeking`. High-impact and causal/scientific claims must get a contradiction-seeking query, to counter confirmation bias. If the model call fails, template queries are used.

**F4 — Tiered evidence retrieval.** Sources are tried cheapest and most trusted first, and the cascade stops as soon as the evidence is sufficient:

| Retrieval tier | Source | Cost |
|---|---|---|
| 0 | **Evidence ledger**: earlier evidence-based assessments with their provenance (never user overrides) | Free |
| 1 | **Existing fact-checks** from a fact-check claim-search API, kept only if the publisher is trusted and the review addresses the same claim | Free within quota |
| 2a | **Structured knowledge**: Wikidata and Wikipedia | Free |
| 2b | **Trust-list-restricted search**, with our own fetch of the top pages | Search credits |
| 3 | **Open web** (denylist applied), only if tiers 0–2 were not sufficient and web budget remains | Search credits (scarcest) |

Think of a library: the librarian's own shelves, then published corrections, then the vetted reference section, and only last the open street.

**F5 — Evidence processing.** Pages are fetched through an SSRF-guarded fetcher, reduced to main text, split into passages, and ranked against the claim (keyword match boosted by entity and number matches). Evidence is grouped by **independence** (ten outlets repeating one wire story count as one source), and **freshness** is computed (stale evidence cannot support a time-sensitive claim). Only metadata and a short verified quote are stored; full page text is never persisted.

**F6 — Claim assessment.**
1. *Stance labeling (model, no tools):* for each source, does it address this claim (exact, partial, none), and does it support, contradict, give mixed evidence, or is it irrelevant? Each answer comes with a verbatim quote and, for numbers, the extracted value.
2. *Validation (code):* schema, known evidence IDs, and verbatim-quote check.
3. *Verdict aggregation (code):* numbers and time scopes are compared by code; trusted and untrusted sources are weighed by policy.

| Situation | Outcome |
|---|---|
| Full retrieval path ran; no relevant evidence | Unsupported |
| Relevant evidence only from untrusted sources | Insufficient/conflicting (`only_untrusted_sources`) |
| Trusted sources both support and contradict | Insufficient/conflicting (`conflict`) |
| Trusted sources contradict; none support | Contradicted |
| Trusted sources support, none contradict, and the corroboration bar is met | Supported |
| Trusted support exists but the bar is not met (independent sources; a tier A source for high-impact claims) | Insufficient/conflicting (`below_corroboration_bar` / `needs_tier_a`) |
| Evidence is partial, stale, or about a different scope or period | Insufficient/conflicting (`partial_support` / `stale` / `scope_mismatch`) |
| Retrieval was cut short and the evidence so far does not decide it | **Check incomplete** |

High-impact claims are assessed twice with the evidence in a different order; disagreement yields insufficient/conflicting with `model_disagreement`. Unsupported or under-corroborated claims get **one** capped refinement pass with a reformulated query.

**F7 — Review gate.** Everything except supported claims (and non-checkable opinions, predictions, subjective statements, calls to action, and by default unresolved ambiguities) is blocking, including incomplete and skipped checks.

**F8 — Human review and revision.** For each blocking claim the user chooses: **accept** (a written rationale is required for non-supported claims; the claim is marked "accepted by user" everywhere), **revise** (own wording, or a correction suggestion that may only restate what the evidence quotes support), **remove**, or **request review** (a broader retrieval pass with one extra query, without using a revision round). A revision creates a new script version; unchanged claims reuse their earlier assessments so settled claims do not re-spend quota. After the round cap, only "accept remaining" or "cancel" is offered.

**F9 — Visual alignment check.** Four layers close the "true script, wrong picture" gap:
1. *Plan:* each segment's visual intent names the subject and its look-alikes (for an apple: banana, pear, peach, tomato).
2. *Score:* several stock candidates per segment are scored locally with a CLIP-style image-text model. The check is zero-shot classification over the subject **and its look-alikes**, plus an absolute similarity check and a metadata cross-check, so "apple vs. banana" is detectable by margin, not just "looks fruity".
3. *Verify:* for segments that carry a claim, a bounded vision-LLM call checks that the subject is visible and that the image does not contradict the claim. The model describes objects and scenes only and never identifies people.
4. *Re-verify the render:* after rendering, deterministic invariants (the right asset in each slot, captions equal to the script, audio matched to the approved script, card text derived from the assessed claim) and a sampled-frame check at each claim-bearing segment catch composition bugs.

When a visual cannot be verified, an automatic **fallback ladder** runs: next-best aligned candidate → neutral illustrative visual → text card (which cannot be wrong). Known limits: image-text models are weak on fine distinctions (varieties, counts, specific buildings or events), so claims about specific entities, numbers, or events prefer cards and neutral visuals.

### Trust List and Evidence Tiers

Sources are classified by a **versioned, reviewable list** (`config/trusted_sources.yaml`) with three trust levels:

| Trust tier | Examples of what belongs | May do |
|---|---|---|
| **A** | Government agencies, intergovernmental bodies, national statistics offices, peer-reviewed literature | Support or contradict any claim, including high-impact ones |
| **B** | Major news agencies, established reference works, trusted fact-check publishers | Support or contradict ordinary claims; corroborate high-impact ones |
| **C** | Anything not on the list | Context only: can raise a flag, can never clear one |

Rules: only listed domains are trusted (no automatic trust by domain suffix); entries have a rationale, topics, and optional restrictions (for example, not usable for high-impact claims); a denylist drops content farms before fetching; the list version is stored with every assessment; and a weekly report lists the unlisted domains that appeared most often, as candidates for review. A trusted source can still be wrong or outdated, so publication dates always stay in the record.

### Evidence Ledger

The ledger is a cache of **earlier evidence-based assessments with their provenance**, not a database of "verified facts". Entries expire by claim type (for example, 14 days for time-sensitive claims, 90 for statistics, 365 for dates and general facts), are reused only if their sources are still trusted, and never include user overrides or failed checks. By default entries are private to the user who produced them.

## End-to-End System Flow

1. User submits an idea through the web app.
2. API validates the request, checks per-user and global quotas, and creates a generation job.
3. The orchestration engine records workflow state and schedules asynchronous work.
4. Planning service generates a content plan and a segmented draft script with visual intents.
5. **F2:** claim extraction produces atomic, standalone, typed claims.
6. **F3–F5:** query planning, tiered evidence retrieval, and evidence processing.
7. **F6:** stance labeling per source, then deterministic verdict aggregation, with one capped refinement pass where warranted.
8. **F7:** the review gate separates passing claims from blocking ones.
9. **F8 review loop:** the user resolves blocking claims; the script is revised and rechecked, or research is requested, until nothing blocking remains or the round cap is reached (after which the job waits for an explicit decision).
10. Script-level content safety check runs on the approved script.
11. Media service gathers several candidates per segment; voice service generates per-segment narration (in parallel).
12. **F9:** visuals are scored, verified, and, where needed, replaced by fallbacks; the user reviews any that remain flagged.
13. Composition service assembles the timeline, captions, and audio; render service exports the video.
14. **F9:** post-render verification checks the final video against what was approved.
15. User reviews the final draft and downloads the video, captions, and fact-check report.

**Important workflow rule:** fact-checking happens after a draft script exists and before downstream production is treated as final; visual verification happens before and after rendering. Flagged claims and visuals remain visible and must not be silently represented as verified.

### Canonical Job States

One shared vocabulary is used by the database, the SSE stream, and the UI:

`queued` → `planning` → `script_drafting` → `claim_extraction` → `evidence_retrieval` → `claim_assessment` → `review_required` ⇄ `revising` → `ready_for_production` → `content_check` → `media_collection` / `voice_generation` (parallel) → `media_alignment_check` ⇄ `media_review_required` → `video_composition` → `rendering` → `render_verification` → `completed`

Terminal and side states: `failed` (with a retry path), `cancelled`, and `expired` (artifacts removed under the retention policy).

## Recommended Architecture

Think of e2ecg as a production kitchen with a quality-control station. The planning station drafts the recipe, the fact-checking station checks the factual ingredients and, later, the plating, and only then does the dish leave. A workflow coordinator tracks every station, preserves state, and helps a job recover when a station fails.

### Deployment Topology (Free-Tier Cloud)

```
 Browser
   │
   ├── HTTPS ──► Vercel Hobby ── Next.js UI (pages, auth screens)
   │
   └── HTTPS (REST + SSE) ──► Oracle Always Free VM (Arm, 2 OCPU / 12 GB)
                                 ├─ Caddy         TLS reverse proxy
                                 ├─ API           NestJS/Fastify, stateless
                                 ├─ Worker        activities: LLM calls, retrieval, fetch,
                                 │                Piper TTS, FFmpeg composition/render
                                 ├─ Vision svc    local CLIP image-text scoring
                                 ├─ Temporal      server + its own Postgres (on the VM)
                                 └─ Temporal UI   private, reached via SSH tunnel only
                                       │                         │
                                       ▼                         ▼
                              Neon Postgres              Cloudflare R2
                              (app data: users,          (scripts, media, thumbnails,
                               jobs, claims, evidence,    audio, videos, captions, reports)
                               assessments, media checks)

 Outbound calls from the worker: free-tier LLM API(s), fact-check API, Wikipedia/Wikidata,
 a search API with domain filters, trusted source sites, Pexels/Pixabay.
```

| Component | Runs on | Why |
|---|---|---|
| Web UI | Vercel Hobby | Free, zero-ops hosting for Next.js. Personal/non-commercial use only. |
| API, workers, Temporal, Piper, FFmpeg, vision service | One Oracle Always Free Arm VM | The only free option with enough CPU and memory. Typical free container PaaS tiers are far too small (a few hundred MB of RAM, sleeping after inactivity). |
| App database | Neon free Postgres | Lives off the VM, so job history survives a VM loss. Scales to zero when idle. |
| Temporal's database | Postgres container on the VM | Temporal needs a low-latency, always-on store; its history is disposable because the app database is the state of record. |
| Artifacts | Cloudflare R2 | Free storage allowance with free egress, so video downloads cost nothing. |
| TLS and public endpoint | Caddy with a free subdomain, or a Cloudflare Tunnel if you own a domain | The browser connects to the API directly for SSE. |
| CI/CD | GitHub Actions + GitHub Container Registry (verify current limits) | Build images, push, and deploy to the VM over SSH. |

**Design rule: durable truth lives off the VM.** The VM must be reproducible from the repository in under an hour. On startup, the API runs a **reconciliation pass** that marks jobs with no live workflow as failed-and-retryable, so a rebuilt VM never leaves orphaned jobs.

### Free-Tier Reality Check

Figures below were checked in November 2026 and **will drift**. Re-verify before each milestone and before any public demo.

| Service | Used for | What you get free | The catch |
|---|---|---|---|
| Vercel Hobby | Web UI | About 100 GB data transfer, ~1M edge requests, ~1M function invocations, ~4 hours of active CPU per month | Personal, non-commercial use only; hitting a cap pauses the project instead of billing. |
| Oracle Always Free (Arm) | API, workers, Temporal, vision, rendering | 1,500 OCPU-hours and 9,000 GB-hours per month, equivalent to **2 OCPU and 12 GB** always-on (cut from 4 OCPU / 24 GB in 2026) | Arm capacity is often unavailable in popular regions and can take days or weeks to obtain; idle instances can be reclaimed; no support. |
| Neon (free) | App database | Roughly 0.5 GB per project, scale-to-zero after about 5 minutes idle, a monthly compute-hour allowance | Small storage; cold-start latency; held-open connections burn the allowance. |
| Supabase (alternative) | App database | 500 MB database, free projects limited to two | Projects auto-pause after a week of inactivity. |
| Cloudflare R2 | Artifacts | 10 GB storage, 1M Class A and 10M Class B operations per month, free egress | Rendered videos and thumbnails fill 10 GB fast. |
| Fact Check Tools API | Retrieval tier 1 | Free claim search over published fact-check reviews, within standard quota | Covers only claims that publishers have reviewed, so misses are normal; confirm the current quota. |
| Wikipedia / Wikidata APIs | Retrieval tier 2a | Free, with polite-use rate limits | Wikipedia is a tertiary source: tier B and not for high-impact claims. |
| Search API with domain filters (e.g., Tavily) | Retrieval tiers 2b and 3 | A **monthly** credit allowance (about 1,000 credits per month on one provider's free plan; a basic search costs one credit) | A monthly cap that binds before daily LLM caps; confirm that the hard domain-restrict mode and terms fit. |
| Free-tier LLM APIs (e.g., Gemini API, Groq) | Planning, extraction, queries, assessment, vision checks | Rate- and day-limited; caps vary per model and change without notice | Some restrict serving end users in certain regions or allow the provider to use submitted data. **Read the current terms before launch.** |
| CLIP-family model on the VM | Visual scoring | Free (open weights), no API quota | Uses VM memory and CPU (to be measured); weak on fine distinctions. |
| Temporal Cloud | (not used) | Trial credits only | No permanent free tier, so Temporal is self-hosted. |
| Render / Fly.io / Koyeb | (not used) | Render's free web service sleeps after inactivity and is tiny; Fly.io and Koyeb no longer offer free compute for new accounts | Cannot host Temporal, workers, or rendering. |

### Frontend

- Next.js with TypeScript and App Router, deployed on Vercel Hobby.
- Handles idea submission, job progress, claim review (with source tiers and quotes), media review, the fact-check report, artifact previews, and job history.
- Live progress comes directly from the API's SSE endpoint.
- Hobby is restricted to personal, non-commercial use. If the project is ever monetized, move the UI to a plan whose terms allow it.

### Backend API

- NestJS (or Fastify) on Node.js, in a container on the VM behind Caddy.
- Owns authentication integration, job creation, permissions, validation, quota checks, review-decision handling, and access to job/artifact data.
- Stateless. CORS is restricted to the deployed UI origin; all endpoints require an authenticated session except the health check.

### Durable Orchestration

- **Self-hosted Temporal** on the VM, with its own Postgres container. A lighter queue-based approach remains a documented fallback if Temporal proves too heavy.

Orchestration design rules:
- **Pass references, not payloads.** Activities exchange artifact IDs and storage keys, never whole scripts, media, or videos.
- **Keep workflow code deterministic.** Database writes and event publishing happen inside activities.
- **Heartbeat long activities** (rendering, vision scoring) and set explicit timeouts.
- **Retry semantics are explicit.** Transient failures retry with backoff. If an activity exhausts its retries, the workflow waits for a user-triggered retry signal instead of closing.
- **Quota exhaustion is not a transient error.** It pauses or degrades the affected check and marks it incomplete, rather than burning retries against a limit that resets later.
- **Duplicate starts are an explicit design choice**, configured and tested.
- **Both review loops are real loops** (claims and visuals), capped, signal-driven, and fed by the user's recorded decisions.

### Worker Services

Start with **one worker process** with clear module boundaries and separate task queues, and split into separate deployables only when measurement justifies it. Queues: planning, fact-checking, media, vision, voice, composition, render. Render and vision scoring run at concurrency 1 and never overlap, because they compete for the same two cores.

### Database and Artifact Storage

- **App database:** Neon Postgres via Prisma or Drizzle with a pooled connection string. Stores users, jobs, steps and events, claims, retrieval runs, evidence metadata, assessments and their per-source stances, review decisions, media checks and decisions, the evidence ledger, artifact records, and usage records.
- **Keep the database small.** It holds metadata and short excerpts only; scripts, media, audio, videos, thumbnails, and reports go to object storage.
- **Object storage:** Cloudflare R2 (MinIO locally), through one S3-compatible interface.
- **Retention is mandatory.** Artifacts (including thumbnails and reports) expire automatically (default 14 days) via lifecycle rules plus a cleanup job that marks jobs `expired`.
- Access is through short-lived signed URLs; the browser never receives storage credentials.
- **Backups:** a weekly `pg_dump` of the app database to a separate R2 prefix.

### Real-Time Updates

- Server-Sent Events from the API on the VM, using the canonical job states plus claim and media check counts.
- **Every event is persisted** in a `job_events` table with an increasing sequence number; the SSE handler polls it only while a client is connected and supports `Last-Event-ID` replay. The stream is a convenience layer, never the only record of progress.
- No Redis and no `LISTEN/NOTIFY`: a held-open listener would keep Neon's compute awake.

### Authentication and Security

- Auth.js in the Next.js app issues signed tokens that the API validates on every request.
- Per-user authorization is derived from the session, never from client-supplied IDs.
- Secrets live in Vercel environment variables, GitHub Actions secrets, and a root-only `.env` on the VM. Only ports 80/443 are exposed; Temporal's UI and databases stay on localhost.

### Deployment and Observability

- **Deployed stack:** Vercel (UI), the Oracle VM running `docker-compose.free.yml`, Neon, and R2. **Local stack:** `docker-compose.dev.yml` adds local Postgres and MinIO.
- **Start early:** request the Oracle VM in week 1; fallback is running the worker on a spare local machine connected to Temporal.
- **Sizing (rough estimates, to be measured):** roughly 4–5.5 GB typical and 8–9 GB peak of the 12 GB, with render and vision concurrency fixed at 1 and the vision runtime kept small (ONNX preferred).
- **Availability reality:** a demo-grade deployment. The VM is a single point of failure and free-tier terms can change. Reconciliation, off-VM data, backups, and reproducible provisioning exist to make recovery quick, not to promise uptime.
- **MVP observability:** structured JSON logs correlated by job and workflow, the private Temporal UI, an admin page with stage metrics, fact-check metrics (outcomes, incomplete-check reasons, tier-resolution rates, ledger hit rate, credits per job) and visual metrics, and a free uptime monitor. A Grafana stack and tracing are deferred.

## High-Level Components

- Authentication and User Accounts
- Idea Intake and Prompt Builder
- AI Planning and Script Generation (segments and visual intents)
- Claim Extraction (selection, disambiguation, decomposition)
- Query Planning
- Tiered Evidence Retrieval, Trust List, and Evidence Ledger
- Evidence Processing
- Claim Assessment and Verdict Aggregation
- Claim Review and Script Revision
- Script Content Safety Check
- Media Discovery and Curation
- **Visual Alignment Verification**
- AI Voice Synthesis
- Video Composition, Rendering, and Post-Render Verification
- Fact-Check Report
- Progress Timeline and History UI
- Orchestration and Workflow State
- Quota, Usage Tracking, and Retention
- Provider Abstraction and Configuration

## Recommended Tech Stack (Free-Tier Cloud)

"Free" does not mean unlimited or production-reliable. Candidates below are starting points, not commitments, and limits must be re-checked during implementation.

| Layer | Choice | Purpose |
|---|---|---|
| Frontend | Next.js (TypeScript, App Router) on Vercel Hobby | Submission, progress, claim and media review, history UI |
| Backend API | NestJS or Fastify on Node.js, containerized on the Oracle VM | Job API, authorization, quotas, review handling |
| Orchestration | Self-hosted Temporal (Docker, on the VM) | Durable multi-step workflows and retries |
| App database | Neon free Postgres | Jobs, claims, evidence metadata, assessments, decisions, media checks, ledger, events, users |
| Temporal persistence | Postgres container on the VM | Workflow history |
| Object storage | Cloudflare R2 (MinIO locally) | Scripts, media, thumbnails, audio, video, reports |
| Real-time updates | SSE reading the persisted `job_events` table | Live workflow and review progress |
| Auth | Auth.js | Account and session management |
| LLM | One free-tier hosted API (including a vision-capable model) with an optional second free provider as quota fallback | Planning, extraction, query planning, stance labeling, correction suggestions, content check, vision checks |
| Existing fact-checks | A fact-check claim-search API | Retrieval tier 1 |
| Structured knowledge | Wikipedia / Wikidata APIs | Retrieval tier 2a |
| Search | One search API with a hard domain-restrict mode (candidate: Tavily; verify) | Retrieval tiers 2b and 3 |
| Page fetching | SSRF-guarded fetcher with main-text extraction | Evidence passages |
| Trust list | `config/trusted_sources.yaml` (versioned) | Source tiers, topics, restrictions, denylist |
| Media discovery | Pexels/Pixabay stock APIs and user-provided assets; no generative images | Candidate visuals with license/provenance metadata |
| Visual scoring | Local CLIP-family model on the VM (ONNX runtime preferred) | Zero-shot subject-vs-look-alike scoring, frame similarity |
| Voice synthesis | Piper (local, open source) | Per-segment narration. Unofficial TTS endpoints are avoided. |
| Video composition/render | FFmpeg | Compose and export video on a small VM. Remotion is deferred. |
| Reverse proxy / TLS | Caddy | HTTPS for the API and SSE |
| CI/CD | GitHub Actions + GHCR | Build, push, and deploy |
| Observability | JSON logs, Temporal UI, DB-backed metrics, free uptime monitor | Debugging and reliability metrics |

Keep external services behind small interfaces where switching providers is realistic, one implementation per interface for now (plus the LLM fallback exception). Do not build a broad abstraction framework before the first end-to-end workflow works.

## Configuration

- A single setup command (`npm run configure`) writes `.env.local`, validates keys, and derives a suggested `MAX_JOBS_PER_DAY` from the entered LLM and search quotas.
- Provider keys, quota ceilings (daily LLM requests, daily and **monthly** search credits, fact-check API), the fact-check policy (claim cap, queries per claim, corroboration bar, high-impact rules, round caps), the visual policy (candidates, frames, thresholds, vision-call cap), retention days, and per-job limits are all environment variables, so tuning to a changed free tier or a recalibrated threshold requires no code changes.
- `DEPLOYMENT_MODE=free` is reserved so a future paid mode can be added without renaming anything.
- Never put API keys in source control or expose them to the client.

## Conceptual Data Model

### User
`id`, `email`, authentication provider ID or password hash, profile metadata, `created_at`.

### Job
`id`, `user_id`, original idea and constraints, output format preset, overall status (canonical job state), review round counters, created/updated timestamps, artifact expiry timestamp.

### Job Step and Job Event
Steps: name, round, attempt, status, timestamps, error details, retry metadata. Events: a per-job increasing sequence number, event type, payload, timestamp, correlation IDs.

### Script Version
`id`, `job_id`, version number, a storage key for the script JSON (segments with stable IDs and visual intents), revision reason, created timestamp.

### Claim
`id`, `job_id`, `script_version_id`, the standalone claim text and a **fingerprint**, segment ID and location, claim type, topic, entities, time scope, structured numeric value, `high_impact` and `time_sensitive` flags, importance, checkability (with a non-checkable reason, including unresolved ambiguity), extraction metadata.

### Retrieval Run
One row per tier execution: claim, round, pass (initial / refinement / research), tier, provider, query text and intent, status (including skipped for quota), result count, credits used.

### Evidence Source
`id`, `claim_id`, round, retrieval run, **kind** (web page / structured data / existing fact-check / earlier check), **trust tier** (A/B/C), URL, publisher and domain, publication and retrieval dates, language, independence group, a short excerpt where permitted, content hash.

### Claim Assessment
A separate, **append-only** record per assessment run. Rechecking adds a new row instead of editing an old one: a ledger gets a new line, not an eraser.
- Check state (`completed`, `incomplete`, `skipped_by_limit`) and outcome (empty unless completed).
- Flags, rationale (model explanation plus a machine-generated breakdown), the model's advisory proposed outcome and confidence, aggregation details, model/prompt/trust-list/policy versions, failure reason, and a pointer to a reused earlier assessment.

### Assessment Evidence
The link between an assessment and each source it used, carrying the **stance**, whether the source addresses the claim, the verified quote, any extracted numeric value, and scope notes.

### Claim Review / Decision
Immutable once written: claim, assessment, decision (accept, revise, remove, request review), reviewer type, rationale, timestamp, and the resulting script version.

### Media Check and Media Review
- **Media check** (append-only): job, segment, linked claims, asset, phase (pre-render / post-render), method (CLIP, vision LLM, metadata, invariant, fallback step), check state, result (aligned / mismatch / uncertain), scores, rationale, model version, and sampled-frame thumbnails.
- **Media review** (immutable): segment, decision (accept override, swap candidate, replace upload, use text card), rationale, resulting asset.

### Evidence Ledger Entry
Fingerprint, claim text, type, topic, flags, outcome, compact evidence items with tiers and dates, trust-list version, expiry, scope (user or global), and hit counters.

### Artifact
`id`, `job_id`, optional script version or step reference, type (script, fact-check report, image, clip, voice, final video, captions, claim-to-segment map, frame thumbnail), object-storage key, size, metadata (including license/provenance for media), expiry timestamp.

### Usage Record
Job and user, provider, operation (LLM call, vision call, search, fact-check API, knowledge API, TTS, render), units, unit type, timestamp.

The schema is conceptual. Normalize it based on actual access patterns, audit requirements, and the free database's size cap.

## API Surface (Draft)

### Jobs and Workflow
- `POST /jobs`, `GET /jobs`, `GET /jobs/:id`
- `DELETE /jobs/:id` — delete a job with its artifacts and evidence
- `POST /jobs/:id/cancel`
- `GET /jobs/:id/steps`, `GET /jobs/:id/artifacts`
- `GET /jobs/:id/usage` — per-job provider usage against limits
- `GET /jobs/:id/stream` — SSE stream with `Last-Event-ID` replay
- `POST /jobs/:id/retry` — signals the waiting workflow, or resumes from persisted state if the workflow is gone
- `GET /quota` — remaining daily jobs and the global capacity state

### Claims and Evidence
- `GET /jobs/:id/claims`, `GET /claims/:id`
- `GET /claims/:id/evidence` — sources with tier, stance, and verified quote
- `GET /claims/:id/retrieval` — the queries and tiers used
- `POST /claims/:id/review` — record a review decision
- `POST /claims/:id/suggest-correction` — a grounded correction suggestion with supporting quotes
- `POST /jobs/:id/recheck` — create a new round after a script revision

### Media and Reports
- `GET /jobs/:id/media-checks`
- `POST /jobs/:id/media/:segmentId/review`
- `POST /uploads` — a signed upload URL for user-provided assets
- `GET /jobs/:id/fact-check-report`
- `GET /trust-list` — the active trusted-source tiers

### Operations
- `GET /health` — liveness and dependency checks, used by the uptime monitor

Sign-up and login are provided by Auth.js routes, not custom endpoints. These routes are a draft surface, not a commitment to expose every operation in the first release. Enforce authorization on every endpoint.

## Progress and History Requirements

- Every workflow stage emits structured status events using the canonical job states.
- The UI shows overall and per-stage progress; fact-check progress and visual-check progress are visible separately from video production.
- Each claim assessment links to the sources used, shows their tiers, quotes, and stances, and explains its outcome and flags.
- Persist workflow events, queries, evidence metadata, claim outcomes, visual checks, and review decisions for history and debugging.
- Make clear when evidence is unavailable, conflicting, stale, insufficient, or only from untrusted sources, and when a check is incomplete (including because a quota was reached).
- Show whether each flagged claim or visual was revised, removed, accepted with an explicit override, or left unresolved; mark overrides everywhere they appear.
- Include failure reasons and retry metadata, written in actionable language rather than raw stack traces.
- Show the final video, captions, fact-check report, download links, and expiry date when available.
- Show a clear "service is at capacity, try again after the reset" state instead of a generic failure when quotas are exhausted.

## Security, Source Quality, and Compliance

- Enforce per-user data isolation across jobs, claims, evidence, decisions, media checks, and artifacts.
- Keep secrets out of logs and out of browser responses.
- Respect source website terms, search-provider terms, rate limits, robots/access restrictions where applicable, and copyright.
- Store only the evidence snippets permitted by applicable terms; prefer URLs and minimal excerpts over copying pages. Full page text is processed transiently and never persisted.
- Preserve source provenance, tier, and retrieval timestamps so users can assess evidence context and recency.
- **Treat retrieved pages and images as untrusted input.** The assessor and the vision checker have no tools, content is delimited as data (text inside images included), outputs must match a strict schema, and every cited quote is verified against the retrieved passage.
- **Protect retrieval workers against SSRF and abuse:** `http`/`https` only; verify and pin resolved IPs; block private, loopback, link-local, instance-metadata, and Docker network ranges, including after redirects; cap redirects, size, and time; apply the trust-list denylist.
- **The vision pipeline never identifies real people** and describes objects and scenes only. User-uploaded images are not sent to a hosted vision model unless the user opts in.
- Keep media licensing/provenance metadata and use assets permitted for the intended use.
- **Check free-tier terms for your use case.** Free hosting and API tiers often restrict commercial use, serving end users in certain regions, caching results, or reuse of submitted data. Before opening the deployment to the public, confirm each provider's current terms and tell users which providers see their submitted ideas.
- **Run the content safety check on the approved script, before spending media, voice, and render resources.** Do not confuse general safety moderation with factual verification.
- **Label AI-generated content** in the UI and in the exported video's metadata.
- **Data lifecycle:** users can delete jobs; artifacts also expire automatically.
- Make the limits of automated checking clear: outcomes depend on extraction, retrieval coverage, source quality, and assessment accuracy; visual checks depend on image-text model accuracy.

## Cost and Resource Controls

A zero-cost deployment only stays zero-cost if usage is capped. Limits are enforced by configuration and derived from the free-tier quotas actually in force:

- **Quota-derived job cap.** Estimate the calls per job (planning, drafting, extraction and self-check, query planning, one assessment per claim, double-checks for high-impact claims, refinement, content check, up to six vision checks, plus revision rounds: roughly **30–45 LLM calls**) and divide the smallest relevant daily provider limit by it. Also derive a cap from the **monthly search-credit allowance** (about 20 credits per worst-case job, far fewer in practice because the ledger, existing fact-checks, and Wikipedia/Wikidata resolve many claims first). Set `MAX_JOBS_PER_DAY` to the minimum, and re-derive it whenever a provider changes its limits.
- Per-user daily job limit, with a global daily limit behind it, and a clear "at capacity" response.
- Maximum checkable claims per job (default around 12; extras are marked `skipped_by_limit`).
- Per-claim caps on queries, web searches, fetched pages, and evidence passed to the assessor; a per-job cap on extra searches; a refinement-pass cap.
- Maximum revision rounds and media-review rounds.
- Maximum media candidates per segment, frames per clip, and vision-LLM checks per job.
- Caching and deduplication: retrieval results by query and content hash, the evidence ledger for repeat claims, and reuse of unchanged claims' assessments across revision rounds.
- Render concurrency of 1, a maximum video duration (about 60 seconds), and a default resolution suited to a small VM (e.g., 720p vertical).
- Artifact retention with automatic expiry, to stay within object-storage limits.
- Every provider call writes a usage record, so consumption is visible per job and per day (and per month for search), with alerts at around 80% of any quota.
- A kill switch that stops accepting new jobs without taking the site down.

## Failure Handling and Reliability

- Retry transient failures with exponential backoff, tuned per activity (more aggressive for LLM rate limits, conservative for search, rare for render, never for SSRF-blocked fetches).
- Distinguish provider/network failures from a substantive assessment result. A search timeout is not an "unsupported" verdict; it is an incomplete check.
- **Degrade, don't pass.** If search credits run out, cheaper tiers still run and undecidable claims become incomplete. If the vision check cannot run, claim-bearing visuals fall back to text cards instead of passing unchecked.
- Treat quota exhaustion separately from transient errors, and fall back to the secondary LLM provider where one is configured.
- Mark unrecoverable failures with actionable user-facing errors; resume from a failed stage via the retry signal.
- If evidence retrieval or assessment fails, do not silently bypass the gate. Mark the check incomplete and follow the policy.
- Keep review decisions and script revisions auditable and append-only.
- Handle the sleeping database: expect slow first queries and retry connection errors briefly.
- **Recovery drills before launch:** (1) kill the worker mid-render and confirm the job resumes; (2) destroy and rebuild the VM and confirm the reconciliation pass cleans up in-flight jobs; (3) restore the app database from a backup.

## MVP Scope

The MVP should prove the core differentiator (a traceable, claim-level fact-checking workflow, plus verification that visuals match the narration, connected to video generation) before expanding into anything larger.

### Core MVP
- Basic user authentication and account isolation.
- Idea submission and asynchronous job creation.
- AI-generated content plan and segmented draft script with visual intents.
- Claim extraction with disambiguation, decomposition, and typed, standalone claims.
- Query planning and **tiered evidence retrieval** governed by a versioned trust list, with the evidence ledger.
- Claim assessment with per-source stance labeling, quote verification, **deterministic verdict aggregation**, the four outcomes, flags, and the separate check state.
- Claim-level UI showing source tiers, quotes, stances, rationale, flags, and review status.
- A review gate supporting accept, revise, remove, and request-review decisions, with immutable decisions and a revision loop.
- Rechecking claims when the script changes, with prior results preserved and unchanged claims reused.
- Script-level content safety check.
- Media retrieval with several candidates per segment, **visual alignment verification** (local scoring plus a bounded vision check), an automatic fallback ladder to text cards, and media review.
- Voice generation, FFmpeg-based composition and rendering, and **post-render verification**.
- Preview and download of the final video, captions, and an exportable fact-check report.
- Live progress and job history, including persisted claim, evidence, and visual-check results.
- Quota controls (daily and monthly), retention, and clear at-capacity messaging.
- A documented evaluation set (text and visual) and scoring results.
- A public deployment on the free-tier stack described above, with a reproducible local dev stack.

### MVP Constraints
- Limit supported topics, sources, model providers, and video formats if needed to keep evaluation manageable.
- Do not promise exhaustive fact-checking or universal factual accuracy.
- Do not require training a custom foundation model.
- Prefer a small number of well-tested integrations over many partially implemented providers.
- Keep provider usage and storage within free-tier limits via the cost and resource controls above.
- Keep the video output modest (short duration, moderate resolution) so rendering and visual scoring fit a 2-OCPU VM.

## Future Enhancements

- **Paid / managed deployment mode** and a documented Free → Paid migration path.
- **Publishing integrations** (YouTube, TikTok) with official APIs, explicit user approval, idempotent uploads, and checks of each platform's app-review and quota requirements first.
- Email notifications and completion alerts.
- Full observability stack (OpenTelemetry, Grafana, Prometheus, Loki) and alerting.
- Remotion-based templates and richer motion graphics.
- Generative image providers as a media fallback, with the same visual verification applied.
- Semantic (embedding-based) claim matching in the ledger; direct statistical-agency APIs as additional trusted sources.
- OCR for text-in-image checks and video-level temporal checks beyond sampled frames.
- Better source-quality, recency, and corroboration signals; more source providers.
- Claim dependency mapping; claim-level timestamps mapped directly to video segments in the player.
- Human review queues and collaborative approval workflows.
- Multi-style templates and brand kits; multiple script/video variants per idea.
- Multi-language generation and evidence retrieval.
- Analytics sync for post performance.
- User-configurable evidence policies and trust lists.
- Larger evaluation datasets and more advanced source-conflict resolution.

## Non-Goals for MVP

- Guaranteeing that every generated claim is true or that every relevant claim is found.
- Guaranteeing that every visual is a perfect depiction; the system verifies alignment on a best-effort basis and falls back to cards when unsure.
- Replacing expert review for high-impact or specialized topics.
- Building a new foundation model or training a model on a large viral-video corpus.
- Competing with professional timeline editors or attempting a full professional editing suite.
- Paid/managed deployment, automatic publishing, and email notifications (deferred).
- Deep social analytics and attribution.
- Enterprise organization management.
- Commercial operation on free tiers whose terms forbid it.
- Production-grade availability. The single VM is a known single point of failure, and free-tier terms can change without notice.

## Development Roadmap

The order puts the differentiator and its evaluation first, deploys early so hosting problems surface while they are cheap to fix, and keeps visuals simple until the fact-checking path works. Each phase should end in a demoable state. **Phase N in `todo.md` is step N here.**

1. **Foundation and accounts:** monorepo setup, `docker-compose.dev.yml`, configuration command, CI. **In the first week, request the Oracle VM** and create the Vercel, Neon, and R2 accounts. Record the verified free-tier limits in the repo.
2. **Auth and data:** Auth.js, schema and migrations on Neon, per-user isolation at the query layer, app shell.
3. **Walking skeleton, deployed:** workflow with stubbed activities, `job_events` persistence, SSE with replay, live progress UI. **Deploy it to the real free-tier stack now.** No real AI calls yet.
4. **Planning:** structured content plan and script generation with segment IDs and **visual intents**, schema validation, retry-with-repair, usage records, and quota counters.
5. **Claim extraction:** selection, disambiguation, decomposition, tagging, self-check, claim cap and prioritization.
6. **Evidence retrieval:** query planning; the tier cascade (ledger, existing fact-checks, Wikidata/Wikipedia, trust-list-restricted search, open web); the **trust list**; SSRF-safe fetching; evidence processing with independence grouping and freshness.
7. **Claim assessment:** stance labeling with verbatim-quote verification, deterministic verdict aggregation, flags, high-impact double-check, refinement pass, quota-aware fallback, and the review gate.
8. **Evaluation (early, not last):** annotated claim set (about 50–100 claims, with hard cases), record/replay cache, runner, metrics, ablations, fault injection, and baseline report.
9. **Review gate and revision loop:** claim review UI with tiers and quotes, decisions with immutable audit rows, research passes, grounded correction suggestions, revision loop with round cap, and recheck with carry-over.
10. **Content check, media, and voice:** script-level safety check, candidate collection from stock APIs with provenance, user uploads, Piper narration per segment.
11. **Visual alignment check:** local CLIP scoring against look-alikes, bounded vision-LLM check, fallback ladder, media review UI, media evaluation set and threshold calibration.
12. **Composition and rendering:** FFmpeg-first composition from verified assets, cards generated from assessed claims, captions, claim-to-segment map, and **post-render verification**; measure render time and memory on the real VM.
13. **Hardening:** quota-derived limits (daily and monthly), retention and expiry, backups, uptime monitoring, logs, retry tuning, fact-check report, and the three recovery drills.
14. **Documentation and acceptance:** setup docs, a free-tier terms checklist, and an end-to-end acceptance run against the MVP scope on the deployed stack.
15. **Optional, post-MVP:** publishing, email, observability stack, Remotion templates, paid mode.

## Evaluation and Success Metrics

Measure both product workflow performance and the quality of the fact-checking subsystem.

### Workflow Metrics
- Time from idea submission to first reviewable script/video draft.
- Job completion rate; failure rate and retry count per workflow stage.
- Video render success rate and render time on the deployed VM.
- Provider latency, quota use, and per-job usage against limits.
- Share of jobs delayed or degraded by quota exhaustion.

### Text Fact-Checking Metrics
- **Extraction:** coverage of checkable claims, precision, entailment by the source sentence, standalone quality, atomicity, correct handling of ambiguity.
- **Retrieval:** share of claims resolved at each tier, share resolved without search credits, evidence relevance, trusted-source hit rate, ledger hit rate.
- **Assessment:** agreement between system outcomes and a human-reviewed reference set; per-class precision and recall; the **unsupported-vs-contradicted** distinction; uncertainty handling; quote-verification failure rate; double-check disagreement rate; confidence calibration.
- **Incomplete-check handling:** whether provider failures are recorded as incomplete checks and never as outcomes.
- **Traceability:** proportion of assessments with a verified quote and a tier-labeled source.
- **Review-gate behavior and recheck consistency:** whether flagged or incomplete checks follow policy, revised claims are reassessed, and prior decisions remain auditable.

### Visual Verification Metrics
- Precision and recall of **mismatch detection** on near-miss pairs (look-alike subjects, wrong-but-plausible scenes).
- **False-alignment rate** (a wrong visual passed as aligned), the most important visual error.
- Fallback rate, uncertain rate, vision-LLM calls per job, and post-render verification accuracy.

### Ablations
Tiered vs. flat retrieval; hybrid aggregation vs. model-only verdict; with and without extraction self-check; assessment batch size; with and without contradiction-seeking queries; local scoring alone vs. with the vision check; with and without the look-alike list.

For an academic project, document the test-set construction, annotation procedure, scoring method, calibration of thresholds, and limitations. Avoid claiming the system is "accurate" based only on a few hand-picked demonstrations.

## Risks and Mitigations

| Risk | Why it matters | Mitigation |
|---|---|---|
| Claim extraction misses or mangles a statement | A claim that is never extracted, or is extracted without context, cannot be checked correctly. | Decontextualization, self-check, a visible list of non-checkable and ambiguous statements, and extraction metrics. |
| A wrong visual accompanies a true script | Viewers may believe the visual, defeating the text fact-check. | Visual intents with look-alikes, local scoring, bounded vision check, fallback ladder to cards, post-render verification. |
| Image-text model errs on fine distinctions | A near-identical wrong image may pass. | Prefer cards for entity/number/event claims, calibrate thresholds on near-miss data, track the false-alignment rate. |
| Retrieval finds weak or irrelevant sources | The assessment may appear evidence-based while relying on poor evidence. | Trust tiers, independence grouping, quote verification, relevance filtering, and human review. |
| Trust list is biased, incomplete, or outdated | Trusted sources can be wrong; missing sources cause unsupported results. | Versioned reviewable list with rationale, weekly unlisted-domain report, publication dates always stored. |
| Model overstates certainty or invents support | Users may mistake generated reasoning for proof. | Code-computed verdicts, verbatim-quote checks, no-tool assessors, high-impact double-check. |
| Ledger serves stale or wrong entries | Cached results can age badly. | Type-based TTLs, trust-list re-evaluation on read, no overrides stored, private scope by default. |
| Free-tier LLM is weaker or rate-limited | The core differentiator degrades, or jobs stall mid-pipeline. | Measure on the evaluation set, derive job caps from quotas, keep a fallback provider, record incomplete checks. |
| **Monthly search credits run out** | Web retrieval stops mid-month. | Tier order spends credits last, ledger and free APIs absorb most lookups, monthly ceiling and alerts, incomplete (not unsupported) when undecidable. |
| Free-tier terms or limits change | Oracle halved its free Arm allocation in 2026, and LLM free tiers change without notice. | Keep limits in configuration, re-verify before milestones, keep the stack reproducible. |
| Oracle VM unavailable, reclaimed, or never provisioned | Workers and Temporal have nowhere to run. | Request it in week 1, keep data off the VM, script provisioning, keep a local-worker fallback, run a VM-rebuild drill. |
| 2 OCPU / 12 GB is too small | Rendering and vision scoring can starve the API, Temporal, and the database. | Concurrency 1 for render and vision, non-overlapping phases, FFmpeg-first, ONNX runtime, measurement in Phases 11–12, and a lighter queue as fallback. |
| Database sleeps or hits its size cap | Cold starts slow requests; a full database blocks writes. | Retry on connection errors, store only metadata and excerpts, enforce retention, back up to R2. |
| Object storage fills up | Videos and thumbnails exceed the free allowance. | Automatic expiry, a duration cap, small thumbnails, usage alerts. |
| Free-tier terms forbid the intended use | A "free" plan may bar commercial use or restrict regions or data reuse. | Review terms per provider before public launch; treat the project as non-commercial; disclose providers; skip hosted vision for uploads by default. |
| Prompt injection via retrieved pages or images | Malicious content could try to steer an assessment. | Tool-less models, delimited data, strict schemas, quote verification, domain allow/deny rules. |
| SSRF through retrieval | A crafted URL could reach internal services such as Temporal. | Scheme and IP-range blocking (including after redirects), size and time caps, network isolation. |
| Copyright or terms restrict evidence storage | Saving full pages or excerpts may violate source rules. | Store URLs and metadata, keep excerpts minimal, process page text transiently, verify terms. |
| Pipeline becomes too complex for the project timeline | Many stages and integrations can delay a working demonstration. | One worker process, one implementation per interface, deploy the skeleton early, vertical slice first. |

## Open Decisions

- **Temporal vs. a lighter queue.** Self-hosted Temporal is the working choice; fall back to a simpler queue if it proves too heavy.
- **One database or two.** App database on Neon and Temporal's on the VM (current), or a single Postgres on the VM with frequent backups.
- **LLM provider(s).** Choose primary, fallback, and a vision-capable model after measuring quality on the evaluation set and reading each provider's terms.
- **Search provider and credit cost.** Confirm the hard domain-restrict mode, credit cost per search, and terms.
- **Initial trust list.** Decide the starter domains, tiers, topics, and the Wikipedia restriction.
- **Ledger scope.** Per-user (private) or global (more hits, needs a privacy review).
- **CLIP model and thresholds.** Pick by measured memory and speed on Arm; calibrate on the media evaluation set.
- **High-impact policy.** Two independent trusted sources (one tier A) as the default, or relax it if the free-tier budget requires.
- **HTTPS origin.** A free subdomain with Caddy, or a Cloudflare Tunnel with an owned domain.
- **Composition and rendering as one activity or two.** Currently split so a composition bug does not waste an expensive render.

## Scope Decisions in This Version (1.3)

| Decision | Reason |
|---|---|
| Check visuals as well as text (visual intents, local scoring, bounded vision check, fallback ladder, post-render verification) | A true script over the wrong picture still misleads; the core differentiator must cover what the viewer actually sees. |
| Rendered cards for numbers and abstract claims | A card built from the assessed claim cannot contradict it, and stock photos cannot verify numbers. |
| Models label evidence; code computes the verdict | Trust rules, independence counting, and number comparison are unreliable in a prompt and exact in code. |
| Tiered retrieval with a versioned trust list | Spends scarce search credits last, raises evidence quality, and makes trust auditable. |
| Evidence ledger of provenance-backed assessments, not "verified facts" | Saves quota without compounding model errors. |
| Verbatim-quote verification | Prevents invented evidence. |
| `unsupported` only after the full planned path ran | Quota or provider failures must never masquerade as verdicts. |
| Query planning in one batched call, with a contradiction-seeking query for high-impact claims | Conserves quota and counters confirmation bias. |
| Monthly search quota modeled explicitly | Free search allowances are monthly and often bind first. |
| Free-tier cloud deployment only, with a local dev stack | One deployment to build, test, and document, and it is publicly reachable. |
| Hybrid topology (Vercel + Oracle VM + Neon + R2) | No single free platform hosts the UI, workflows, rendering, database, and storage. |
| Durable data off the VM | The free VM can be reclaimed or rebuilt. |
| Self-hosted Temporal | Temporal Cloud has trial credits but no permanent free tier. |
| FFmpeg-first composition; local CLIP via ONNX preferred | Fits 2 OCPU / 12 GB far better than headless-browser rendering or a full deep-learning framework. |
| SSE polls `job_events`; no Redis or `LISTEN/NOTIFY` | Avoids an extra service and keeps the sleeping database asleep. |
| Quota-derived limits and mandatory retention | Zero recurring cost only holds if usage is bounded. |
| Deploy the walking skeleton early | Hosting surprises surface while they are cheap to fix. |
| Publishing deferred; output is download-only | Platform app reviews and quotas are a large, uncertain cost; publishing must stay user-controlled. |
| Evaluation moved ahead of media and rendering, with a separate visual evaluation | The differentiator needs evidence of quality before the surrounding pipeline grows. |

## Project Name

**e2ecg** means **End-to-End Content Generation**. The expanded project positioning is **Evidence-Grounded AI Video Generation and Fact-Checking Platform**.

## Current Status

Planning and specification stage, with scope narrowed to a free-tier, publicly deployed system. The next implementation milestone should be a small end-to-end vertical slice, deployed on the real free-tier stack:

**idea → segmented script with visual intents → atomic claims → tiered evidence → assessments → review/revision → approved script → verified visuals → rendered video → post-render verification → download with report**

This slice should demonstrate the project's main contribution before optional publishing, paid providers, and broader integrations are added.

`ARCHITECTURE.md` (§4) holds the full fact-checking pipeline specification, and `todo.md` breaks it into phases; the three documents share job states, outcome labels, configuration names, and phase numbers.
