# Run the marketing website

The public landing page in `website/` introduces the shareable client record
and the agency pilot. It builds as a static Next.js site.

## Start the development server

Run these commands from the repository root.

```bash
cd website
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). If the OpenRecord web client
already uses that port, pass a different port with
`npm run dev -- --port 3002`.

## Build and configure the site

Run `npm run build` from `website/` to write the static site to `website/dist/`.
For a Vercel project, set the root directory to `website`.

Set `NEXT_PUBLIC_CONTACT_EMAIL` at build time to show the pilot contact button.
For a fork, update `GITHUB_REPO` in the [landing page source](../../website/app/page.tsx).
