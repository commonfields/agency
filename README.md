# Agency

Agency is a closed-loop marketing and distribution system for the products you build. It starts from OpenRecord's core: the web app, the agent harness and its tools, campaigns with approval in the Inbox, GitHub and Resend execution, and the Experiment Ledger.

## Repository map

| Path | Contents |
| --- | --- |
| [`apps/web`](apps/web/) | Web client (React, Vite, Tailwind) |
| [`apps/api`](apps/api/) | API server, agent harness and agent tools (Effect) |
| [`apps/worker`](apps/worker/) | Background jobs: setup, checks, execution, site inspection, GA4 sync |
| [`packages`](packages/) | Shared contracts, integrations and database migrations |

## Run locally

Requires Node 24 (`.nvmrc`), pnpm 10.12.1 and PostgreSQL 16.

```bash
pnpm install
DATABASE_URL=postgres://openrecord:openrecord@localhost:5432/openrecord_dev pnpm db:migrate
pnpm --filter @openrecord/api dev      # API on :3001
pnpm --filter @openrecord/web dev      # web on :3000
```

Optional: `pnpm db:seed:demo` adds a demo login and sample companies. Copy `.env.example` to `.env` for model and provider keys.

Checks: `pnpm typecheck`, `pnpm lint`, `pnpm build`, and `scripts/test-db.sh pnpm test`. The test script creates a throwaway database for each run.

## License

Licensed under either of [Apache License, Version 2.0](LICENSE-APACHE) or [MIT License](LICENSE-MIT), at your option.
