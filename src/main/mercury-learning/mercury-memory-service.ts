// A Mercury profile's native notes as you inspect, add, correct, forget and export them. Every read
// and write goes to that profile's own owner, which keeps the only copy and checks each revision
// inside its own write; Quirky stores nothing but what you opted the profile into. Paid work that
// no turn of yours started is reported and left off.

import type {
  MercuryForgetResult,
  MercuryLearningFeature,
  MercuryLearningFeatureState,
  MercuryLearningOptIn,
  MercuryLearningStatus,
  MercuryMemoryNote,
  MercuryNoteExport,
  MercuryNoteScope,
  MercuryNoteScopeRef
} from '../../shared/mercury-learning'
import { mercuryProfileKey, type MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryLearningOwner, MercuryLearningOwners } from './mercury-learning-owners'
import { asLearningRefusal, unsupported } from './mercury-learning-refusal'
import type { MercuryLearningSettings } from './mercury-learning-settings'
import {
  MercuryWireError,
  mercuryBuildRefuses,
  mercuryOffers,
  readForgotten,
  readNoteExport,
  readNoteScope,
  readNoteWrite,
  readProjects
} from './mercury-learning-wire'

export type MercuryMemoryServiceDeps = {
  owners: MercuryLearningOwners
  settings: MercuryLearningSettings
  /** Takes the profile's bound grants back from its open chats and binds what its settings give
   *  now, before any further send. */
  revokeGrants: (ref: MercuryProfileRef, reason: string) => Promise<void>
}

export class MercuryMemoryService {
  constructor(private readonly deps: MercuryMemoryServiceDeps) {}

  /** Every feature, each available or unavailable with its reason. An owner Quirky can't reach
   *  reads as unavailable throughout, never as whatever it offered last time. */
  async status(ref: MercuryProfileRef): Promise<MercuryLearningStatus> {
    const profileKey = mercuryProfileKey(ref)
    const optIns = await this.deps.settings.optIns(profileKey)
    try {
      return await this.deps.owners.use(ref, async (owner) => {
        const offered = (feature: MercuryLearningFeature): MercuryLearningFeatureState =>
          mercuryOffers(owner.offers, feature)
            ? { available: true }
            : {
                available: false,
                reason: mercuryBuildRefuses(owner.offers, feature)
                  ? 'managed-build'
                  : 'gateway-unsupported'
              }
        const optedIn = (
          feature: MercuryLearningFeature,
          on: boolean
        ): MercuryLearningFeatureState => {
          const state = offered(feature)
          return state.available && !on ? { available: false, reason: 'not-opted-in' } : state
        }
        // neither runs inside a turn you sent, so nothing meters what they would spend
        const unattended = (feature: MercuryLearningFeature): MercuryLearningFeatureState => ({
          available: false,
          reason: mercuryBuildRefuses(owner.offers, feature) ? 'managed-build' : 'unmetered'
        })
        const notes = offered('notes')
        const projects = notes.available
          ? readProjects(await owner.request('projects.list', {}))
          : []
        const recall = notes.available
          ? {
              memory: await configFlag(owner, 'memory_enabled'),
              user: await configFlag(owner, 'user_profile_enabled')
            }
          : null
        return {
          profileKey,
          optIns,
          recall,
          grantsApply: owner.bindsSessions,
          projects,
          features: {
            notes,
            'note-writes': optedIn('note-writes', optIns.noteWrites),
            embedding: unattended('embedding'),
            'background-processing': unattended('background-processing'),
            'skill-review': offered('skill-review'),
            'skill-drafts': optedIn('skill-drafts', optIns.skillDrafts),
            'skill-use': optedIn('skill-use', optIns.skillUse),
            'slash-learn': mercuryOffers(owner.offers, 'slash-learn')
              ? unattended('slash-learn')
              : offered('slash-learn'),
            'skill-history': offered('skill-history'),
            'skill-transfer': offered('skill-transfer')
          }
        }
      })
    } catch (error) {
      const reason =
        asLearningRefusal(error).code === 'unsupported'
          ? 'gateway-unsupported'
          : 'owner-unavailable'
      const down: MercuryLearningFeatureState = { available: false, reason }
      return {
        profileKey,
        optIns,
        recall: null,
        grantsApply: false,
        projects: [],
        features: {
          notes: down,
          'note-writes': down,
          embedding: down,
          'background-processing': down,
          'skill-review': down,
          'skill-drafts': down,
          'skill-use': down,
          'slash-learn': down,
          'skill-history': down,
          'skill-transfer': down
        }
      }
    }
  }

