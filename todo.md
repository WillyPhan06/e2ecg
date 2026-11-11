# e2ecg — Development To-Do

Version 1.3 · Derived from `README.md` (v1.3) and `ARCHITECTURE.md` (v1.3). Scope: **publicly deployed on free-tier cloud platforms**, zero recurring cost, with a local Docker Compose stack for development.

Phases are ordered so each one produces something runnable before the next begins, like building a house from foundation to roof rather than framing every room at once. **Phase N here is step N of the README's Development Roadmap**, so the three documents share one numbering. Every phase ends in a demoable state, even if the demo is rough.

Checkbox legend: `[ ]` not started · `[~]` in progress · `[x]` done
Relative size (solo developer): **S** about 1–2 days · **M** about 3–5 days · **L** a week or more. Sizes are rough and exist to help ordering, not to promise dates.

## How to Use This File

- References like *(ARCH §4.8)* point to sections of `ARCHITECTURE.md`; *(README: …)* points to a README heading.
- **Cross-cutting rules for every phase** (a task is not done unless these hold):
  - Every limit and threshold is configuration (ARCH §11.4), never a hard-coded constant.
  - Every call to a quota-limited provider writes a `usage_records` row (ARCH §6, §15).
  - No secrets in the repo, logs, or browser responses.
  - New behavior has a focused test; new failure modes have an explicit user-facing message.
  - **Fact-check invariants** (test them wherever they apply): a failed or skipped check is never recorded as an outcome; `unsupported` is only assigned after the planned retrieval path completed; user overrides are never written to the evidence ledger; every cited quote is verified verbatim; untrusted (tier C) sources never clear a flag.
  - If a free-tier limit or term differs from `docs/free-tier-limits.md`, update that file and the README's Free-Tier Reality Check the same day.

## MVP Traceability (README Core MVP → Phase)

| README Core MVP item | Phase(s) |
|---|---|
| Authentication and account isolation | 2 |
| Idea submission and asynchronous job creation | 3 |
| Segmented script with visual intents | 4 |
| Claim extraction (disambiguation, decomposition, typed claims) | 5 |
| Query planning, tiered retrieval, trust list, ledger | 6 |
| Stance labeling, quote verification, deterministic verdicts, review gate | 7 |
| Documented evaluation set and scoring (text) | 8 |
| Claim-level review UI, decisions, revision loop, recheck | 9 |
| Script-level content safety check, media collection, voice | 10 |
| Visual alignment verification, fallback ladder, media review (+ visual evaluation) | 11 |
| Composition, rendering, post-render verification, preview, download, report | 12 |
| Live progress and job history | 3, 9, 11, 12, 13 |
| Quota controls (daily and monthly), retention, at-capacity messaging | 3, 4, 13 |
| Public deployment on the free-tier stack + local dev stack | 1, 3, 13, 14 |

---

## Phase 1 — Foundation & Accounts  ·  Size M

*The slab and the permits: repo layout, local stack, CI, and, most importantly, getting the free accounts and the VM requested on day one, because free Arm capacity can take days or weeks to obtain.*

**Do first (week 1):**
- [ ] Request the Oracle Always Free Arm VM (ARCH §12.2). Retry across availability domains or use capacity-retry automation; note the home-region constraint. Record the outcome date.
- [ ] Create Vercel (Hobby), Neon, Cloudflare R2, GitHub Container Registry, and an external uptime-monitor account
- [~] Create `docs/free-tier-limits.md`: baseline allowances and terms (UI host, VM, database, object storage, LLM including vision, search **with monthly credits and credit cost per search**, fact-check API quota, Wikipedia/Wikidata rate limits, stock media), each with a "checked on" date (README: Free-Tier Reality Check); provider-specific values remain provisional until account access is available (README: Free-Tier Reality Check)

**Repository and tooling:**
- [x] Initialize monorepo (pnpm workspaces or Turborepo): `apps/frontend`, `apps/api`, `apps/workers`, `apps/vision`, `packages/shared`, `config/`, `eval/`
- [x] Shared TypeScript config, ESLint, Prettier across packages
- [x] Define the full environment variable schema in `.env.example` (ARCH §11.4): limits, fact-check policy, visual policy, and the reserved `DEPLOYMENT_MODE=free`
- [x] Build `scripts/configure.ts` / `npm run configure` (ARCH §11.3)
  - [x] Choose target: local dev or deployed free-tier stack
  - [x] Write `.env.local` (or an `.env.production` template) without overwriting unrelated values
  - [~] Lightly validate each provider key (LLM, vision model, search, fact-check API, stock media), the Neon connection, and R2 reachability; the script currently reports missing credentials and defers live checks until they are supplied
  - [x] Derive a suggested `MAX_JOBS_PER_DAY` as the minimum of the LLM-derived and search-derived budgets (ARCH §15)
- [x] Write `docker-compose.dev.yml`: app Postgres, MinIO, Temporal + its Postgres, API, worker, vision service (ARCH §12.6)
- [x] Write the `docker-compose.free.yml` skeleton for the VM: Caddy, API, worker, vision service, Temporal, Temporal Postgres, Temporal UI under a profile (ARCH §12.5)
- [x] CI (GitHub Actions): lint, typecheck, unit tests on every PR
- [x] CI: build multi-arch (`linux/amd64`, `linux/arm64`) images and push to GHCR; confirm every base image has an `arm64` build
- [x] Dev-setup doc (`CONTRIBUTING.md`) pointing to `npm run configure`

**Exit criteria:** a fresh clone can run `npm run configure` (local), `docker compose -f docker-compose.dev.yml up`, and reach a "Hello World" page on `localhost`; accounts exist; `docs/free-tier-limits.md` is filled in; the VM is either provisioned or has a dated, retrying request plus a decision date for the local-worker fallback (ARCH §17).

---

## Phase 2 — Auth & Data Foundations  ·  Size M

*Before anything can be a "job," the app needs to know who is asking and somewhere durable to write things down.*

