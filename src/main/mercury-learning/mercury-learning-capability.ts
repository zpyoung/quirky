import { MERCURY_LEARNING_CAPABILITY } from '../../shared/mercury-learning'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'

/** `mercury-learning.v1` wherever the host runs Avatar and Bots on their own Mercury profiles. */
export function mercuryLearningCapabilities(): (typeof MERCURY_LEARNING_CAPABILITY)[] {
  return getMercuryProfiles() ? [MERCURY_LEARNING_CAPABILITY] : []
}
