import type { ExportedRunSummary } from '../../../../../plugins/pipelines/src/contracts/pipelines-exports-v1'
import historyManifest from '../../../../../examples/plugins/run-history/quirky-plugin.json'
import {
  followRun,
  readStages,
  unfollowRun
} from '../../../../../examples/plugins/run-history/src/run-following'
import {
  RunFollower,
  type RunState
} from '../../../../../examples/plugins/run-history/src/ui/run-follower'
import { RunList } from '../../../../../examples/plugins/run-history/src/ui/run-list'
import type { ValidDiscoveredPlugin } from '../../../../../src/main/plugins/plugin-discovery'
import { LiveRunHost } from './live-run-host.ts'
import { readListPage, type RunsPage } from './run-list-pages.ts'
import {
  requireGrant,
  type ArmHost,
  type ObserverLink,
  type ObserverRequest,
  type RunObserver,
  type RunView,
  type SubscriptionArm
} from './subscription-arm.ts'

type PanelAnswer = { value: unknown; error?: string }

/** Fields that only a live run has, because it counts what v1 lists. */
const LIVE_ONLY = new Set(['lastEventId', 'ordinal', 'pendingDecision', 'totals'])

function v1Fields(record: Readonly<Record<string, unknown>>) {
  return Object.fromEntries(Object.entries(record).filter(([name]) => !LIVE_ONLY.has(name)))
}

function isPartial(cost: unknown): boolean {
  return (
    typeof cost === 'object' && cost !== null && 'quality' in cost && cost.quality === 'partial'
  )
}

/** One open Run History panel: its list is read once, and the inspected run is followed. */
class LivePanel implements RunObserver {
  #link: ObserverLink | null = null
  #follower: RunFollower | null = null
  #runs: Record<string, ExportedRunSummary> = {}
  #state: RunState | null = null
  /** How far the frames that arrived cover the project's changes. */
  #received = 0
  /** The same, for what is on screen with every changed stage read. */
  #shown = 0
  #stageReads = 0
  #isRendering = false
  #renderAgain = false
  #sending = { answers: 0 }

  constructor(
    private readonly host: ArmHost,
    private readonly live: LiveRunHost,
    private readonly plugin: ValidDiscoveredPlugin,
    private readonly request: ObserverRequest,
    private readonly closed: (panel: LivePanel) => void
  ) {}

  /** A dropped connection takes the panel with it, so each one starts from nothing. */
  connect(link: ObserverLink): void {
    requireGrant(this.host, this.request)
    this.#link = link
    this.#stageReads = 0
    this.#isRendering = false
    this.#renderAgain = false
    this.#sending = { answers: 0 }
    void this.#open(link)
  }

  /** Nobody can tell the host any more, so its lease has to end the subscription. */
  disconnect(): void {
    this.#link = null
    this.#sending = { answers: 0 }
    this.#follower?.close()
    this.#follower = null
    this.closed(this)
  }

  revoke(): void {
    this.disconnect()
    this.#runs = {}
    this.#state = null
  }