- [ ] Auth.js in the Next.js app issuing signed session tokens (ARCH §3.1); provider choice recorded in the repo
- [ ] API `AuthModule`: verify token signature and expiry using `AUTH_SECRET`; attach `userId` to every request; `GET /health` is the only unauthenticated route (ARCH §3.2)
- [ ] Postgres schema + migrations (Prisma or Drizzle) for every table in ARCH §6: `users` (+ Auth.js adapter tables), `jobs`, `job_steps`, `job_events`, `script_versions`, `claims`, `retrieval_runs`, `evidence_sources`, `claim_assessments`, `assessment_evidence`, `claim_reviews`, `media_checks`, `media_reviews`, `evidence_ledger`, `artifacts`, `usage_records`
  - [ ] `claim_assessments` check constraint: an outcome exists if and only if `check_state = 'completed'`
  - [ ] `media_checks` check constraint: a result exists if and only if `check_state = 'completed'`
  - [ ] Unique constraints: `job_steps(job_id, step_name, round, attempt)`, `script_versions(job_id, version_number)`, `evidence_ledger(scope_key, fingerprint)`
- [ ] Indexes from ARCH §6 (history, events, claims and fingerprints, retrieval runs, evidence and domains, assessments, reviews, media checks, ledger, artifacts and expiry, usage)
- [ ] Configure pooled (app) vs direct (migrations) Neon connections; add a short retry for connection errors to absorb cold starts (ARCH §6, §8.4)
- [ ] Next.js app shell: layout, navigation, auth-aware routing (`/dashboard`, `/jobs/new`, `/jobs/[id]`, `/jobs/[id]/report`, `/trust-list`, `/settings`)
- [ ] Registration/login flow wired to Auth.js
- [ ] Enforce per-user isolation at the query layer for every job-scoped table, including the new fact-check and media tables (ARCH §13)
- [ ] Test: user A can never read or modify user B's jobs, claims, evidence, decisions, media checks, or artifacts

**Exit criteria:** a user can sign up, log in, and see an empty dashboard scoped to their account, locally and against the real Neon database, with the complete schema migrated.

---

## Phase 3 — Walking Skeleton, Deployed  ·  Size L

*The expo station goes up, and the food truck is driven onto the street, before any real cooking happens. Deploying a stubbed pipeline now means capacity, TLS, and CORS surprises show up while they are cheap to fix.*

**Orchestration core (ARCH §3.3, §3.4):**
- [ ] Stand up self-hosted Temporal with its own Postgres via Compose
- [ ] Define `VideoGenerationWorkflow` with **stubbed activities** and the full canonical state machine, including both review loops (claim review and media review), the research pass, and render verification (README: Canonical Job States)
- [ ] `stage()` wrapper: record start/finish; on exhausted retries set `failed` and wait for `retryStage` or `cancelJob` signals
- [ ] Define task queues (`e2ecg-planning`, `e2ecg-fact-checking`, `e2ecg-media`, `e2ecg-vision`, `e2ecg-voice`, `e2ecg-composition`, `e2ecg-render`) polled by **one worker process**; set render and vision concurrency to 1
- [ ] Helper activities `recordStep` and `setJobState` that write `job_steps` (with `round`), `job_events`, and `jobs.status` in one transaction (no DB writes in workflow code)
- [ ] Pass references (IDs, storage keys), never payload bodies, between activities
- [ ] Start options with explicit workflow ID conflict and reuse policies; integration test for duplicate starts (ARCH §8.1)

**API and quota (ARCH §3.2, §7, §15):**
- [ ] `JobsModule`: `POST /jobs` (validate, check kill switch and daily quotas, insert `Job`, start workflow `job:{jobId}`); 429 `at_capacity` with `resetsAt` and 503 `intake_paused`
- [ ] `GET /jobs`, `GET /jobs/:id`, `GET /jobs/:id/steps`
- [ ] `QuotaModule`: `GET /quota` (remaining per-user and global capacity, next reset using `QUOTA_RESET_TZ`)
- [ ] `HealthModule`: `GET /health` with database, Temporal, storage, and vision-service checks
- [ ] `POST /jobs/:id/cancel`, `POST /jobs/:id/retry` (both paths), `DELETE /jobs/:id` (ARCH §7, §8.3)
- [ ] `StreamModule`: SSE from persisted `job_events` with `Last-Event-ID` replay, keep-alive comments, polling only while connected, **no Redis and no `LISTEN/NOTIFY`**; event types `step_update`, `fact_check_update`, `media_check_update`, `job_state`, `job_completed`, `job_failed` (ARCH §10)
- [ ] `S3StorageProvider` against MinIO (local) and R2 (deployed); signed read URLs (ARCH §11.1)
- [ ] `ReconciliationWorkflow`: mark jobs with no live workflow as `failed: workflow_lost` (ARCH §3.5, §8.3)

**Frontend:**
- [ ] Idea submission form (`/jobs/new`) with the README Submit Idea fields and the remaining daily quota
- [ ] Live progress view (`/jobs/[id]`) using `EventSource` against the API origin, falling back to `GET /jobs/:id/steps`
- [ ] "At capacity, resets at …" and "intake paused" states instead of generic errors

**Deploy it for real (ARCH §12):**
- [ ] Provision the VM from a script (Docker, swap file, firewall, root-only `.env`); expose only ports 80/443; Temporal UI on localhost via SSH tunnel
- [ ] Caddy with TLS for the API hostname (free subdomain, or Cloudflare Tunnel if a domain is owned); CORS limited to the UI origin
- [ ] Deploy the UI on Vercel Hobby; the API, worker, and vision-service placeholder on the VM; connect Neon and R2
- [ ] CI/CD deploy workflow: pull the arm64 images from GHCR and restart over SSH
- [ ] Uptime monitor on `GET /health`
- [ ] Production smoke test: submit a job on the public URL and watch stubbed stages complete, including a simulated review-required and media-review-required pause

**Exit criteria:** submitting an idea on the **public** deployment creates a job that visibly walks through every stubbed state in real time, survives a browser refresh (replay via `Last-Event-ID`), and shows a clear at-capacity state when the daily limit is reached. No real AI calls yet.

