import { join } from 'node:path'
import { runProcess } from '@quirky/process-host'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import type { PendingLoopDecision } from '../../../src/shared/fork-loops/loop-owner-decision'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'

/** Leaves a proposal in a stopped host's profile, because no request can create one. */
export async function writePendingLoopDecision(
  userDataDir: string,
  loopId: string,
  decision: PendingLoopDecision
): Promise<void> {
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, userDataDir)
  const written = await runProcess({
    program: process.execPath,
    env: process.env,
    timeoutMs: 30_000,
    args: [
      '--input-type=module',
      '-e',
      `
        import {DatabaseSync} from 'node:sqlite'
        const [file,loopId,id,request,at]=process.argv.slice(1)
        const db=new DatabaseSync(file)
        db.prepare("INSERT INTO loop_owner_decisions(loop_id,id,state,request_json,created_at) VALUES(?,?,'pending',?,?)").run(loopId,id,request,Number(at))
        db.close()
      `,
      join(profile, 'fork-loops', 'loops.db'),
      loopId,
      decision.id,
      JSON.stringify(decision),
      String(decision.proposedAt)
    ]
  })
  if (written.code !== 0) {
    throw new Error(written.stderr)
  }
}
