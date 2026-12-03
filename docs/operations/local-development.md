# Run OpenRecord locally

Use Node.js 24, pnpm 10.12.1, and PostgreSQL 16. The commands below run from
the repository root. To build the macOS client, also install Rust and the macOS
command line tools. [Desktop guide](desktop.md)

## Start an existing checkout

Follow the checkout's database and startup instructions before starting any
containers. On the OpenRecord development Mac, `scripts/dev-up.sh` uses the
restored database. Set `OPENRECORD_WEB=0` to start the services without the web
client. [Checkout and database notes](../../AGENTS.md)

## Set up a fresh database

Start Docker and check that port 5432 is free. If PostgreSQL already runs on that
port, use a dedicated database on that server or select a different port and
adjust `DATABASE_URL`.

If you need a checkout, clone the repository. Then install the dependencies.

```bash
git clone https://github.com/commonfields/openrecord.git
cd openrecord
pnpm install --frozen-lockfile
```

Start a local PostgreSQL 16 container with a dedicated volume. The database
credentials below are for this local container.

```bash
docker run --detach --name openrecord-local-postgres \
  --publish 127.0.0.1:5432:5432 \
  --mount source=openrecord-local-pg,target=/var/lib/postgresql/data \
  --env POSTGRES_USER=openrecord \
  --env POSTGRES_PASSWORD=openrecord \
  --env POSTGRES_DB=openrecord \
  postgres:16-alpine
docker exec openrecord-local-postgres pg_isready -U openrecord -d openrecord
```

Once PostgreSQL accepts connections, set the environment, migrate the database,
and seed the demo.

```bash
export DATABASE_URL=postgres://openrecord:openrecord@localhost:5432/openrecord
export SESSION_SECRET="$(openssl rand -hex 32)"
pnpm db:migrate
pnpm db:seed:demo
```

In that terminal, start the API on port 3001.

```bash
pnpm --filter @openrecord/api dev
```

To use the web client, run `pnpm --filter @openrecord/web dev` in a separate
terminal. Open [localhost:3000](http://localhost:3000) and use the demo option on
the sign-in page. The seed command prints the local demo sign-in details for
the native client. [Run the macOS app](desktop.md#run-the-app)

The API needs a restart after server code changes. The web dev server reloads
frontend changes. Use the settings in [`.env.example`](../../.env.example) when
configuring additional workers or live providers. Live provider calls can incur
charges and send data to external services.

## Run checks

Run the workspace checks from the repository root.

```bash
pnpm typecheck
pnpm lint
pnpm build
```

With the repository's restored dev container already running, use the test
database helper for the workspace test suite. It creates and drops a disposable
database.

```bash
scripts/test-db.sh pnpm test
```

On a fresh setup, create a separate PostgreSQL 16 test database, run
`pnpm db:migrate` against it, and set both `DATABASE_URL` and `TEST_DATABASE_URL`
to that database before running `pnpm test`.
