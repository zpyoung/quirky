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

  /** A seed built only from Quirky's state; its rules count as seen. */
  async seed(mode: AvatarSeedInput['mode']): Promise<string> {
    const { stores } = this.deps
    const rules = await this.deps.visibleRules()
    this.deps.setSeen(avatarRulesRevision(rules))
    return buildAvatarSeed({
      mode,
      rules,
      directives: stores.directives.listActive(),
      openItems: stores.inbox.listByState(['held', 'batched']),
      recentLog: stores.log.recentForSeed(),
      now: this.deps.now()
    })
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