---

## Phase 4 — AI Planning & Script Generation  ·  Size M

*The first real station comes online: turning a one-line idea into a segmented script that already says what should be on screen, with every call counted against the free quota.*

- [ ] Define `LLMProvider` (generic `generateStructured`, with optional image inputs) and the stage services `ScriptPlanner` and `ScriptReviser` (ARCH §11.1)
- [ ] Implement the primary free-tier hosted provider (final choice per ARCH §17)
- [ ] Implement `QuotaGuardedLLM`: daily-ceiling check, `usage_records` row per call, stage-to-model routing (including `LLM_MODEL_VISION`), fallback on rate or daily limits, non-retryable `QuotaExhaustedError` (ARCH §11.1, §15)
- [ ] Implement the optional second free provider as the fallback (the sanctioned exception to one-implementation-per-interface)
- [ ] Define the script schema (ARCH §4.3): `scriptVersion`, `asOfDate`, `title`, and segments with a stable `segmentId`, `text`, and `visual_intent` (`mode`, `subject`, `description`, `confusables`, `must_not_show`, `search_terms`, `card`)
- [ ] Prompt rules for `draftScript`: concrete-object/place/process claims default to `literal`; statistics, dates, and abstract claims default to `data_card`/`text_card`; every `literal` segment lists 3–5 plausible confusables
- [ ] Implement `planContent` and `draftScript` on `e2ecg-planning`; validate against the typed schema; retry-with-repair on malformed output
- [ ] Persist each script as JSON in object storage (`script/v{n}.json`) and as a `script_versions` row with `content_key`, plus an `artifacts` row with `expires_at` (ARCH §6, §9)
- [ ] Cap script length and estimated duration against `MAX_VIDEO_SECONDS`
- [ ] Unit tests: prompt → schema-valid output; every `literal` segment has confusables; quota-ceiling behavior; fallback routing
- [ ] Frontend: display the plan, segments, and visual intents in the job detail view

**Exit criteria:** a submitted idea produces a real segmented script with visual intents on the deployed stack, usage is recorded, and a simulated exhausted quota produces a clear failure or at-capacity message instead of a crash.

---

## Phase 5 — Claim Extraction  ·  Size M

*Decompose the script into atomic, standalone statements that can be checked, and be honest about the ones that cannot.*

- [ ] Define typed contracts (ARCH §4.4): the extraction output schema; claim types (`statistic`, `date_event`, `attribution`, `causal_scientific`, `general_fact`, `other`); topics; non-checkable reasons (`opinion`, `prediction`, `subjective`, `call_to_action`, `ambiguous_unresolved`, `other`)
- [ ] Implement the `ClaimExtractor` stage service and the `extractClaims` activity on `e2ecg-fact-checking`:
  - [ ] **Selection:** classify every sentence as verifiable, partially verifiable, or non-verifiable; store non-checkable statements with their reason (never drop them)
  - [ ] **Disambiguation:** resolve pronouns, relative times (using `asOfDate`), and vague scope from the script's own context; unresolved ambiguity becomes `ambiguous_unresolved` with an `ambiguity_notes` hint
  - [ ] **Decomposition:** split compound statements into atomic, **decontextualized** claims with units, qualifiers, and subjects spelled out; record anything added from context in `added_context`
  - [ ] **Tagging:** type, topic, entities, time scope, structured `numeric` for statistics, `importance`, `high_impact` (configurable `HIGH_IMPACT_TOPICS`), `time_sensitive`
  - [ ] **Self-check batch call** (`EXTRACTION_SELF_CHECK`): per claim, entailed by the source sentence / standalone / atomic; repair once, otherwise store as non-checkable with a note
- [ ] Compute the claim `fingerprint` (normalized text + numeric value/unit + time scope) and persist `claims` rows with extraction metadata
- [ ] Enforce `MAX_CLAIMS_PER_JOB`: rank by `high_impact`, then `importance`, then script order; the overflow is stored as `skipped_by_limit` and shown to the user
- [ ] Claim read endpoints: `GET /jobs/:id/claims`, `GET /claims/:id` (ARCH §7), scoped by owner
- [ ] Frontend: claims list with segment links, non-checkable statements and their reasons, ambiguity hints with a one-click clarification
- [ ] Tests on a fixture set: statistics, dates, attributions, opinions, predictions, calls to action, pronoun and relative-date resolution, compound sentences, unresolvable ambiguity, cap and ranking behavior, fingerprint stability

**Exit criteria:** a draft script produces an inspectable list of atomic, standalone, typed claims tied to script segments, with non-checkable and ambiguous statements visibly labeled.

---

## Phase 6 — Evidence Retrieval  ·  Size L

*Find sources worth trusting, within a free allowance, spending the scarcest resource (web search credits) last, and without ever letting a retrieved web page give the system orders.*

**Decisions first (record in `docs/` and ARCH §17):**
- [ ] Choose the first evidence providers and verify each one's current free allowance and terms: the fact-check claim-search API (quota), Wikidata/Wikipedia rate limits, and one search API (**hard domain-restrict mode, credit cost per search, monthly allowance, terms on caching and application use**)
- [ ] Write the **initial trust list** `config/trusted_sources.yaml` (ARCH §4.12): roughly 40–80 domains with `tier`, `topics`, `kinds`, `restrictions` (for example `not_for_high_impact`), and rationale in `notes`; plus `blocked_domains`; version it and add a loader with schema validation
- [ ] Expose the active trust list read-only: `GET /trust-list` and the `/trust-list` page

**Query planning (ARCH §4.5):**
- [ ] Implement the `QueryPlanner` and the `planQueries` activity: **one batched LLM call per job** returning up to `MAX_QUERIES_PER_CLAIM` queries per claim, each with `intent` (`neutral` / `support_seeking` / `contradiction_seeking`), `source_kind_hint`, optional `date_range`, `language`, and optional structured lookups
- [ ] Rule: every `high_impact` or `causal_scientific` claim gets at least one contradiction-seeking query
- [ ] Template-query fallback (claim text; entities + numeric keywords) when the batch call fails or returns invalid output
- [ ] Query normalization for caching

