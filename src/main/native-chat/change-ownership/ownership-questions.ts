// When an owner, or a person, is asked by itself. A question can start a paid session, so nobody is
// asked twice about the same work, and a chat has only so many questions a day.

import { standingOf, type OwnedDomain, type OwnershipReview } from './ownership-review'
import type { OwnershipState } from './ownership-state'

/** How long an owner's objection stands before a person hears of it, whatever the agent does. */
const OBJECTION_MS = 30 * 60_000

const keyOf = ({ domain, basis }: OwnedDomain): string => `${domain}\0${basis}`

export class OwnershipQuestions {
  /** The agent's runs that ended, which says whether it had one to act on an objection. */
  private ended = 0
  private isWorking = false
  private objections = new Map<string, { at: number; runsEnded: number }>()

  constructor(
    private readonly state: OwnershipState,
    private readonly now: () => number
  ) {}

  /** Whether the agent started or stopped since the last time. */
  noteRun(isWorking: boolean): boolean {
    if (this.isWorking === isWorking) {
      return false
    }
    this.isWorking = isWorking
    this.ended += isWorking ? 0 : 1
    return true
  }

  follow({ domains }: OwnershipReview): void {
    const fresh = { at: this.now(), runsEnded: this.ended }
    this.objections = new Map(
      domains
        .filter((domain) => standingOf(domain) === 'objected')
        .map((domain) => [keyOf(domain), this.objections.get(keyOf(domain)) ?? fresh])
    )
  }

  left(): number {
    return this.state.questionsLeft(this.now())
  }

  /** Those to ask now, as many as the chat may. */
  due(review: OwnershipReview): OwnedDomain[] {
    return review.unverified === null
      ? review.domains.filter((domain) => this.isDue(domain, review)).slice(0, this.left())
      : []
  }

  asked(domains: readonly OwnedDomain[]): void {
    const at = this.now()
    this.state.set({
      asked: [
        ...this.state.now.asked,
        ...domains.map(({ domain, basis }) => ({ domain, basis, at }))
      ].slice(-100)
    })
  }

  private isDue(domain: OwnedDomain, { asksOwners, phase }: OwnershipReview): boolean {
    const asked = this.state.timesAsked(domain.domain, domain.basis)
    switch (standingOf(domain)) {
      case 'covered':
      case 'waiting':
        return false
      case 'objected': {
        const objection = this.objections.get(keyOf(domain))
        return (
          domain.consultation?.answerBy === 'domain-owner' &&
          asked < 2 &&
          objection !== undefined &&
          (this.ended > objection.runsEnded || this.now() - objection.at >= OBJECTION_MS)
        )
      }
      case 'needs-person':
        return domain.enforced && asked < 2
      case 'outdated':
        // Advice on earlier files is only out of date; asking again for each edit isn't worth it.
        return domain.enforced && asked === 0
      case 'undecided':
        return (
          asked === 0 &&
          (asksOwners
            ? domain.enforced || this.state.timesAsked(domain.domain) < 2
            : domain.enforced && phase === 'diff')
        )
    }
  }
}
