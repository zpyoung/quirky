// How the memory and skill controls say no. Each refusal names something you can act on, and none
// is ever turned into a quieter fallback: an unsupported feature stays unsupported.

import type { MercuryLearningFeature } from '../../shared/mercury-learning'
import { MercuryRpcError, MercuryRpcLostError } from '../mercury/mercury-native-connection'
import { MercuryRuntimeUnavailableError } from '../mercury/mercury-owner-lease'
import { MercuryPayloadError } from './mercury-skill-bundle'
import { MercuryWireError } from './mercury-learning-wire'

export type MercuryLearningRefusalCode =
  | 'unsupported'
  | 'owner_unavailable'
  | 'stale'
  | 'not_found'
  | 'protected'
  | 'busy'
  | 'full'
  | 'refused'
  | 'invalid'

export class MercuryLearningRefusal extends Error {
  constructor(
    readonly code: MercuryLearningRefusalCode,
    message: string
  ) {
    super(message)
  }
}

const FEATURE_NAMES: Record<MercuryLearningFeature, string> = {
  notes: 'memory notes',
  'note-writes': 'notes saved by chats',
  embedding: 'embeddings',
  'background-processing': 'background memory processing',
  'skill-review': 'skill reviews',
  'skill-drafts': 'skills proposed by chats',
  'skill-use': 'approved skills in chats',
  'slash-learn': '/learn and /refine',
  'skill-history': 'skill history and restore',
  'skill-transfer': 'skill sharing and editing'
}

export function unsupported(feature: MercuryLearningFeature): MercuryLearningRefusal {
  return new MercuryLearningRefusal(
    'unsupported',
    `This Mercury version doesn't offer ${FEATURE_NAMES[feature]}. Quirky didn't try another way.`
  )
}

/** The owner's `data.reason` values, each with what it means for you. */
const OWNER_REASONS: Record<string, { code: MercuryLearningRefusalCode; message: string }> = {
  stale_note: {
    code: 'stale',
    message:
      'These notes changed since you opened them. Quirky read them again; check the current ones.'
  },
  stale_skill_revision: {
    code: 'stale',
    message: 'The skill changed since this was proposed. Review the current version.'
  },
  project_not_found: { code: 'not_found', message: 'This profile has no such project.' },
  not_found: { code: 'not_found', message: 'It no longer exists.' },
  notes_full: { code: 'full', message: 'These notes are full. Forget one before adding another.' },
  invalid_note: {
    code: 'refused',
    message: 'Mercury refused that note: it is empty, or looks like an instruction or a secret.'
  },
  protected_skill: {
    code: 'protected',
    message: 'That skill is protected. Unprotect it in Mercury before changing it.'
  },
  admission_conflict: {
    code: 'busy',
    message: 'A different request already used this one’s id. Nothing changed.'
  },
  unsupported_capability: {
    code: 'unsupported',
    message: "Quirky's Mercury build leaves this out. Quirky didn't try another way."
  },
  spend_grant_required: {
    code: 'refused',
    message: 'This would spend money outside a turn you sent, so Mercury refused it.'
  },
  unsupported_skill_format: {
    code: 'refused',
    message: "Mercury didn't accept the skill's format."
  },
  skill_digest_mismatch: {
    code: 'refused',
    message: "The skill's files didn't match their digest, so nothing was staged."
  },
  invalid_skill_path: {
    code: 'refused',
    message: 'The skill holds a file outside its own folders, so nothing was staged.'
  },
  skill_description_mismatch: {
    code: 'refused',
    message: "The skill's description isn't the one SKILL.md declares."
  },
  executable_skill_content: {
    code: 'refused',
    message:
      "The skill holds a file that isn't plain text. Executable content can't move between profiles."
  },
  skill_grant_refused: {
    code: 'refused',
    message: 'SKILL.md asks for tool access, which a shared skill can’t carry.'
  },
  skill_credential_refused: {
    code: 'refused',
    message: 'The skill appears to contain a credential, so nothing was staged.'
  }
}

/** Any failure from an owner call, as a refusal that carries no owner internals. */
export function asLearningRefusal(error: unknown): MercuryLearningRefusal {
  if (error instanceof MercuryLearningRefusal) {
    return error
  }
  if (error instanceof MercuryPayloadError) {
    return new MercuryLearningRefusal('refused', error.message)
  }
  if (error instanceof MercuryWireError) {
    return new MercuryLearningRefusal('unsupported', error.message)
  }
  if (error instanceof MercuryRuntimeUnavailableError) {
    return new MercuryLearningRefusal('owner_unavailable', error.message)
  }
  if (error instanceof MercuryRpcLostError) {
    return new MercuryLearningRefusal(
      'owner_unavailable',
      error.lost === 'unsent'
        ? "Mercury wasn't reachable, so nothing was sent."
        : "Mercury didn't answer. Read the list again to see whether it took effect."
    )
  }
  if (error instanceof MercuryRpcError) {
    const known = error.reason ? OWNER_REASONS[error.reason] : undefined
    return known
      ? new MercuryLearningRefusal(known.code, known.message)
      : new MercuryLearningRefusal('invalid', `Mercury refused ${error.method}.`)
  }
  return new MercuryLearningRefusal(
    'owner_unavailable',
    error instanceof Error ? error.message : String(error)
  )
}