**Tiered retrieval (ARCH §4.6):**
- [ ] Define `EvidenceProvider` (per tier) and `PageFetcher`; write a `retrieval_runs` row for every tier execution (query, intent, tier, provider, status including `skipped_quota`, result count, credits)
- [ ] **Tier 0 — ledger:** exact-fingerprint lookup within `LEDGER_SCOPE`; apply the reuse conditions (unexpired; stored domains still trusted at the stored tier or higher; sufficiency still met; `high_impact` flag compatible) (ARCH §4.13)
- [ ] **Tier 1 — existing fact-checks:** claim search; keep a review only if its publisher is on the trust list **and** it addresses the same claim (claim-match check); store rating text, URL, publisher, review date
- [ ] **Tier 2a — structured knowledge:** Wikidata property lookups and Wikipedia summary; store as `structured_data` with property, value, unit, and as-of date
- [ ] **Tier 2b — trust-list search:** select domains matching the claim's topic (plus `general`), call the search API in hard-restrict mode (also filter client-side), then fetch the top `MAX_FETCH_PER_CLAIM` pages ourselves
- [ ] **Tier 3 — open web:** only when trusted evidence is below the requirement and `MAX_WEB_SEARCHES_PER_CLAIM` remains; apply the denylist before fetching; unlisted domains are tier C
- [ ] Implement the per-claim cascade with the **sufficiency** rule (independent trusted groups; tier A for high-impact; freshness for time-sensitive) and the "contradiction sought" stopping condition (ARCH §4.6.4–§4.6.5)
- [ ] Enforce budgets: `MAX_SOURCES_PER_CLAIM`, `MAX_EXTRA_SEARCHES_PER_JOB`, timeouts, `SEARCH_DAILY_LIMIT`, `SEARCH_MONTHLY_LIMIT`, `FACTCHECK_API_DAILY_LIMIT`; a tier skipped at a ceiling is recorded as `skipped_quota`
- [ ] Cache by normalized query and content hash

**Evidence processing (ARCH §4.7):**
- [ ] Build the **SSRF-safe fetcher**: `http`/`https` only; resolve and pin IPs; block private, loopback, link-local, instance-metadata, and Docker network ranges, including after redirects; cap redirects, size, and time; respect access rules (robots/terms); skip paywalled pages with a recorded reason
- [ ] Main-text extraction, language detection, metadata parsing (publisher, author, dates, canonical URL)
- [ ] Passage splitting and local ranking (BM25 + entity and number boosts); keep `PASSAGES_PER_SOURCE`, capped at `ASSESSOR_CONTEXT_CHARS_PER_SOURCE`
- [ ] **Independence grouping** (publisher domain + content hash / near-duplicate signature) and **freshness** (`age_days`, `stale` for time-sensitive claims past `FRESHNESS_DAYS_TIME_SENSITIVE`)
- [ ] Persist metadata, tier, kind, independence group, and a short excerpt only; hold full passages in worker temp storage and delete them when the fact-check rounds conclude
- [ ] Endpoints: `GET /claims/:id/evidence`, `GET /claims/:id/retrieval`, scoped by owner
- [ ] Weekly `TrustListReviewReport` listing frequent unlisted domains (ARCH §3.5)
- [ ] Tests: SSRF cases (private IP, redirect to private IP, metadata address, DNS rebinding, oversized body); trust-list tiering and restrictions; denylist; fact-check claim-match rejection of near-miss reviews; cascade stopping rules; ledger reuse and invalidation; independence grouping; freshness; quota-skipped tiers recorded correctly

**Exit criteria:** claims come back with tier-labeled evidence, queries and tiers are inspectable, trusted tiers are tried before the open web, SSRF tests pass, and retrieval failures or skipped tiers are recorded as such instead of as empty results.

---

## Phase 7 — Claim Assessment  ·  Size L

*The core differentiator: models label what each source says, code decides the verdict, and a check that could not run is never mistaken for an answer.*

**Stance labeling (ARCH §4.8.2):**
- [ ] Define typed contracts for the assessor output: per-evidence `addresses_claim` (`exact`/`partial`/`none`), `stance` (`supports`/`contradicts`/`mixed`/`irrelevant`), verbatim `quote`, `evidence_value`, `scope_notes`, plus `proposed_outcome`, `rationale`, `limitations`
- [ ] Implement the `ClaimAssessor` stage service: no tools; claim, type, time scope, `asOfDate`, and each source (`evidence_id`, **tier**, kind, publisher, dates, passage) in delimited data blocks; instruct "use only the supplied passages"
- [ ] **Validation (code):** schema, known evidence IDs, **verbatim-quote verification** (whitespace-normalized substring), rationale length and ID citations; one repair retry, then `incomplete` (`invalid_model_output`)
- [ ] `ASSESSMENT_BATCH_SIZE` (default 1); persist `assessment_evidence` rows with stance, quote, value, and scope notes

