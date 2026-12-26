import { digestOf } from '../check-plan/check-policy'
import type { OwnershipNews } from '../../../shared/harness-bridge/ownership-contract'
import { domainText, type ShownDomain } from './ownership-words'

const linesOf = (shown: readonly ShownDomain[]) =>
  new Map(shown.map((each) => [each.domain.domain, domainText(each)]))

/** What the agent knows of the owners. It counts as told once the agent says it arrived. */
export class OwnerNews {
  private told = new Map<string, string>()
  private offered: { revision: string; lines: Map<string, string> } | null = null

  arrived(revision: string | null): void {
    if (this.offered && this.offered.revision === revision) {
      this.told = this.offered.lines
    }
  }

  tellAll(shown: readonly ShownDomain[]): void {
    this.told = linesOf(shown)
  }

  unread(shown: readonly ShownDomain[]): OwnershipNews {
    const lines = linesOf(shown)
    const fresh = [...lines].filter(([id, line]) => this.told.get(id) !== line)
    const revision = digestOf([...lines]).slice(0, 32)
    this.offered = { revision, lines }
    return {
      text:
        fresh.length > 0
          ? [
              'Quirky, about who owns what you change:',
              ...fresh.map(([, line]) => line),
              'Use change_owners to ask, or to see all of it.'
            ].join('\n')
          : null,
      revision,
      watching: lines.size > 0
    }
  }
}