  /** Records an opt-in. Turning one off has taken the tool back from every open chat of the
   *  profile by the time this resolves; turning one on applies from each chat's next bind. */
  async setOptIn(
    ref: MercuryProfileRef,
    optIn: MercuryLearningOptIn,
    enabled: boolean
  ): Promise<void> {
    await this.deps.settings.set(mercuryProfileKey(ref), optIn, enabled)
    if (!enabled) {
      await this.deps.revokeGrants(ref, 'learning_opt_out')
    }
  }

  /** Turns the owner's own note injection on or off for both of the profile's identity notes,
   *  for the next prompt of every chat already open. */
  async setRecall(ref: MercuryProfileRef, enabled: boolean): Promise<void> {
    await this.notes(ref, async (owner) => {
      await owner.request('config.set', { key: 'memory_enabled', value: enabled })
      await owner.request('config.set', { key: 'user_profile_enabled', value: enabled })
    })
    // the owner drops every binding on a config change; rebind before a prompt meets the gap
    await this.deps.revokeGrants(ref, 'recall_changed')
  }

  list(ref: MercuryProfileRef, scope: MercuryNoteScopeRef): Promise<MercuryNoteScope> {
    return this.notes(ref, async (owner) =>
      readNoteScope(await owner.request('memory.notes.list', wireScope(scope)), 'memory.notes.list')
    )
  }

  /** A note you write yourself; the owner records it as written by the host. */
  add(
    ref: MercuryProfileRef,
    scope: MercuryNoteScopeRef,
    text: string
  ): Promise<{ entry: MercuryMemoryNote; revision: number }> {
    return this.notes(ref, async (owner) =>
      readNoteWrite(
        await owner.request('memory.notes.add', { ...wireScope(scope), text }),
        'memory.notes.add'
      )
    )
  }

  /** Replaces one note, refused if its file moved past `expectedRevision`. */
  correct(
    ref: MercuryProfileRef,
    scope: MercuryNoteScopeRef,
    entryId: string,
    expectedRevision: number,
    text: string
  ): Promise<{ entry: MercuryMemoryNote; revision: number }> {
    return this.notes(ref, async (owner) =>
      readNoteWrite(
        await owner.request('memory.notes.correct', {
          ...wireScope(scope),
          entry_id: entryId,
          expected_revision: expectedRevision,
          text
        }),
        'memory.notes.correct'
      )
    )
  }

  /** Removes the note, its attribution and the owner's drift backups holding it. `retained` names
   *  the copies forgetting doesn't reach, such as transcripts and profile backups. */
  forget(
    ref: MercuryProfileRef,
    scope: MercuryNoteScopeRef,
    entryId: string,
    expectedRevision: number
  ): Promise<MercuryForgetResult> {
    return this.notes(ref, async (owner) =>
      readForgotten(
        await owner.request('memory.notes.forget', {
          ...wireScope(scope),
          entry_id: entryId,
          expected_revision: expectedRevision
        })
      )
    )
  }

  /** Every notes file of the profile, as the owner exports them. */
  exportNotes(ref: MercuryProfileRef): Promise<MercuryNoteExport> {
    return this.notes(ref, async (owner) =>
      readNoteExport(await owner.request('memory.notes.export', { all: true }, 60_000))
    )
  }

  private async notes<T>(
    ref: MercuryProfileRef,
    run: (owner: MercuryLearningOwner) => Promise<T>
  ): Promise<T> {
    try {
      return await this.deps.owners.use(ref, (owner) => {
        if (!mercuryOffers(owner.offers, 'notes')) {
          throw unsupported('notes')
        }
        return run(owner)
      })
    } catch (error) {
      throw asLearningRefusal(error)
    }
  }
}

async function configFlag(owner: MercuryLearningOwner, key: string): Promise<boolean> {
  const reply = await owner.request('config.get', { key })
  if (typeof reply.value !== 'boolean') {
    throw new MercuryWireError('config.get')
  }
  return reply.value
}

/** A scope as the owner names it; a project id is one from the owner's own catalog. */
function wireScope(scope: MercuryNoteScopeRef): Record<string, string> {
  return scope.target === 'project'
    ? { target: 'project', project_id: scope.projectId }
    : { target: scope.target }
}