**Deterministic aggregation (ARCH §4.8.3):**
- [ ] Implement `VerdictAggregator` as a **pure function** (no model, no I/O)
- [ ] Numeric and time checks in code: unit normalization, `NUMERIC_TOLERANCE_PCT`, same-period mismatch → contradicts, different period or scope → mixed (`scope_mismatch`), stale → mixed (`stale`)
- [ ] The decision table (first match wins): no relevant evidence after a **complete** path → `unsupported`; only untrusted → `insufficient_or_conflicting` (`only_untrusted_sources`); trusted support and contradiction → `conflict`; trusted contradiction only → `contradicted`; trusted support only with the corroboration bar met → `supported`; support below the bar → `below_corroboration_bar` / `needs_tier_a`; partial, stale, or scope mismatch → `partial_support` / `stale` / `scope_mismatch`
- [ ] Policy inputs: `MIN_TRUSTED_SOURCES_PER_CLAIM`, `MIN_TRUSTED_SOURCES_HIGH_IMPACT`, tier-A requirement for high-impact claims, domain `restrictions`
- [ ] **Incomplete rule:** if retrieval was cut short (a tier skipped for failure or quota) and the evidence so far does not already decide the outcome, record `incomplete` with the right `failure_reason` (never `unsupported`)
- [ ] **High-impact double-check** (`HIGH_IMPACT_DOUBLE_CHECK`): second pass with reordered evidence; disagreement → `insufficient_or_conflicting` with `model_disagreement`
- [ ] Rationale = model explanation + machine-generated breakdown (counts by tier, independent groups, flags, decision-table row)
- [ ] Store `proposed_outcome`, confidence, `aggregation_meta`, trust-list version, policy version, model and prompt versions
- [ ] **Refinement pass:** for `unsupported` or flagged under-corroborated claims, one reformulated query through tiers 2b → 3, capped by `MAX_REFINEMENT_ROUNDS_PER_CLAIM` and `MAX_EXTRA_SEARCHES_PER_JOB`; re-assess that claim only
- [ ] Quota-aware behavior: on `QuotaExhaustedError` try the fallback provider, then mark the affected checks `incomplete` (`quota_exhausted_llm`)
- [ ] Append-only assessments; reuse prior assessments for unchanged fingerprints (`reused_from_assessment_id`)
- [ ] **Ledger writes:** after a job, write `completed`, evidence-backed assessments to `evidence_ledger` with TTL by claim type; never write overrides, incomplete, or skipped checks (ARCH §4.13)

**Review gate (ARCH §4.9):**
- [ ] Implement `applyReviewGate`: supported passes; contradicted, unsupported, insufficient/conflicting, incomplete, and skipped are **blocking**; opinions, predictions, subjective statements, and calls to action are non-blocking; `ambiguous_unresolved` is non-blocking unless `BLOCK_ON_AMBIGUOUS`
- [ ] Emit `fact_check_update` events with claim, blocking, and incomplete counts

**Tests:**
- [ ] Table-driven tests that exercise **every row** of the decision table, including high-impact, time-sensitive, numeric tolerance, and independence cases
- [ ] Invariant tests: incomplete never carries an outcome; `unsupported` requires a completed path; tier C alone never produces `supported`; ledger excludes overrides
- [ ] Quote-verification tests (fabricated and altered quotes are rejected)
- [ ] Prompt-injection fixtures (a page instructing the model to output "supported"; text inside an evidence passage posing as a system message)
- [ ] Failure-injection tests: LLM timeout, quota exhaustion mid-job, malformed JSON twice, search quota exhausted (tiers 0, 1, 2a still run)

**Exit criteria:** a draft script yields assessed claims with tier-labeled evidence, verified quotes, a rationale showing which rule fired, and flags; failures show as "Check incomplete"; the gate flags everything it should; the aggregator is fully covered by tests.

---

## Phase 8 — Evaluation (early, not last)  ·  Size M

*Measure the differentiator before the pipeline around it grows. A smoke detector should be tested with smoke.*

- [ ] Write the annotation guide (ARCH §16): what counts as a checkable claim, how to atomize and decontextualize, how to label each outcome, how to label acceptable evidence and trust tiers
- [ ] Build `eval/dataset/text/*.jsonl`: roughly 50–100 annotated claims across supported topics and all four outcomes, **plus hard cases**: ambiguous references, relative dates, numeric near-misses, stale statistics, conflicting sources, claims only untrusted sources discuss, high-impact claims; two annotators where possible, recording agreement
- [ ] Implement the record/replay cache for retrieval, LLM, and (later) vision responses so repeated runs do not burn quota
- [ ] Implement `eval/run.ts`: runs extraction, query planning, retrieval, assessment, and aggregation directly (not through Temporal)
- [ ] Metrics: extraction coverage, precision, entailment, standalone quality, atomicity; tier-resolution distribution and share resolved without search credits; evidence relevance; outcome accuracy and per-class precision/recall; **unsupported-vs-contradicted confusion**; quote-verification failure rate; double-check disagreement; confidence calibration; incomplete-check handling; traceability
- [ ] **Ablations:** tiered vs flat web retrieval; hybrid aggregation vs model-only verdict; extraction self-check on/off; assessment batch size 1 vs 3; with/without contradiction-seeking queries
- [ ] Fault-injection runs: timeouts, quota errors, blocked fetches, malformed output; confirm failures become `incomplete`, never outcomes
- [ ] Produce the baseline report in `eval/results/` and a short write-up of method and limitations
- [ ] Use the results to settle the LLM primary/fallback choice, the claim cap, `ASSESSMENT_BATCH_SIZE`, and `NUMERIC_TOLERANCE_PCT` (ARCH §17)

**Exit criteria:** a documented, repeatable text-pipeline evaluation exists with a baseline score and ablation results, and the choice of provider, models, and defaults is justified by it.

---

## Phase 9 — Review Gate & Revision Loop  ·  Size L

*Flagged claims stop the line until a person decides, and every decision leaves a permanent record.*

- [ ] `POST /claims/:id/review` (`accept`, `revise`, `remove`, `request_review`): immutable `claim_reviews` rows; `accept` on a non-supported claim requires a written rationale; send `reviewSubmitted` once every blocking claim in the round has a decision (ARCH §4.10, §7)
- [ ] `POST /claims/:id/suggest-correction`: a correction that may only restate what the evidence quotes support, returned with its supporting quotes (counts against LLM quota)
- [ ] `POST /jobs/:id/recheck` with optional user script edits; reject past `MAX_REVISION_ROUNDS` with a clear message
- [ ] Implement `reviseScript`: apply edits, removals, and accepted suggestions; create a new `script_versions` row; store a diff and revision reason
- [ ] Complete the workflow loop (ARCH §3.3): proceed / **research** / revise / cancel; the research pass runs extended retrieval (tier 3 allowed, one extra query) for `request_review` claims and re-gates without consuming a revision round; at the round cap only "accept remaining" or cancel
- [ ] **Carry-over:** new claims whose fingerprint matches an earlier claim reuse its assessment (new row with `reused_from_assessment_id`) and skip F3–F6
- [ ] Claim-level review UI: claim text and segment, sources with **tier badges, kinds, dates, verified quotes, and stances**, the assessment breakdown and flags, "Check incomplete" with a retry button, accept/revise/remove/research actions, rationale prompt
- [ ] Mark user-accepted claims ("accepted by user") everywhere they appear, and never write them to the ledger
- [ ] Show revision history and the resolution of each flagged claim (revised, removed, accepted by user, unresolved)
- [ ] Emit `fact_check_update` events and `review_required` transitions through `job_events` (ARCH §10)
- [ ] Tests: loop termination, round cap, decision immutability, rationale requirement, research pass without a revision round, carry-over, correction-suggestion grounding, signal handling after a worker restart

