// The M01 scale baseline a real owner's startup and idle use is held to: lazy per-profile owners
// for an Avatar and five active Bots, with twenty dormant profiles beside them.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

export const BASELINE = z
  .object({
    modes: z.object({
      lazy_per_profile_owners: z.object({
        processes_running: z.number().int(),
        dormant_profiles_running: z.number().int(),
        cold_start_ms_median: z.number(),
        rss_mib_per_process: z.array(z.number()).min(1),
        idle: z.object({ cpu_percent_of_one_core: z.number(), process_count_max: z.number() })
      })
    })
  })
  .parse(
    JSON.parse(
      readFileSync(
        join(REPO, 'tests/tools/mercury-qualification/evidence/scale/results.json'),
        'utf8'
      )
    )
  ).modes.lazy_per_profile_owners
