import {
  defineHarnessModule,
  HarnessBridgeError,
  type HarnessModuleBridge,
  type HarnessModuleMessages,
  type HarnessToolCall,
  type HarnessToolResult,
  type OwnershipNews
} from '@quirky/plugin-sdk/harness-bridge'
import { fullPath } from './edited-file-originals'
import { list, member, text } from './pi-event-values'

const TOOL = 'change_owners'
const EDITS = new Set(['edit', 'write'])
/** Its results can be sent shorter, which would cut what is added to them. */
const SHELL = 'bash'
/** Pi waits three seconds before it goes on with a tool call. */
const TARGET_MS = 2_500
const NEWS_MS = 1_500
/** Quirky may first have to read a large change. */
const ANSWER_MS = 25_000
const AVAILABLE_MS = 2_500

type Requests = HarnessModuleMessages['ownership']['requests']
type Missing = Extract<Requests['available']['result'], { status: 'unavailable' }>['reason']
type Bridge = HarnessModuleBridge<'ownership'>

const STATUS_WITHOUT: Partial<Record<Missing, string>> = {
  'no-provider': 'Ownership is off: it needs the Ownership plugin',
  'not-enabled': 'Ownership is off: the Ownership plugin isn’t on',
  'not-granted': 'Ownership is off: the Ownership plugin has no grant for this project',
  outdated: 'Ownership is off: update the Ownership plugin'
}

const string = (description: string, maxLength: number) => ({
  type: 'string',
  minLength: 1,
  maxLength,
  description
})

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: ['plan', 'status', 'ask', 'exclusive'],
      description:
        'plan: say what you will change, and have its owners asked. status: read the owners of what changed so far. ask: ask one owner again, or a person after an objection. exclusive: leave an area to edit specialists for the rest of this change.'
    },
    title: string('plan: the change in a few words', 200),
    changes: {
      type: 'array',
      minItems: 1,
      maxItems: 16,
      description: 'plan: each part of the change',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          paths: {
            type: 'array',
            maxItems: 64,
            items: { type: 'string', minLength: 1, maxLength: 4000 },
            description: 'the files it edits, new ones included'
          },
          behavior: string('the mapped behavior it uses or edits, if you know its ID', 200),
          newMechanism: string('why a second implementation of an owned behavior is needed', 2000)
        }
      }
    },
    area: string('ask, exclusive: the area’s ID, in brackets after its name', 200),
    context: string('ask: what its owner should know, such as how you answered an objection', 2000)
  }
}

const answer = ({ status, text: said }: Requests['plan']['result']): HarnessToolResult => ({
  text: said,
  details: { status },
  isError: status === 'refused'
})
const wrong = (said: string): HarnessToolResult => answer({ status: 'refused', text: said })

function failed(error: unknown): HarnessToolResult {
  if (!(error instanceof HarnessBridgeError)) {
    throw error
  }
  return wrong(
    'Quirky can’t say who owns this now. That approves nothing: an area that needs a decision still needs one, and Quirky looks at the real files again when you finish.'
  )
}

class ChangeOwners {
  private isReady = false
  private workspace = ''
  /** What Quirky said that the model hasn't been sent for good. */
  private readonly news: { unread: OwnershipNews | null; told: string | null; watching: boolean }

  constructor(private readonly bridge: Bridge) {
    this.news = bridge.keep(() => ({ unread: null, told: null, watching: false }))
  }

  start(): void {
    const { bridge, news } = this
    bridge.onConnected(() => this.askAvailable())
    bridge.onTurnedOff(() => {
      Object.assign(news, { unread: null, watching: false })
    })
    // Not returned: a grant given or taken back shows at the next message.
    bridge.on('agent_settled', () => void this.askAvailable())
    bridge.on('tool_call', ({ toolName, input }, { cwd }) => {
      const path = text(member(input, 'path'))
      return this.isReady && EDITS.has(toolName) && path
        ? this.target(fullPath(path, cwd ?? this.workspace))
        : undefined
    })
    bridge.hook('before_agent_start', async (_event, { workspace }) => {
      this.workspace = workspace
      if (this.isReady) {
        await this.hear()
      }
    })
    bridge.hook('context', async ({ messages }) => {
      if (this.isReady && news.watching) {
        await this.hear()
      }
      return news.unread?.text
        ? {
            messages: [
              ...messages,
              { role: 'user', content: [{ type: 'text', text: news.unread.text }], timestamp: 0 }
            ]
          }
        : undefined
    })
    bridge.hook('message_end', ({ message }) => this.attach(message))
    bridge.offerTool({
      name: TOOL,
      label: 'Change owners',
      description:
        'Finds who owns the code and behavior a change touches, has them asked, and shows their rules, constraints and open work in the same place. Quirky compares the real files with what they decided, so nothing you say counts as an approval.',
      promptSnippet: 'Find and ask the owners of what you are about to change',
      promptGuidelines: [
        `Call ${TOOL} with plan before you edit in an area that others own, then carry on. Don’t wait for answers: they come with a later result.`,
        `When ${TOOL} shows an objection, change the work or ask again with what you changed. No answer yet is not an approval, and neither is your own review.`
      ],
      parameters: PARAMETERS,
      covers: ['lookup', 'targets', 'status'].map((read) => `quirky__ownership__ownership_${read}`),
      isUseful: () => this.isReady,
      isOptional: true,
      onNameTaken: () =>
        bridge.showStatus(`Ownership is off: another tool here is already named ${TOOL}`),
      execute: async (params, call) => {
        try {
          return await this.act(params, call)
        } catch (error) {
          call.signal?.throwIfAborted()
          return failed(error)
        }
      }
    })
  }