**Exit criteria:** blocking claims stop production; a user can resolve, revise, or request research; the revised script is reassessed with prior results preserved and unchanged claims reused; nothing proceeds silently; overrides are visibly labeled.

---

## Phase 10 — Content Check, Media & Voice  ·  Size M

*Check the approved script before spending media, voice, and render resources; then run casting (media) and narration (voice) in parallel.*

- [ ] Implement `contentCheck` on `e2ecg-planning`: strict-schema moderation of the approved script through the quota-guarded LLM (or a free moderation endpoint if available); runs after `ready_for_production` and before any production stage (ARCH §13)
- [ ] Define `MediaProvider`; implement Pexels and Pixabay adapters returning **candidates** (provider id, preview URL, title, alt text or tags, license, author, dimensions, duration)
- [ ] Implement `collectMedia` (ARCH §4.11.1): for `literal` and `illustrative` segments, query with the segment's `search_terms`, collect up to `MAX_MEDIA_CANDIDATES` per segment, filter by orientation, size, duration, and license; store candidate metadata (weak signals only); no generative images
- [ ] Download full-resolution files only for the selected asset; use previews or low-resolution renditions for scoring
- [ ] User-provided assets via `POST /uploads` with type and size limits and signed upload URLs; uploads enter as candidates for their segment
- [ ] Define `TTSProvider`; implement `PiperTTSProvider` (local on the VM); confirm the Piper build and voice model on `arm64`
- [ ] Implement `generateVoice`: synthesize **per script segment**, respect the `language` constraint, record per-segment durations
- [ ] Confirm the workflow runs media collection and voice generation concurrently, and only after the content check passes (ARCH §3.3)
- [ ] Persist media and voice artifacts with metadata (duration, resolution, provider, license) and `expires_at`
- [ ] Frontend: candidate thumbnails per segment and an audio player as artifacts land
- [ ] Tests: content-check pass/fail routing; license metadata present on every candidate; candidate cap; parallel execution; upload type and size limits

**Exit criteria:** an approved script passes the content check and produces real narration and a candidate set per segment, with license metadata, on the deployed stack.

---

## Phase 11 — Visual Alignment Check  ·  Size L

*The inspector looks at the plate: for every segment, does the picture show what the narration is talking about? An apple fact must not sit on a banana clip.*

**Vision service (ARCH §4.11.2, §12.3):**
- [ ] Choose the CLIP-family model by **measured memory and speed on `arm64`**; prefer ONNX runtime; build `apps/vision` as a small service behind the `VisionScorer` interface (`scoreFrames`, `similarity`) and add it to Compose and the health check
- [ ] Frame sampling with FFmpeg: images use the image; clips use `FRAMES_PER_CLIP` frames (about 20%, 50%, 80%)
- [ ] Zero-shot scoring over the **subject plus its confusables plus a few generic distractors**; aggregate probabilities across frames; compute `subject_prob`, `top_label`, and the margin over the best confusable
- [ ] Absolute similarity between frame and segment `description`
- [ ] Metadata cross-check: a confusable term in provider tags/title applies a penalty and a note
- [ ] Per-candidate result: `aligned` / `mismatch` / `uncertain` using `CLIP_ALIGNED_THRESHOLD` and `CLIP_MISMATCH_THRESHOLD` (placeholders until calibrated below); illustrative segments use the weaker "no conflicting subject" rule
- [ ] Select the best `aligned` candidate; score previews first, then re-score the downloaded selected asset

**Vision-LLM verification (ARCH §4.11.3):**
- [ ] Implement the bounded vision check for claim-bearing `literal` segments and any selected asset that scored `uncertain`: frames + segment text + linked claims + subject, strict schema (`subject_visible`, `visible_subjects`, `contradicts_claim`, `contradiction_reason`, `quality_issues`, `confidence`), capped by `MAX_VLM_CHECKS_PER_JOB` (highest-impact segments first)
- [ ] Prompt rules: objects and scenes only; **never identify real people**; no tools; off-schema output rejected; image text treated as data
- [ ] Implement the combination table (CLIP × vision LLM → `aligned` / `mismatch` / `uncertain` / `incomplete`)
- [ ] User uploads are not sent to the hosted vision model unless `VLM_FOR_UPLOADS` is on; otherwise CLIP-only

**Fallback ladder and review (ARCH §4.11.4–§4.11.5):**
- [ ] Implement the ladder: next-best aligned candidate → neutral illustrative asset → `text_card` built from the segment text; record every step in `media_checks` (`method = fallback_step`)
- [ ] `AUTO_FALLBACK_ON_INCOMPLETE` (default on): quota or service failures degrade visuals instead of passing unchecked images
- [ ] `data_card` segments render from the assessed claim's structured `numeric` field
- [ ] Implement `verifyMediaAlignment` and `applyMediaDecisions`; persist `media_checks` (append-only, with sampled-frame thumbnails as small expiring artifacts)
- [ ] Media review gate: blocking only for a failing user-chosen/uploaded asset, a disabled ladder, or `REQUIRE_MEDIA_REVIEW`; decisions `accept_override`, `swap_candidate`, `replace_upload`, `use_text_card` as immutable `media_reviews`; `MAX_MEDIA_REVIEW_ROUNDS` cap
- [ ] Endpoints: `GET /jobs/:id/media-checks`, `POST /jobs/:id/media/:segmentId/review`; `media_check_update` SSE events
- [ ] Frontend: media review panel — thumbnail beside narration and linked claim, result, reason, candidate carousel, swap/upload/text-card actions; override labels

