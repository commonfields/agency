# Contributing to OpenRecord

Open a pull request that explains the change and the checks you ran. Start with
the [local development guide](docs/operations/local-development.md) and the
[checkout instructions](AGENTS.md).

| Change | Where to work |
| --- | --- |
| Product interface | [Native macOS client](apps/desktop/) |
| API and background jobs | [API](apps/api/) and [worker](apps/worker/) |
| Shared integrations and evidence rules | [Packages](packages/) |
| Database schema | [Migrations](packages/db/migrations/) |
| Documentation | [Documentation index](docs/README.md) and [repository README](README.md) |

## Run the relevant checks

Use `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` for the hosted
workspace. Run integration tests against a disposable database. For macOS
changes, use the standalone Cargo package and verify the feature in the
desktop app. [Local checks](docs/operations/local-development.md#run-checks) ·
[Desktop checks](docs/operations/desktop.md#tests)

## Add database migrations

The [migration runner](packages/db/src/migrate.ts) applies every SQL file under
an advisory lock on each run. Use a new numbered, idempotent migration for schema
behavior changes. Keep the behavior of existing migrations stable.

## Maintain the legacy CLI

The Rust CLI at the repository root is maintained for security and correctness.
[Legacy CLI maintenance guide](docs/legacy-cli/maintenance.md)

Contributions are available under the [MIT License](LICENSE).