  private async askAvailable(): Promise<void> {
    try {
      const standing = await this.bridge.request('available', {}, { timeoutMs: AVAILABLE_MS })
      this.isReady = standing.status === 'ready'
      this.bridge.showStatus(
        standing.status === 'unavailable' ? (STATUS_WITHOUT[standing.reason] ?? null) : null
      )
    } catch {
      // Without an answer nothing is known to have changed.
    }
  }

  private async act(params: unknown, { signal }: HarnessToolCall): Promise<HarnessToolResult> {
    const { bridge } = this
    const options = { timeoutMs: ANSWER_MS, signal }
    const [title, area] = [text(member(params, 'title')), text(member(params, 'area'))]
    const context = text(member(params, 'context')) ?? null
    switch (member(params, 'action')) {
      case 'plan': {
        const changes = list(member(params, 'changes')).map((change) => ({
          paths: list(member(change, 'paths')).flatMap((path) => {
            const named = text(path)
            return named ? fullPath(named, this.workspace) : []
          }),
          behavior: text(member(change, 'behavior')) ?? null,
          newMechanism: text(member(change, 'newMechanism')) ?? null
        }))
        return title && changes.length > 0
          ? this.heard(await bridge.request('plan', { title, changes }, options))
          : wrong('Give a plan a title and at least one change.')
      }
      case 'ask':
        return area
          ? this.heard(await bridge.request('ask', { domain: area, context }, options))
          : wrong('Name the area to ask about.')
      case 'exclusive':
        return area
          ? answer(await bridge.request('exclusive', { domain: area }, options))
          : wrong('Name the area to leave to specialists.')
      default:
        return this.heard(await bridge.request('status', {}, options))
    }
  }

  /** A full answer says everything that was still to be told. */
  private heard(given: Requests['plan']['result']): HarnessToolResult {
    if (given.status === 'ok') {
      Object.assign(this.news, { unread: null, watching: true })
    }
    return answer(given)
  }

  private async target(path: string): Promise<void> {
    await this.take(
      this.bridge.request('target', { path, told: this.news.told }, { timeoutMs: TARGET_MS })
    )
  }

  private async hear(): Promise<void> {
    await this.take(this.bridge.request('news', { told: this.news.told }, { timeoutMs: NEWS_MS }))
  }

  private async take(asked: Promise<OwnershipNews>): Promise<void> {
    try {
      const news = await asked
      this.news.watching = news.watching
      this.news.unread = news.text === null ? null : news
    } catch {
      // The edit goes on: Quirky looks at the real files whether or not this was heard.
    }
  }

  /** Puts the news into the next result, where it stays in the conversation. */
  private attach(message: object): { message: object } | undefined {
    const { unread } = this.news
    const content = member(message, 'content')
    if (
      !unread?.text ||
      member(message, 'role') !== 'toolResult' ||
      member(message, 'toolName') === SHELL ||
      !Array.isArray(content)
    ) {
      return undefined
    }
    Object.assign(this.news, { unread: null, told: unread.revision })
    return { message: { ...message, content: [...content, { type: 'text', text: unread.text }] } }
  }
}

/** Shows the model who owns what it changes, and asks them for it. Quirky and the Ownership plugin
 *  decide what counts; a chat without this module, or without the plugin, works as before. */
export const changeOwners = defineHarnessModule({
  id: 'ownership',
  start: (bridge) => new ChangeOwners(bridge).start()
})