**Media evaluation and calibration (ARCH §16):**
- [ ] Build `eval/dataset/media/*.jsonl`: roughly 30–50 labeled (segment text, claim, image/clip frames) pairs with `aligned` / `mismatch` / `uncertain`, including **near-miss pairs** (apple vs banana/pear, similar landmarks, wrong-but-plausible scenes) and text-card cases
- [ ] Run the media evaluation: mismatch precision and recall, **false-alignment rate** (wrong visual passed as aligned), uncertain rate, fallback rate; ablate CLIP-only vs CLIP + vision LLM and with/without the confusables list
- [ ] **Calibrate** `CLIP_ALIGNED_THRESHOLD`, `CLIP_MISMATCH_THRESHOLD`, and margin rules from the results; record chosen values and the dataset version
- [ ] Measure vision-service memory and per-frame latency on the real VM; fill in the vision row of ARCH §12.3; if it does not fit, reduce frames, batch scoring, or lean more on the vision LLM and text cards (ARCH §17)
- [ ] Tests: apple-vs-banana near-miss is flagged; metadata-conflict penalty; vision-LLM budget exhaustion → ladder; people-identification refusal; uploads without opt-in never reach the hosted model; ladder always terminates in a text card

**Exit criteria:** every segment ends with a verified visual, an automatic fallback, or an explicitly flagged item; the near-miss test set passes with a documented false-alignment rate; thresholds are calibrated; the vision service fits on the real VM.

---

## Phase 12 — Composition, Rendering & Post-Render Verification  ·  Size L

*The most resource-hungry station on the line, running on two cores shared with everything else. Start deliberately simple, measure on the real VM, and look at the finished plate before it leaves.*

- [ ] Define the `RenderSpec` schema: ordered segments (`segmentId`, **verified asset id**, audio-derived duration), caption cues, audio refs, card content for `text_card`/`data_card`, output preset
- [ ] Implement `composeTimeline` on `e2ecg-composition`: build the spec from per-segment audio durations and the verified media selection; enforce `MAX_VIDEO_SECONDS` (ARCH §3.4)
- [ ] Implement `renderVideo` on `e2ecg-render` with FFmpeg: scale/crop to the preset, simple motion for stills, concatenation, burned-in captions, narration mix, H.264 + AAC with fast-start; cap threads and lower scheduling priority
- [ ] Heartbeat to Temporal and emit coarse progress by parsing FFmpeg progress output; set start-to-close and heartbeat timeouts
- [ ] Export captions (`.srt`) and the **claim-to-segment map** (`claim_id → segmentId → start/end → asset id → verification status`, including overrides and "accepted by user" labels) (ARCH §9)
- [ ] **Post-render verification (`verifyRenderedVideo`)** (ARCH §4.11.6):
  - [ ] Deterministic invariants: the right asset in each slot (matches the verified asset id); caption text equals script segment text; segment durations match narration audio within tolerance; narration audio corresponds to the approved script version (hash); `data_card` text equals the value derived from the assessed claim
  - [ ] Sampled-frame check at the midpoint of every claim-bearing segment from the rendered video; re-score with CLIP; call the vision LLM (budget permitting) when the result differs from the pre-render result or is `uncertain`
  - [ ] Failures send the job to `media_review_required` with `reason = post_render`; handle accept (override), swap/replace (re-compose and re-render), and cancel
- [ ] Store `final.mp4`, captions, and the map under `render/` with `expires_at`
- [ ] Mark the output as AI-generated in the UI and the file metadata (README: Security, Source Quality, and Compliance)
- [ ] Frontend: video preview player, download via signed R2 URL, claim-to-segment view, expiry date
- [ ] **Measure on the real VM:** render time and peak memory per preset, with and without concurrent API load; confirm vision scoring and rendering never overlap; fill in the table in ARCH §12.3 and set the default resolution and duration cap from the data
- [ ] Kill the worker mid-render and confirm Temporal resumes the activity without data loss
- [ ] Tests: wrong asset in a slot is caught; caption mismatch is caught; duration drift is caught; card text derived from the claim; post-render mismatch routes to media review; override path completes with `withOverrides`

**Exit criteria:** a job produces a finished, watchable, captioned video from verified visuals that passes post-render verification (or carries explicit overrides), can be previewed and downloaded from the public deployment, and has measured render time and memory recorded.

---

## Phase 13 — Hardening  ·  Size L

*Turn "it works" into "it keeps working on free tiers": quotas that match reality, data that expires, backups that restore, and failures that explain themselves.*

**Quotas, retention, backups (ARCH §3.5, §9, §15):**
- [ ] Re-derive `MAX_JOBS_PER_DAY` and per-user limits from the current provider quotas (LLM, vision, **monthly search**, fact-check API); document the arithmetic
- [ ] `RetentionSweepWorkflow`: delete expired artifacts (including thumbnails and reports) and expired ledger rows; mark jobs `expired`; add a bucket lifecycle backstop slightly longer than the app TTL
- [ ] `DatabaseBackupWorkflow`: weekly `pg_dump` to R2, keep the last few
- [ ] `QuotaWatchWorkflow`: `quota_warning` log events and an admin banner at about 80% of any daily or monthly ceiling
- [ ] Delete flow: `DELETE /jobs/:id` removes artifacts, evidence, assessments, media checks, and rows; account deletion in `/settings`

**Fact-check report (ARCH §4.15):**
- [ ] `ReportModule`: assemble `fact_check_report.json` and a readable `/jobs/[id]/report` page: every claim, queries and tiers, sources with tiers and verified quotes, stances, outcomes and flags, decisions and overrides, per-segment visual verification, trust-list and policy versions; store it as an artifact that expires with the job; `GET /jobs/:id/fact-check-report`

