// The host's memory and skill controls for Mercury profiles, built on first use beside the host's
// profiles. They exist only where Avatar and Bots run on their own Mercury profiles, so a host
// without those advertises nothing and its clients show no memory or skill controls.

import { join } from 'node:path'
import type { MercuryLearningOptIn } from '../../shared/mercury-learning'
import type { MercuryProfileTarget } from '../../shared/mercury-profiles'
import type { MercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import { getMercuryRuntimeManager } from '../mercury/mercury-managed-runtime'
import { mercuryProfileKey, type MercuryProfileRef } from '../mercury/mercury-profile-store'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'
import { getMercurySessionService } from '../mercury/mercury-session-service'
import { mercurySlotFor } from '../mercury-supervisor/mercury-supervisor-startup'
import { withLearningGrants } from './mercury-learning-grant'
import { nativeLearningOwners } from './mercury-learning-owners'
import { MercuryLearningRefusal } from './mercury-learning-refusal'
import { MercuryLearningSettings } from './mercury-learning-settings'
import { MercuryMemoryService } from './mercury-memory-service'
import { MercurySkillShareJournal } from './mercury-skill-share-journal'
import { MercurySkillService } from './mercury-skill-service'

export type MercuryLearning = {
  memory: MercuryMemoryService
  skills: MercurySkillService
  /** The profile a target names on this host, or null when it doesn't run on Mercury here. */
  ref(target: MercuryProfileTarget): MercuryProfileRef | null
  /** A changed opt-in rebinds the profile's chats under the new grant, so it waits until none
   *  of them has work in flight. */
  setOptIn(ref: MercuryProfileRef, optIn: MercuryLearningOptIn, enabled: boolean): Promise<void>
}

let learning: { dataDirectory: string; built: MercuryLearning } | null = null

export function getMercuryLearning(dataDirectory: string): MercuryLearning | null {
  const profiles = getMercuryProfiles()
  if (!profiles) {
    return null
  }
  if (learning?.dataDirectory === dataDirectory) {
    return learning.built
  }
  const mercuryRoot = join(dataDirectory, 'mercury')
  const owners = nativeLearningOwners((ref) => getMercuryRuntimeManager(dataDirectory).acquire(ref))
  const memory = new MercuryMemoryService({
    owners,
    settings: new MercuryLearningSettings(mercuryRoot)
  })
  const skills = new MercurySkillService({
    owners,
    journal: new MercurySkillShareJournal(mercuryRoot)
  })
  const built: MercuryLearning = {
    memory,
    skills,
    ref: (target) => {
      const slot = mercurySlotFor(target)
      return slot && profiles.service.engine(slot) === 'mercury' ? profiles.service.ref(slot) : null
    },
    setOptIn: async (ref, optIn, enabled) => {
      const sessions = getMercurySessionService(dataDirectory)
      if (sessions.busyChats(mercuryProfileKey(ref)).length > 0) {
        throw new MercuryLearningRefusal(
          'busy',
          'A chat on this profile is still working. Change this once it finishes.'
        )
      }
      await memory.setOptIn(ref, optIn, enabled)
      // the next chat binds again, under the grant that matches your choice
      await sessions.close(ref, 'learning_policy_changed')
    }
  }
  learning = { dataDirectory, built }
  return built
}

/** The grant a profile's chats bind with: the bridge's, plus only the tools you opted it into. */
export async function mercuryLearningGrantFor(
  dataDirectory: string,
  ref: MercuryProfileRef,
  grant: MercuryPolicyGrant | undefined
): Promise<MercuryPolicyGrant | undefined> {
  const settings = new MercuryLearningSettings(join(dataDirectory, 'mercury'))
  return withLearningGrants(ref, grant, await settings.optIns(mercuryProfileKey(ref)))
}
