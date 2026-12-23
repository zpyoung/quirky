import { buildAvatarSeed } from '../../shared/avatar/avatar-seed'
import type { AvatarSeedInput } from '../../shared/avatar/avatar-types'
import { formatRulesUpdate, type AvatarVisibleRule } from '../../shared/avatar/avatar-visible-rules'
import { avatarRulesRevision } from './avatar-rule-read'
import type { AvatarStores } from './avatar-stores'

/** A note of the current rules, and the revision the session has seen once it is sent. */
export type AvatarRulesUpdate = { text: string; revision: string }

export type AvatarSessionBriefingDeps = {
  stores: Pick<AvatarStores, 'log' | 'directives' | 'inbox'>
  visibleRules(): Promise<AvatarVisibleRule[]>
  conversation(sessionId: string): Promise<string>
  /** The rules revision the session was last shown, from its saved state. */
  seen(): string | null | undefined
  setSeen(revision: string): void
  now(): number
}

/**
 * What Quirky tells the avatar's session about its own state: the seed, and a rules update
 * whenever the rules differ from the ones the session was last shown.
 */
export class AvatarSessionBriefing {
  constructor(private readonly deps: AvatarSessionBriefingDeps) {}

  /** Current-state seed with optional prior-session records or an unreadable-history warning; marks rules seen. */
  async seed(
    mode: AvatarSeedInput['mode'],
    previousSessionId: string | null = null
  ): Promise<string> {
    const { stores } = this.deps
    const rules = await this.deps.visibleRules()
    this.deps.setSeen(avatarRulesRevision(rules))
    const seed = buildAvatarSeed({
      mode,
      rules,
      directives: stores.directives.listActive(),
      openItems: stores.inbox.listByState(['held', 'batched']),
      recentLog: stores.log.recentForSeed(),
      now: this.deps.now()
    })
    if (previousSessionId === null) {
      return seed
    }
    let conversation: string
    try {
      conversation = await this.deps.conversation(previousSessionId)
    } catch {
      conversation =
        'Conversation continuity is unavailable. Your earlier requests and promises could not be read. An empty inbox is not evidence that no work is underway. Check the existing workspaces and agents before taking further action; do not start replacement work without verifying what already started.'
    }
    return `${seed}\n\n${conversation}`
  }

  /** The current rules when they differ from the ones the session last saw, else null. */
  async rulesUpdate(): Promise<AvatarRulesUpdate | null> {
    const rules = await this.deps.visibleRules()
    const revision = avatarRulesRevision(rules)
    return revision === this.deps.seen() ? null : { text: formatRulesUpdate(rules), revision }
  }

  markRulesSeen(revision: string): void {
    this.deps.setSeen(revision)
  }
}