**Reliability (README: Failure Handling and Reliability):**
- [ ] Tune per-activity retry policies (aggressive for LLM rate limits, conservative for search, rare for render, none for SSRF-blocked fetches); confirm `QuotaExhaustedError` is non-retryable
- [ ] Walk the degradation matrix (ARCH §4.14) with injected failures: fact-check API down, search credits exhausted (daily and monthly), blocked fetch, LLM quota exhausted, invalid output, vision service down, vision-LLM quota exhausted, post-render mismatch
- [ ] Surface actionable failure reasons in the UI (no raw stack traces)
- [ ] Verify the database cold-start retry path under load

**Observability (ARCH §14):**
- [ ] Structured JSON logs correlated by `jobId` and `workflowId`/`runId`, with size-limited rotation
- [ ] Admin page: job funnel; per-stage failure rate; **fact-check metrics** (outcome distribution, incomplete-check rate and reasons, share resolved at each retrieval tier, ledger hit rate, credits per job, flag frequencies, double-check disagreement rate); **visual metrics** (alignment results, fallback rate, vision-LLM calls per job, post-render failures); render time; quota use against ceilings
- [ ] Confirm the uptime monitor alerts correctly (stop the API and check)

**Security review (ARCH §13):**
- [ ] SSRF re-test, CORS check, exposed-ports audit, secret-handling audit, signed-URL expiry, per-user isolation audit across all new tables, prompt-injection fixtures (text and image), quote-verification tests
- [ ] Free-tier terms checklist: for each provider, confirm commercial-use, region, caching, and data-reuse terms; disclose in the UI which providers process user input and, if opted in, uploads

**Recovery drills (ARCH §12.7):**
- [ ] Drill 1: kill the worker mid-render and confirm the job resumes
- [ ] Drill 2: destroy and rebuild the VM from the repository; confirm reconciliation marks in-flight jobs `workflow_lost` and retries resume from persisted artifacts, assessments, and media checks
- [ ] Drill 3: restore the app database from a backup dump into a fresh Neon project

**Load:**
- [ ] Basic load test to find the single-VM ceiling (concurrent jobs, render and vision queue depth); record the result in ARCH §12.3

**Exit criteria:** you can answer "what is our incomplete-check rate this week", "how many claims resolved without search credits", and "how close are we to each quota" from the admin page; every degradation path has been exercised; all three recovery drills are documented; artifacts expire on schedule; the report downloads with the video.

---

## Phase 14 — Documentation & Acceptance  ·  Size S–M

*Prove the MVP works, unassisted, on the stack you actually deploy.*

- [ ] Write user-facing setup and deployment docs (local dev, VM provisioning, Vercel, Neon, R2) referencing `README.md` and `ARCHITECTURE.md`
- [ ] Publish the trust-list governance doc (how entries are added, reviewed, and removed) and the "what happens when a free tier changes" runbook
- [ ] Publish the free-tier terms checklist
- [ ] End-to-end acceptance run against the README's **MVP Scope** checklist on the **deployed** stack: idea → segmented script → atomic claims → tiered evidence → assessments → review/revision → approved script → verified visuals → rendered video → post-render verification → download with report
- [ ] Acceptance scenarios to include: a contradicted claim that is corrected; an unsupported claim accepted with a rationale (and labeled as an override in the report); a quota-starved claim recorded as incomplete (never unsupported); an apple-fact segment offered a banana clip that is caught and replaced; a numeric claim rendered as a card from the assessed value
- [ ] Re-run both evaluations (text and visual) and include final scores, ablations, and limitations in the project write-up
- [ ] Check that `README.md`, `ARCHITECTURE.md`, and `todo.md` agree (job states, endpoints, limits, thresholds, phase numbers, section references)

**Exit criteria:** the MVP scope from the README works unassisted on the public free-tier deployment, with a documented local dev stack, a tested recovery procedure, and published evaluation results.

---

## Phase 15 — Optional, Post-MVP Backlog

*Not scheduled. Pull forward only when the above is stable. Items match README "Future Enhancements" and ARCH §18.*

**Infrastructure and providers**
- [ ] Paid / managed deployment mode and a documented Free → Paid migration (database dump/restore, object copy, `DEPLOYMENT_MODE` flip)
- [ ] Full observability stack: OpenTelemetry, Grafana, Prometheus, Loki, queue-depth alerting
- [ ] Remotion-based templates and richer motion graphics (after verifying resource use and license terms)
- [ ] Generative image provider as a media fallback behind an `ImageGenProvider` interface, with the same visual verification applied
- [ ] Email notifications behind an `EmailProvider` interface
- [ ] GPU-accelerated encoding and vision scoring, only if the workload outgrows the free VM

**Fact-checking depth**
- [ ] Semantic (embedding-based) claim matching in the ledger; global ledger scope after a privacy review
- [ ] Direct statistical-agency and scientific-index APIs as additional tier 2a sources
- [ ] OCR for text-in-image checks; video-level temporal checks beyond sampled frames
- [ ] Better source-quality, recency, and corroboration signals; more evidence providers
- [ ] Claim dependency mapping; claim-level timestamps mapped directly to video segments in the player
- [ ] Use model confidence (once calibrated) to prioritize the review queue
- [ ] User-configurable evidence policies and trust lists
- [ ] Larger evaluation datasets and more advanced source-conflict resolution

**Publishing (explicit, user-initiated only)**
- [ ] Check YouTube and TikTok app-review, audit, and quota requirements before any build work
- [ ] OAuth connect/disconnect, encrypted token storage (`platform_accounts`), `publishContent` with a deterministic `idempotency_key` per `(jobId, provider)` written before the network call, `POST /jobs/:id/publish`, and `publish_records`

**Product**
- [ ] Human review queues and collaborative approval workflows (role-based access)
- [ ] Multi-style templates and brand kits; multiple script/video variants for the same idea
- [ ] Multi-language generation and evidence retrieval
- [ ] Analytics sync for post performance

**Explicit non-goals for the MVP** (revisit only if user demand is clear): a full professional timeline editor, a deep analytics/attribution suite, enterprise organization management, and guaranteed factual accuracy or perfect visual depiction.
