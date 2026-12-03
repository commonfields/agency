# OpenRecord

[![CI](https://github.com/commonfields/openrecord/actions/workflows/ci.yml/badge.svg)](https://github.com/commonfields/openrecord/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/commonfields/openrecord)](LICENSE)

OpenRecord is a marketing workspace for businesses and agencies. Its agent
researches how a business appears in search and AI answers, helps plan campaigns,
and prepares work for review. Each business has its own evidence, connections,
and activity.

## What you can do

1. Add a business website and set a goal, such as increasing trial sign-ups.
2. Connect the accounts you want the agent to use in **Channels**. Available
   integrations depend on your installation.
3. Ask the agent to investigate a question or prepare work. Use **Home**, **Reach**,
   and **Report** to see the results and their sources.
4. Review actions that need a decision in **Inbox**. Supported changes such as
   publishing to WordPress require approval before execution.
5. Track campaign work and review later results. Records distinguish what was
   observed, what was approved, and what was completed.

## Run OpenRecord locally

The native macOS app is the primary client. It is built in Rust with Rune and
uses the same API as the web app. Local development uses Node.js 24,
pnpm 10.12.1, and PostgreSQL 16. Building the desktop app also requires Rust
and the macOS command line tools.

- Set up a fresh database or start the services for an existing checkout.
  [Local development guide](docs/operations/local-development.md)
- Build, install, or test the macOS app.
  [Desktop guide](docs/operations/desktop.md)
- Configure a hosted pilot.
  [Hosted setup guide](docs/operations/hosted-pilot-v1.md)

## Repository map

| Path | Contents |
| --- | --- |
| [`apps/desktop`](apps/desktop/) | Native macOS client |
| [`apps/web`](apps/web/) | Web client |
| [`apps/api`](apps/api/) and [`apps/worker`](apps/worker/) | API, agent runtime, and background jobs |
| [`packages`](packages/) | Shared contracts, integrations, and database code |
| [`website`](website/) | Public marketing site |
| [`src`](src/) | Separate legacy Rust CLI with its own workflows and data |

For more guides and reference material, open the [documentation index](docs/README.md).
For development and test requirements, see [Contributing](CONTRIBUTING.md).
For the CLI release scripts and examples, see the [legacy CLI documentation](docs/legacy-cli/README.md).

OpenRecord is available under the [MIT License](LICENSE).
