// The one-shot context a send carries ahead of its words: a harness handoff, consult replies, a
// file-change note. It is spent when the provider admits the send, so a quick second send never
// repeats it, and owed again if the provider then refuses that send.

import type { AgentSessionJournal } from '../agent-session-journal/journal-store'

/** Owes again what a delivery marked as sent; its journal rows carry `fence`. */
export type OweCarriedContextAgain = (fence: number) => Promise<void>

type CarriedContext = { markSent: () => Promise<OweCarriedContextAgain | void> }

type CarryingJournal = Pick<AgentSessionJournal, 'submission'>

/** Per chat journal, the admitted sends still unsettled and what each has spent. */
const spentBySend = new WeakMap<CarryingJournal, Map<string, Promise<OweCarriedContextAgain[]>>>()

/** Refused without having opened or joined a turn, so the agent kept nothing the send carried. */
function refusedBeforeItsTurn(journal: CarryingJournal, clientMessageId: string): boolean {
  const submission = journal.submission(clientMessageId)
  return submission?.dispatchState === 'rejected' && !submission.answeredInTurn
}

/** Marks as sent what a send the provider took carried. A refusal that settled first wins. */
export async function spendCarriedContext(
  journal: CarryingJournal,
  clientMessageId: string,
  carried: readonly CarriedContext[]
): Promise<void> {
  if (carried.length === 0 || refusedBeforeItsTurn(journal, clientMessageId)) {
    return
  }
  const spent: OweCarriedContextAgain[] = []
  const spending = (async () => {
    for (const context of carried) {
      const oweAgain = await context.markSent()
      if (oweAgain) {
        spent.push(oweAgain)
      }
    }
  })()
  if (journal.submission(clientMessageId)?.dispatchState === 'pending') {
    const sends = spentBySend.get(journal) ?? new Map<string, Promise<OweCarriedContextAgain[]>>()
    spentBySend.set(journal, sends)
    sends.set(
      clientMessageId,
      spending.then(
        () => spent,
        () => spent
      )
    )
  }
  await spending
}

/** After a late settlement's row landed: a refused send's context is owed again, any other
 *  answer leaves it spent. */
export async function settleCarriedContext(
  journal: CarryingJournal,
  clientMessageId: string,
  fence: number
): Promise<void> {
  const sends = spentBySend.get(journal)
  const spending = sends?.get(clientMessageId)
  if (!sends || !spending) {
    return
  }
  sends.delete(clientMessageId)
  if (!refusedBeforeItsTurn(journal, clientMessageId)) {
    return
  }
  const spent = await spending
  const results = await Promise.allSettled(spent.map((oweAgain) => oweAgain(fence)))
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
}
