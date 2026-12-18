# BTHK quarterly publication monitor

The checked-in archive covers 2023 Q1 through 2026 Q3. The server reads this baseline from `src/bthk-archive.json`. New observations belong to the separate PostgreSQL table `bthk_reports`. Existing tariff, advertising and subscriber data are untouched.

## Operation

- The monitor is off by default. An administrator can run one check via `POST /api/bthk/check`. Setting `BTHK_DAILY_ENABLED=true` schedules a daily index check at 09:15 Asia/Famagusta. Repeated check claims are held for ten minutes across server replicas.
- The [official BTHK index](https://www.bthk.org/pazar-verileri-sektorel-raporlar/) must contain the last published period. The monitor checks the most recent database publication for corrections and the earliest later period for review. It does not retrieve the bundled historical PDFs. Backlogs advance in quarter order after each approval.
- Source requests stay on the official HTTPS host. Redirects are limited to two hops. The index is bounded at 2 MiB and 12 seconds, each PDF at 32 MiB and 30 seconds. Conditional reads use the original URL's ETag or last modification date. A changed PDF receives a new SHA-256 digest.
- A separate worker extracts embedded PDF text with PDF.js. No OCR, external fonts or JavaScript evaluation are needed. The worker limits input to 100 pages and 30,000 characters per page, with a 30-second execution deadline. An unreadable layout goes to review without updating published data.

## Validation and release

- The booklet cover, reporting period, operator order, registered and active totals, monthly revenue per user, subscriber losses, successful porting, mobile and internet revenue and the two ISP rankings must agree with the supported layout. Each ranking includes ten providers plus the residual category. Rounding permits at most 0.55 percentage points of total deviation. A missing provider stays absent.
- The preceding quarter must be approved. Its mobile net sales must match the comparison column. A fall below half or a rise above twice the prior value in mobile line counts, monthly revenue per user or aggregate sales requires investigation. A parser change or official correction can resolve an invalid row. Optional postpaid mix and net porting are withheld when their narrative is absent or ambiguous.
- Administrators see the latest candidate through `GET /api/bthk/reports`. Compare it with the linked booklet and its referenced pages. `POST /api/bthk/:key/approve` requires the reviewed `hash` and matching `ai` and `notify` flags in the request body and an authenticated administrator. The server rechecks the publication and predecessor in one transaction. Invalid, stale and duplicate approvals fail with HTTP 409. Each approval records its actor and time.
- The standard view keeps the last approved edition of each period. A revised edition cannot replace it without another explicit approval. The database retains earlier observations, hashes, parsed reports, validation results and decisions. It does not retain original PDF bytes.
- AI summaries and email are separately opt-in. The former needs `BTHK_AI_ENABLED=true` and an OpenAI API key. The latter needs `BTHK_NOTIFY_ENABLED=true`, the comma-separated `BTHK_NOTIFY_TO` list and configured mail delivery. A delivery of unknown status must be reconciled manually to avoid duplicate sends.

## Offline verification

Run `node --test test/bthk-monitor.test.js test/bthk-routes.test.js`. Fixtures exercise local PostgreSQL-compatible storage, malformed and corrected documents, cross-quarter validation, conditional requests, approval conflicts and route permissions. They use synthetic data without production credentials, external HTTP calls or real email delivery.
