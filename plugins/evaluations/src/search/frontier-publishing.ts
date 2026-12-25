import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import type { EvaluationRecords } from '../records/evaluation-records'
import { frontierEntriesFrom, type FrontierRules } from './frontier-records'
import { publishFrontier } from './frontier-store'

/** Call it in the transaction that saves the verdict. A repeat changes nothing. */
export function publishSettled(
  records: EvaluationRecords,
  projectKey: string,
  verdict: EvaluationVerdict,
  rules: FrontierRules,
  now: number
): ReturnType<typeof publishFrontier> {
  return publishFrontier(
    records,
    projectKey,
    {
      rules,
      entries: frontierEntriesFrom(verdict, null),
      baselineDigest: verdict.baseline.configurationDigest
    },
    now
  )
}
