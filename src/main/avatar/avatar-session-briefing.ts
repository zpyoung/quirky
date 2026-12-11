import { buildAvatarSeed } from '../../shared/avatar/avatar-seed'
import type { AvatarSeedInput } from '../../shared/avatar/avatar-types'
import { formatRulesUpdate, type AvatarVisibleRule } from '../../shared/avatar/avatar-visible-rules'
import { avatarRulesRevision } from './avatar-rule-read'
import type { AvatarStores } from './avatar-stores'

/** A note of the current rules, and the revision the session has seen once it is sent. */
export type AvatarBriefingText = { text: string; revision: string }

export type AvatarSessionBriefingDeps = {
  stores: Pick<AvatarStores, 'log' | 'directives' | 'inbox'>
  visibleRules(): Promise<AvatarVisibleRule[]>
  /** The rules revision the session was last shown, from its saved state. */
  seen(): string | null | undefined
  setSeen(revision: string | null): void
  now(): number
}

/**
 * What Quirky tells the avatar's session about its own state: the seed, and a rules update
 * whenever the rules differ from the ones the session was last shown.
 */
export class AvatarSessionBriefing {
  constructor(private readonly deps: AvatarSessionBriefingDeps) {}

  /** Builds a seed. Its rules are only seen after the host accepts it. */
  async seed(mode: AvatarSeedInput['mode']): Promise<AvatarBriefingText> {
    const { stores } = this.deps
    const rules = await this.deps.visibleRules()
    return {
      revision: avatarRulesRevision(rules),
      text: buildAvatarSeed({
        mode,
        rules,
        directives: stores.directives.listActive(),
        openItems: stores.inbox.listByState(['held', 'batched']),
        recentLog: stores.log.recentForSeed(),
        now: this.deps.now()
      })
    }
  }

  /** The current rules when they differ from the ones the session last saw, else null. */
  async rulesUpdate(): Promise<AvatarBriefingText | null> {
    const rules = await this.deps.visibleRules()
    const revision = avatarRulesRevision(rules)
    return revision === this.deps.seen() ? null : { text: formatRulesUpdate(rules), revision }
  }

  markRulesSeen(revision: string): void {
    this.deps.setSeen(revision)
  }

  forgetRules(): void {
    this.deps.setSeen(null)
  }
}
