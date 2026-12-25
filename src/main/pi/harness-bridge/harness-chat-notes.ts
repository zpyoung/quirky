// The rows that say what a chat's modules are doing. They are plain status rows, so the built-in
// view, phones and older clients show them too.

import type { HarnessBridgeRefusal } from '../../../shared/harness-bridge/harness-bridge-frames'
import {
  HARNESS_MODULE_CONTRACTS,
  harnessModuleContract
} from '../../../shared/harness-bridge/harness-module-contracts'
import type { AgentJournalItemBody } from '../../../shared/agent-session-journal-types'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { HarnessExtensionPlan, HarnessExtensionProblem } from './harness-extension-plan'
import { describePiBoltBuild, type HarnessModuleStanding } from './harness-module-standing'

export type HarnessChatNotesDeps = {
  agentName: string
  apply: (events: ProviderTimelineEvent[]) => void
  visitItems: (
    visit: (itemId: string, sequence: number, body: AgentJournalItemBody) => void
  ) => void
  /** Takes back the line a module left in the chat's status strip. */
  clearStatus: (module: string) => void
}

export class HarnessChatNotes {
  /** What each row says now, so an unchanged one isn't written again. */
  private readonly written = new Map<string, string>()

  constructor(private readonly deps: HarnessChatNotesDeps) {
    deps.visitItems((_itemId, _sequence, body) => {
      if (body.kind === 'status' && body.presentation?.startsWith('harness-')) {
        this.written.set(body.presentation, body.text)
      }
    })
  }

  /** How this process's modules stand now. Modules that simply work, or that nobody turned on, say
   *  nothing, unless an earlier row says otherwise. */
  modules(plan: HarnessExtensionPlan, problem: string | null): void {
    this.clearStatusesExcept(problem ? new Set() : plan.enabled())
    const { agentName } = this.deps
    const turnedOn = plan.turnedOn()
    const standings = plan.standings().filter(({ id }) => turnedOn.has(id))
    const notes = problem
      ? [problem]
      : standings.flatMap((standing) => this.standingNote(standing, plan) ?? [])
    if (standings.length === 0) {
      this.correct('harness-modules', modulesOffNote(agentName))
    } else if (notes.length === 0) {
      this.correct('harness-modules', `${agentName} modules are running.`)
    } else {
      this.write('harness-modules', notes.join(' '))
    }
  }

  /** This process loaded nothing, and the person has decided again since it started. */
  waitForNextStart(): void {
    this.clearStatusesExcept(new Set())
    this.correct(
      'harness-modules',
      `${modulesOffNote(this.deps.agentName)} Your changes apply when this chat next starts.`
    )
  }

  unconfirmed(module: string, waiting: number): void {
    const { agentName } = this.deps
    const name = harnessModuleContract(module)?.name ?? module
    const updates = waiting === 1 ? '1 update' : `${waiting} updates`
    this.write(
      `harness-unconfirmed-${module}`,
      waiting > 0
        ? `${name}: ${agentName} hasn’t confirmed ${updates} from Quirky.`
        : `${name}: ${agentName} confirmed every update from Quirky.`
    )
  }

  refused(module: string, code: string): void {
    const name = harnessModuleContract(module)?.name ?? module
    this.write(
      `harness-refused-${module}`,
      `${name}: ${this.deps.agentName} couldn’t apply an update from Quirky (${code}).`
    )
  }

  /** A module's own words about what it did last; null only corrects what it said before. */
  said(module: string, text: string | null, how?: 'correct'): void {
    const name = harnessModuleContract(module)?.name ?? module
    const said = `${name}: ${text ?? 'nothing to add now.'}`
    if (text === null || how === 'correct') {
      this.correct(`harness-${module}`, said)
    } else {
      this.write(`harness-${module}`, said)
    }
  }

  private standingNote(
    { name, runs, reason }: HarnessModuleStanding,
    { build }: HarnessExtensionPlan
  ): string | null {
    const where = describePiBoltBuild(build)
    if (runs === 'tested') {
      return null
    }
    if (runs === 'untested') {
      return `${name} is on, but Quirky hasn’t tested ${where}.`
    }
    switch (reason) {
      case 'does-not-work':
        return `${name} is off because it doesn’t work with ${where}.`
      case 'unknown-module':
        return `${name} is off because this Quirky doesn’t have it.`
      case 'not-tested':
      case undefined:
        return `${name} is off because Quirky hasn’t tested ${where}.`
    }
  }

  private clearStatusesExcept(running: ReadonlySet<string>): void {
    for (const { id, name } of HARNESS_MODULE_CONTRACTS) {
      if (!running.has(id)) {
        this.deps.clearStatus(id)
        this.correct(`harness-${id}`, `${name}: off, so it adds nothing now.`)
      }
    }
  }

  /** Says something else in a row that is already there. */
  private correct(topic: string, text: string): void {
    if (this.written.has(topic)) {
      this.write(topic, text)
    }
  }

  private write(topic: string, text: string): void {
    if (this.written.get(topic) === text) {
      return
    }
    this.written.set(topic, text)
    this.deps.apply([
      {
        type: 'item.update',
        item: topic,
        scope: 'conversation',
        body: { kind: 'status', presentation: topic, text }
      }
    ])
  }
}

function modulesOffNote(agentName: string): string {
  return `${agentName} modules are off.`
}

export function extensionProblemNote(
  problem:
    | HarnessExtensionProblem
    | HarnessBridgeRefusal
    | 'turned-off'
    | 'no-socket'
    | 'not-connected',
  agentName: string,
  plan: HarnessExtensionPlan
): string {
  const off = `${agentName} modules are off`
  switch (problem) {
    case 'turned-off':
      return modulesOffNote(agentName)
    case 'changed':
      return `${off} because the extension changed since you allowed it. Review it in Settings, Plugins.`
    case 'unreadable':
      return `${off} because the extension you allowed couldn’t be read.`
    case 'not-loadable':
      return `${off} because the extension can’t start with ${describePiBoltBuild(plan.build)}.`
    case 'no-socket':
      return `${off} because Quirky couldn’t open its connection to the extension.`
    case 'version-unsupported':
      return `${off} because the extension and this Quirky don’t share a version. Update the plugin or Quirky.`
    case 'extension-changed':
      return `${off} because the extension’s file changed while the chat was open.`
    case 'session-mismatch':
      return `${off} because the extension answered for a different chat.`
    case 'not-connected':
      return `${off} because the extension isn’t connected.`
    case 'already-connected':
    case 'invalid-hello':
      return `${off} because the extension didn’t connect properly.`
  }
}
