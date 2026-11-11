# Free-tier limits and terms

This is the Phase 1 baseline. Values marked **provisional** are copied from the
project specification and must be checked against the provider's current
dashboard and terms before public deployment. No provider credentials are
stored in this repository.

| Provider | Purpose | Allowance or limit | Status | Checked on |
|---|---|---|---|---|
| Vercel Hobby | Next.js UI | About 100 GB transfer, 1M edge requests, 1M function invocations, and about 4 active CPU hours/month | Provisional; personal/non-commercial terms apply | 2026-11-11 |
| Oracle Always Free Arm | API, workers, Temporal, vision, rendering | 1,500 OCPU-hours and 9,000 GB-hours/month, roughly 2 OCPU/12 GB | Provisional; Arm capacity and home region must be confirmed | 2026-11-11 |
| Neon free | App database | Roughly 0.5 GB, scale-to-zero after about 5 minutes, monthly compute allowance | Provisional; confirm current allowance | 2026-11-11 |
| Cloudflare R2 | Artifacts | 10 GB, 1M Class A, 10M Class B operations/month, free egress | Provisional; confirm current allowance and retention terms | 2026-11-11 |
| GitHub Container Registry | Container images | Account/repository allowance and visibility terms require owner verification | Pending account setup | 2026-11-11 |
| Free-tier LLM provider | Planning, fact-checking, vision | Provider/model-specific request and token limits | Pending provider selection and key validation | 2026-11-11 |
| Search provider | Tier 2b/3 retrieval | About 1,000 monthly credits on the candidate plan; basic search about 1 credit | Provisional; hard domain restriction and credit cost require verification | 2026-11-11 |
| Fact Check Tools API | Existing fact-check retrieval | Standard free quota | Pending key validation; confirm quota | 2026-11-11 |
| Wikipedia/Wikidata | Structured knowledge | Free, polite-use rate limits | Provisional; confirm API guidance before deployment | 2026-11-11 |
| Pexels/Pixabay | Stock media | Provider-specific free API request limits and license terms | Pending provider/key selection | 2026-11-11 |
| External uptime monitor | Health monitoring | Free-plan check frequency and monitor count are provider-specific | Pending account setup | 2026-11-11 |

## Account and VM actions

The Oracle VM and external accounts cannot be created unattended from this
repository because they require the owner's cloud credentials, home-region
choice, terms acceptance, and sometimes capacity retries. Before Phase 1 is
closed, record the VM request date, availability domain attempts, outcome, and
the decision date for the local-worker fallback here.
