// A vendor CLI receives a fresh private home, never the server operator's
// configuration. The home is removed on completion, cancellation or failure.
import { constants } from "node:fs"
import { access, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const githubCliAvailable = () => access("/usr/local/bin/gh", constants.X_OK)

export const withIsolatedCliHome = async <A>(run: (home: string) => Promise<A>): Promise<A> => {
  const home = await mkdtemp(join(tmpdir(), "openrecord-cli-"))
  try { return await run(home) }
  finally { await rm(home, { recursive: true, force: true }) }
}
