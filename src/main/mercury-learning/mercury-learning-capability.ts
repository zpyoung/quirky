import {
  MERCURY_LEARNING_CAPABILITY,
  MERCURY_LEARNING_PHONE_CAPABILITY
} from '../../shared/mercury-learning'
import { getMercuryProfiles } from '../mercury/mercury-profiles-host'

/** `mercury-learning.v1` and its phone controls wherever the host runs Avatar and Bots on their
 *  own Mercury profiles. */
export function mercuryLearningCapabilities(): (
  | typeof MERCURY_LEARNING_CAPABILITY
  | typeof MERCURY_LEARNING_PHONE_CAPABILITY
)[] {
  return getMercuryProfiles()
    ? [MERCURY_LEARNING_CAPABILITY, MERCURY_LEARNING_PHONE_CAPABILITY]
    : []
}
