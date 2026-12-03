# Website Factory

Private full-stack operations dashboard for creating, validating, monitoring, and publishing US Loans Education & Referral websites through a server-side **LocalSites.pro MCP** adapter.

## Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4 (Light & Dark themes)
- **Backend:** Node.js (v22+), Express, `@modelcontextprotocol/sdk` (HTTP/SSE & Stdio transports)
- **Database:** PostgreSQL (`pg`) — compatible with Neon, Supabase, RDS, or self-hosted Postgres

## Local Development

1. Copy `.env.example` to `.env` and fill in your PostgreSQL connection string:
   ```bash
   cp .env.example .env
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Start the unified dev server on port `3000`:
   ```bash
   npm run dev
   ```
4. Open `http://localhost:3000`. If `OWNER_PASSCODE` is not set in `.env`, the first-launch screen will prompt you to create your master passcode (stored as a salted `scrypt` hash in PostgreSQL).

## Production & Independent Deployment

1. Build the frontend bundle:
   ```bash
   npm run build
   ```
2. Start the production server:
   ```bash
   NODE_ENV=production npm start
   ```

### Required Environment Variables

- `DATABASE_URL` (or `DATABASE_URL_POOLED`): PostgreSQL connection string
- `OWNER_PASSCODE` *(optional)*: Master passcode override; if omitted, managed in PostgreSQL via UI setup/settings
- `SESSION_SECRET` *(optional)*: HMAC signing key for HTTP-only session cookies
- `LOCALSITES_MCP_TRANSPORT`: `demo` (default), `http_sse`, or `stdio`
- `LOCALSITES_MCP_URL` / `LOCALSITES_MCP_API_KEY`: Used when transport is `http_sse`
- `LOCALSITES_MCP_STDIO_COMMAND` / `LOCALSITES_MCP_STDIO_ARGS`: Used when transport is `stdio`
- `PORT`: Defaults to `3000`

## Batch Campaign Studio

1. Choose a content blueprint, worker count and estimated spending cap.
2. Upload or paste a CSV with `brand_name,domain,city,state` and 1–100 websites. Hybrid mode copies the site configuration when a row includes a `source_domain`. Choose manual template assignment to supply a `preset` ID per row.
3. Run the campaign dry-run. Review the per-site briefs, template mix and total estimate. Approve the plan to enqueue it.
4. Reopen the campaign under Recent campaigns to monitor progress, pause new starts, resume, retry failed sites within the remaining cap, stop queued and running sites, or download a JSON report.

Demo Mode simulates briefs, builds, and QA. The budget cap governs simulated reservations, including retry attempts. The batch worker starts with the application and resumes work from PostgreSQL after a restart. Active work is limited to the selected campaign concurrency and five simultaneous sites per database.

### Provider drafts and separate publication

- Leave `LOCALSITES_BATCH_MODE` unset to expose Demo Mode only. Testing uses `LOCALSITES_BATCH_MODE=mock` and a writable `LOCALSITES_BATCH_MOCK_STATE` directory. The mock uses the bundled stdio test fixture in `tests/fixtures/batchLocalSitesMock.mjs` and ignores the configured live MCP transport.
- For a separately authorized production rollout, set `LOCALSITES_BATCH_MODE=live` and configure LocalSites.pro MCP in Settings. The provider must expose draft-only creation, draft status and staged pages, and separate publish tools. Production provider behavior requires verification before enabling use.
- Run the provider dry-run and approve draft creation. This requests a noindex draft with generation disabled and no custom-domain binding. Clone and hybrid copy local configuration into a new draft. Review each draft’s content with the provider. A new draft may require content to be added or staged there before it can be published.
- Select the drafts to publish, review their target domains, and confirm publication. Only the selected drafts enter the release queue. It checks draft protection and staged homepage content, applies the approved custom domain, and polls for confirmed publication. A lost or ambiguous dispatch response is held for review or reconciled by status polling. The worker never repeats uncertain remote mutations automatically.
