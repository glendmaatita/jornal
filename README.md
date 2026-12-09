# Jornal

A calm, local-first journal built with Bun, React, TanStack Router and Query, shadcn/ui conventions, Tailwind CSS, and Vite PWA.

Company team invitations are implemented from
[TEAM_INVITATION_PLAN.md](TEAM_INVITATION_PLAN.md): Google-bound acceptance,
shared company access, queued SMTP delivery, revocation, and protocol-3 cache
isolation. Deployment and rollback steps are in
[TEAM_INVITATION_RUNBOOK.md](TEAM_INVITATION_RUNBOOK.md).

## Local development

```bash
bun install
bun run dev
```

Useful checks:

```bash
bun run lint
bun run test
bun run typecheck
bun run build
bun run test:team:integration # requires POCKETBASE_BIN=.../pocketbase 0.40.2
bun run test:team:email       # SMTP capture + retry/permanent failure assertions
bun run test:team:e2e         # requires POCKETBASE_BIN and Playwright Chromium
bun run test:tax:integration # requires POCKETBASE_BIN=.../pocketbase 0.40.2
bun run test:tax:e2e         # also requires Playwright Chromium
```

The tax compliance module supports tenant-owned tax subjects spanning one or
more companies, monthly/annual/document-driven obligations, confirmed amounts,
payment and filing history, protected evidence, in-app/email reminders, CSV,
and checksum-protected backup/restore. Operational setup and limitations are
documented in `TAX_REMINDERS_RUNBOOK.md`; legal-source provenance is in
`docs/tax/rules.md`.

The production server uses Bun and serves the SPA with cache headers and a health endpoint at `/healthz`:

```bash
bun run build
bun run preview
```

## Workspace UX

The shared book selector remains visible while scrolling. Mobile navigation
contains Beranda, Transaksi, Invoice and Laporan; desktop has a sidebar and wider
report tables. Laporan links to Insights, Jurnal Umum, Safe To Spend and forecasts.

Transaction forms prioritize amount, description and date. Less frequent types
are under Lainnya, invoice linking is optional, and a separate Batal/Simpan action
bar replaces the main navigation during entry. Settings is grouped into Profil,
Keuangan, Otomatisasi and Data; its save action appears when there are changes.

List/report filters are stored in the URL and per-company/per-book session state.
Returning from details restores filters and scroll position. Unknown tax estimates
are labeled as unavailable rather than zero. Audit projections exclude actual
opening balances, reserves, obligation totals and persisted actual history.

## General journal

Open **Menu → Jurnal Umum** (`/journal`) for a chronological debit/credit report
derived from existing cash transactions. Choose this week, this month, or an
inclusive custom date range; presets run through today. The report and native
`.xlsx` export follow the active actual/audit book, including archived viewing
overrides. Excel contains numeric amounts, transaction references and total
formulas. Exports always include the complete filtered report, including entries
beyond the page's visible batch.

Accounts are inferred from transaction classifications and categories, with
separate invoice revenue, tax and overpayment lines when those allocations are
available. This report does not create adjustment entries or repost stored
opening balances. Unclassified entries are marked for review.

## Audit book

**Buku: Aktual / Audit** in the workspace header switches the active company
between books. Settings → **Keuangan → Pembukuan audit** controls the same
preference, which defaults to off. Financial pages keep the same layout in both
books; audit views are read-only. Select transactions with **Kelola
tanda audit** in the transaction list, or the audit checkbox in the transaction
form/detail. The actual book always retains every transaction.

Audit balances start at zero. Account balances, cash flow, revenue, expenses,
receivables, tax projections, Safe To Spend, forecasts and trends use only
transactions whose `auditIncluded` flag is explicitly `true`. Actual opening
balances, reserves, unpaid invoice balances, tax obligations and historical
snapshots are excluded. Invoice/customer report views show selected ledger
payments; operational editing is available after switching to the actual book.
CSV exports contain only selected audit transactions in the current filtered view.
Archived companies can switch between actual and audit reports using a
company-scoped session preference. This does not write company settings or
enqueue synchronization, and survives navigation and reloads in the same tab.

The setting and markers use existing company-scoped JSON records, sync and
backup formats; no database migration is needed. Deploy the updated PocketBase
hooks together with the frontend so audit markers can also be synced on locked
invoice/document transactions. This exception permits only the membership flag
and timestamp to change; financial fields and operational links stay locked.

Browser verification: `POCKETBASE_BIN=/path/to/pocketbase bunx playwright test e2e/audit-book.e2e.ts`.

## Docker

```bash
docker build -t jornal .
docker run --rm -p 3000:3000 jornal
```

Open `http://localhost:3000`.

## Publishing

Pushes to `develop` run linting, tests, and a production build before publishing multi-architecture images to GitHub Container Registry:

- `ghcr.io/<owner>/<repository>:latest`
- `ghcr.io/<owner>/<repository>:develop-<sha>`

The workflow requires GitHub Actions to have read/write package permissions. For a public repository, the package can be made public from its GHCR package settings after the first publish.

## PWA behavior

The production build includes an installable web manifest, platform icons, offline precaching, SPA navigation fallback, update prompts, and iOS standalone metadata. In development, service workers are enabled so the install and offline flows can be exercised locally.

## Brand assets

The Jornal mark combines a white **J** with sky blue ledger strokes on navy, using the app's existing palette. The shared `BrandMark` component uses `src/assets/jornal-logo.svg` in the app header and sign-in screen.

After editing that SVG, run `bun run icons` to regenerate the favicon, PNG fallback, Apple touch icon, and PWA icons in `public/`. Commit those generated assets with the source. Apple and maskable icons use an opaque square background so the device can apply its own shape.
