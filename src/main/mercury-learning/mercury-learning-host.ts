// The host's memory and skill controls for Mercury profiles, built on first use beside the host's
// profiles. They exist only where Avatar and Bots run on their own Mercury profiles, so a host
// without those advertises nothing and its clients show no memory or skill controls.

import { join } from 'node:path'
import type { MercuryLearningOptIn } from '../../shared/mercury-learning'
import type { MercuryProfileTarget } from '../../shared/mercury-profiles'
import { getMercuryRuntimeManager } from '../mercury/mercury-managed-runtime'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'
import {
  noteMercuryOwnerSpendMode,
  revokeMercuryProfileGrants
} from '../mercury/mercury-session-service'
import { mercurySlotFor } from '../mercury-supervisor/mercury-supervisor-startup'
import { nativeLearningOwners } from './mercury-learning-owners'
import { mercuryLearningSettings } from './mercury-learning-settings'
import { MercuryMemoryService } from './mercury-memory-service'
import { MercurySkillShareJournal } from './mercury-skill-share-journal'
import { MercurySkillService } from './mercury-skill-service'

export type MercuryLearning = {
  memory: MercuryMemoryService
  skills: MercurySkillService
  /** The profile a target names on this host, or null when it doesn't run on Mercury here. */
  ref(target: MercuryProfileTarget): MercuryProfileRef | null
  /** Turning an opt-in off takes the tool from the profile's open chats before this resolves;
   *  turning one on reaches each chat at its next bind. */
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
  const owners = nativeLearningOwners(
    (ref) => getMercuryRuntimeManager(dataDirectory).acquire(ref),
    undefined,
    noteMercuryOwnerSpendMode
  )
  const memory = new MercuryMemoryService({
    owners,
    settings: mercuryLearningSettings(mercuryRoot),
    revokeGrants: revokeMercuryProfileGrants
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
    setOptIn: (ref, optIn, enabled) => memory.setOptIn(ref, optIn, enabled)
  }
  learning = { dataDirectory, built }
  return built
}
