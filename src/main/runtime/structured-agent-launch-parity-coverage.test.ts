// A newly registered agent must get launch parity snapshots: the oracle lists its agents by hand.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { STRUCTURED_AGENT_RUNTIME_REGISTRATIONS } from './structured-agent-runtime-registrations'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'

const SNAPSHOT = new URL(
  './__snapshots__/structured-agent-launch-parity.test.ts.snap',
  import.meta.url
)

it('snapshots the launch of every registered native-chat agent, and of no other', () => {
  const snapshots = readFileSync(fileURLToPath(SNAPSHOT), 'utf8')
  const snapshotted = new Set(
    [...snapshots.matchAll(/^exports\[`native-chat launch parity > (\S+) /gm)].map(
      ([, agent]) => agent
    )
  )
  // the Mercury supervisor launches no CLI; its owner is the runtime manager's, tested on the gateway
  const registered = STRUCTURED_AGENT_RUNTIME_REGISTRATIONS.map(
    ({ definition }) => definition.agent
  ).filter((agent) => agent !== MERCURY_SUPERVISOR_AGENT)
  expect([...snapshotted].sort()).toEqual([...registered].sort())
})
