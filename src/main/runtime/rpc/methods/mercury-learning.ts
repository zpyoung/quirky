// A Mercury profile's native memory and reviewed skills on the host that runs it, negotiated by
// `mercury-learning.v1`. Memory is private, so even reading it is yours alone, never a script's;
// exporting it happens only on the computer. Nothing here grants a tool or trusts a file.

import type { ZodType } from 'zod'
import type { StableErrorCode } from '../../../../shared/public-rpc/error-contract'
import {
  MercuryLearningSetOptInParams,
  MercuryLearningSetRecallParams,
  MercuryLearningTargetParams,
  MercuryNoteAddParams,
  MercuryNoteCorrectParams,
  MercuryNoteForgetParams,
  MercuryNotesListParams,
  MercurySkillDecideParams,
  MercurySkillEditParams,
  MercurySkillHistoryParams,
  MercurySkillRestoreParams,
  MercurySkillReviewParams,
  MercurySkillShareParams,
  type MercuryLearningStatus
} from '../../../../shared/mercury-learning'
import type { MercuryProfileTarget } from '../../../../shared/mercury-profiles'
import type { MercuryProfileRef } from '../../../mercury/mercury-profile-store'
import {
  getMercuryLearning,
  type MercuryLearning
} from '../../../mercury-learning/mercury-learning-host'
import {
  MercuryLearningRefusal,
  type MercuryLearningRefusalCode
} from '../../../mercury-learning/mercury-learning-refusal'
import { getProfileUserDataPath } from '../../../quirky-profiles/profile-storage-paths'
import { defineMethod, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { assertBotOwner, requireBot, requireBots } from './bot-rpc-access'

const REFUSAL_CODES: Record<MercuryLearningRefusalCode, StableErrorCode> = {
  unsupported: 'unavailable',
  owner_unavailable: 'unavailable',
  stale: 'conflict',
  busy: 'conflict',
  protected: 'conflict',
  full: 'conflict',
  not_found: 'not_found',
  refused: 'invalid_argument',
  invalid: 'invalid_argument'
}

function learning(): MercuryLearning {
  const built = getMercuryLearning(getProfileUserDataPath())
  if (!built) {
    throw new PublicRpcError(
      'unavailable',
      'mercury_learning_unavailable',
      [],
      undefined,
      'Mercury memory and skills run only on the host that runs Avatar and Bots.'
    )
  }
  return built
}

/** The Mercury profile a target names; it must exist here and run on Mercury. */
function requireRef(context: RpcContext, target: MercuryProfileTarget): MercuryProfileRef {
  if (target.role === 'bot') {
    requireBot(requireBots(context), target.botId)
  }
  const ref = learning().ref(target)
  if (!ref) {
    throw new PublicRpcError(
      'unavailable',
      'mercury_profile_not_mercury',
      [],
      undefined,
      'Memory and skills here belong to Mercury. Switch this engine to Mercury to use them.'
    )
  }
  return ref
}

async function refusedAs<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof MercuryLearningRefusal) {
      throw new PublicRpcError(
        REFUSAL_CODES[error.code],
        `mercury_learning_${error.code}`,
        [],
        undefined,
        error.message
      )
    }
    throw error
  }
}

/** A method on one profile: yours alone, refused from the phone when `desktopOnly` says why. */
function owned<
  TName extends string,
  TSchema extends ZodType<{ target: MercuryProfileTarget }>,
  TResult
>(
  name: TName,
  params: TSchema,
  run: (ref: MercuryProfileRef, input: TSchema['_output']) => Promise<TResult>,
  desktopOnly?: string
) {
  return defineMethod({
    name,
    permission: 'workspace',
    params,
    handler: (input: TSchema['_output'], context: RpcContext): Promise<TResult> => {
      assertBotOwner(context)
      if (desktopOnly && context.clientKind === 'mobile') {
        throw new PublicRpcError('unauthorized', 'caller_not_allowed', [], undefined, desktopOnly)
      }
      const ref = requireRef(context, input.target)
      return refusedAs(() => run(ref, input))
    }
  })
}

export const MERCURY_LEARNING_METHODS = [
  owned(
    'mercuryLearning.status',
    MercuryLearningTargetParams,
    (ref): Promise<MercuryLearningStatus> => learning().memory.status(ref)
  ),
  owned('mercuryLearning.setOptIn', MercuryLearningSetOptInParams, async (ref, input) => {
    await learning().setOptIn(ref, input.optIn, input.enabled)
    return learning().memory.status(ref)
  }),
  owned('mercuryLearning.setRecall', MercuryLearningSetRecallParams, async (ref, input) => {
    await learning().memory.setRecall(ref, input.enabled)
    return learning().memory.status(ref)
  }),
  owned('mercuryLearning.notesList', MercuryNotesListParams, (ref, input) =>
    learning().memory.list(ref, input.scope)
  ),
  owned('mercuryLearning.noteAdd', MercuryNoteAddParams, (ref, input) =>
    learning().memory.add(ref, input.scope, input.text)
  ),
  owned('mercuryLearning.noteCorrect', MercuryNoteCorrectParams, (ref, input) =>
    learning().memory.correct(ref, input.scope, input.entryId, input.expectedRevision, input.text)
  ),
  owned('mercuryLearning.noteForget', MercuryNoteForgetParams, (ref, input) =>
    learning().memory.forget(ref, input.scope, input.entryId, input.expectedRevision)
  ),
  owned(
    'mercuryLearning.notesExport',
    MercuryLearningTargetParams,
    (ref) => learning().memory.exportNotes(ref),
    'Export memory from Quirky on your computer.'
  ),
  owned('mercuryLearning.skillReviews', MercuryLearningTargetParams, async (ref) => ({
    reviews: await learning().skills.list(ref)
  })),
  owned('mercuryLearning.skillReview', MercurySkillReviewParams, (ref, input) =>
    learning().skills.get(ref, input.proposalId)
  ),
  owned('mercuryLearning.skillDecide', MercurySkillDecideParams, (ref, input) =>
    learning().skills.decide(ref, input.proposalId, input.expectedRevision, input.approve)
  ),
  owned('mercuryLearning.skillEdit', MercurySkillEditParams, (ref, input) =>
    learning().skills.edit(ref, input.proposalId, input.files)
  ),
  owned('mercuryLearning.skillHistory', MercurySkillHistoryParams, (ref, input) =>
    learning().skills.history(ref, input.name)
  ),
  owned('mercuryLearning.skillRestore', MercurySkillRestoreParams, (ref, input) =>
    learning().skills.restore(ref, input.name, input.revision)
  ),
  defineMethod({
    name: 'mercuryLearning.skillShare',
    permission: 'workspace',
    params: MercurySkillShareParams,
    handler: (input, context) => {
      assertBotOwner(context)
      const source = requireRef(context, input.source)
      const destination = requireRef(context, input.destination)
      if (sameProfile(input.source, input.destination)) {
        throw new PublicRpcError(
          'invalid_argument',
          'mercury_learning_invalid',
          [],
          undefined,
          'Choose a different profile to share the skill into.'
        )
      }
      return refusedAs(() =>
        learning().skills.share(source, destination, input.name, input.revision)
      )
    }
  })
]

function sameProfile(a: MercuryProfileTarget, b: MercuryProfileTarget): boolean {
  return a.role === 'bot' ? b.role === 'bot' && a.botId === b.botId : b.role === 'avatar'
}
