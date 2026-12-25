import { scopeStartWorkerParams } from '../contracts/workstreams-scope-v1'

// the host refuses request input over 65,536 bytes of JSON; the other start fields need the rest.
const MAX_STAGE_BRIEF_BYTES = 60_000
export const stageBriefSchema = scopeStartWorkerParams.shape.prompt.refine(
  (brief) => Buffer.byteLength(JSON.stringify(brief)) <= MAX_STAGE_BRIEF_BYTES,
  `Too big: expected at most ${MAX_STAGE_BRIEF_BYTES} bytes of JSON`
)