  view(): RunView {
    const { run, stages = [] } = this.#state ?? {}
    if (!run) {
      return { runs: this.#runs, detail: null }
    }
    return {
      runs: this.#runs,
      detail: {
        // v1 derives its coverage from the cost in the same way.
        run: { ...v1Fields(run), coverage: isPartial(run.cost) ? 'partial' : 'complete' },
        stages: stages.map(({ summary, detail }) => ({ ...detail, ...v1Fields(summary) }))
      }
    }
  }

  queued(): number {
    return this.#sending.answers
  }

  async #open(link: ObserverLink): Promise<void> {
    const list = new RunList<ExportedRunSummary, RunsPage>(async (cursor) => {
      const page = await readListPage(this.host, this.request, link, cursor ?? null)
      if (!page) {
        throw new Error('unavailable')
      }
      return page
    })
    try {
      await list.readFirst()
      if (list.hasOlder) {
        while (list.hasOlder) {
          await list.readOlder()
        }
        await list.catchUp()
      }
    } catch (error) {
      if (link.open) {
        throw error
      }
      return
    }
    if (this.#link !== link) {
      return
    }
    this.#runs = Object.fromEntries(list.runs().map((run) => [run.runId, run]))
    const { projectKey, selectedRunId: runId } = this.request
    this.#follower = new RunFollower(
      { projectKey, runId },
      (command, input) => this.#invoke(link, command, input),
      (state) => this.#show(link, state)
    )
    this.#follower.start()
  }

  async #invoke(link: ObserverLink, command: string, input: object): Promise<unknown> {
    if (this.#link !== link) {
      throw new Error('unavailable')
    }
    const sending = this.#sending
    const isStageRead = command === 'panel.stages'
    let isSending = false
    let covered = 0
    this.#stageReads += isStageRead ? 1 : 0
    try {
      const reply = await link.call(JSON.stringify({ command, input }), async () => {
        const answer = await this.#run(command, input, (read) => {
          covered = read.sequence
          link.spend(read.computeMs)
        })
        isSending = true
        sending.answers += 1
        return link.work(() => JSON.stringify(answer))
      })
      if (reply === null) {
        throw new Error('unavailable')
      }
      const { value, error } = link.work((): PanelAnswer => JSON.parse(reply))
      if (error !== undefined) {
        throw new Error(error)
      }
      this.#received = Math.max(this.#received, covered)
      return value
    } finally {
      sending.answers -= isSending ? 1 : 0
      this.#stageReads -= isStageRead && this.#link === link ? 1 : 0
    }
  }

  /** The plugin's own worker commands, for this panel's caller. */
  async #run(
    command: string,
    input: object,
    framed: (read: ReturnType<LiveRunHost['readBehind']>) => void
  ): Promise<PanelAnswer> {
    const { projectKey, selectedRunId } = this.request
    const context = { liveResources: this.live.reader(this.plugin, this.request) }
    try {
      requireGrant(this.host, this.request)
      switch (command) {
        case 'panel.follow': {
          const answer = await followRun(context, projectKey, input)
          if (answer.status === 'frame' && answer.frame.kind !== 'closed') {
            framed(this.live.readBehind(projectKey, selectedRunId, answer.frame.cursor))
          }
          return { value: answer }
        }
        case 'panel.stages':
          return { value: await readStages({ requests: this.#requests() }, projectKey, input) }
        case 'panel.unfollow':
          return { value: await unfollowRun(context, projectKey, input) }
        default:
          throw new Error('unknown_command')
      }
    } catch (error) {
      return { value: null, error: String(error) }
    }
  }

  /** `runs.get` for the inspected run, as `cursor-reads` answers it. */
  #requests(): Parameters<typeof readStages>[0]['requests'] {
    const { projectKey, selectedRunId } = this.request
    return {
      send: async () => {
        const detail = this.host.reads.detail(projectKey, selectedRunId)
        if (!detail) {
          throw new Error('not_found')
        }
        return { available: true, result: { ...detail } }
      }
    }
  }

  #show(link: ObserverLink, state: RunState): void {
    if (this.#link !== link) {
      return
    }
    this.#state = state
    // The first view counts once it is as complete as the first view of `cursor-reads`.
    if (state.run && state.stages.every(({ detail }) => detail)) {
      void this.#render(link)
    }
  }

  async #render(link: ObserverLink): Promise<void> {
    if (this.#isRendering) {
      this.#renderAgain = true
      return
    }
    this.#isRendering = true
    do {
      this.#renderAgain = false
      const isShown = await link.render(() => {
        this.#shown = this.#stageReads === 0 ? this.#received : this.#shown
        return this.#shown
      })
      if (!isShown) {
        return
      }
    } while (this.#renderAgain)
    this.#isRendering = false
  }
}

/** The Run History example on the shipped live run provider (FAB-148). */
export function createLiveRun(host: ArmHost): SubscriptionArm {
  const live = new LiveRunHost(host)
  const plugin = live.install(historyManifest)
  const open = new Set<LivePanel>()
  return {
    followsVisibleRun: true,
    queueLimit: 2,
    observe(request) {
      live.grantProject(request.projectKey)
      const panel = new LivePanel(host, live, plugin, request, (closed) => open.delete(closed))
      return {
        connect(link) {
          panel.connect(link)
          open.add(panel)
        },
        disconnect: () => panel.disconnect(),
        revoke: () => panel.revoke(),
        view: () => panel.view(),
        queued: () => panel.queued()
      }
    },
    committed: (commit) => live.committed(commit),
    // The store never forgets a change position, so no cursor expires.
    expireCursors() {},
    // A lease or shared view that outlives its panels also keeps a timer, which has a gate of its own.
    retained: () => open.size
  }
}
