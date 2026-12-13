import { z } from 'zod'

const Id = z.string().trim().min(1).max(256)

/** A worker by the exact identity its launch returned; see `bot-worker-control.ts`. */
export const AgentWorkerIdentityParams = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('structured'), sessionId: Id }).strict(),
  z
    .object({
      kind: z.literal('terminal'),
      paneKey: Id,
      worktreeId: Id,
      launchHandle: Id.nullable(),
      ptyId: Id.nullable()
    })
    .strict()
])
