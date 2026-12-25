import {
  defineHarnessModule,
  HarnessBridgeError,
  type HarnessModule,
  type OfferedCapability,
  type ToolChoice,
  type ToolSelectionTask
} from '@quirky/plugin-sdk/harness-bridge'

type Bridge = Parameters<HarnessModule<'tool-selection'>['start']>[0]

const FINDER = 'quirky_find_tools'
const COMMAND = 'quirky-tools'
const TASKS: readonly ToolSelectionTask[] = ['explore', 'edit', 'verify', 'review']
const USAGE = `/${COMMAND} ${TASKS.join('|')}|all, or /${COMMAND} pin|unpin <tool>`
const ACTIVE_TOOLS_SENT = 256
const PIN_LIMIT = 32
const LOADED_LIMIT = 32
/** A plugin may have to start before it can answer. */
const PLUGIN_TIMEOUT_MS = 20_000

const WITHHELD = {
  'makes-changes': 'it can make changes, so only the person can use it',
  'too-large': 'its description is too large'
}
const REFUSED = {
  'not-granted': 'this chat may not use it any more',
  changed: 'it changed since it was found; look for it again',
  failed: 'it could not answer'
}

const failureCode = (error: unknown): string =>
  error instanceof HarnessBridgeError ? error.code : 'failed'

const textResult = (text: string, details?: unknown) => ({
  content: [{ type: 'text' as const, text }],
  details
})

class Selection {
  /** Null until Quirky answers, and whenever it doesn't: then Pi's own tools are all there is. */
  private choice: ToolChoice | null = null
  private heldBack: string[] = []
  /** What this task needed after all. */
  private readonly broughtBack = new Set<string>()
  /** Every tool registered here, so another extension's is never taken for one of them. */
  private readonly own = new Map<string, OfferedCapability | null>()
  private loaded: string[] = []
  /** Whether Quirky has anything of its own to find. */
  private findable = false
  private asked = 0

  constructor(private readonly bridge: Bridge) {}

  /** Asks Quirky what fits now, and applies the last answer only. */
  async refresh(choice = this.choice): Promise<void> {
    this.asked += 1
    const { asked } = this
    try {
      const plan = await this.bridge.request(
        'plan',
        { choice, loaded: this.loaded, tools: this.activeTools() },
        { timeoutMs: PLUGIN_TIMEOUT_MS }
      )
      if (asked !== this.asked) {
        return
      }
      if (this.isForeign(FINDER)) {
        this.release(`Tool selection is off: another extension has a tool called ${FINDER}`)
        return
      }
      this.choice = plan.choice
      this.heldBack = plan.holdBack.filter((name) => !this.broughtBack.has(name))
      this.loaded = this.register(plan.capabilities).added
      this.findable = plan.findable
      this.apply()
      this.showTask()
    } catch (error) {
      if (asked === this.asked) {
        this.release(`Tool selection is off: Quirky didn’t answer (${failureCode(error)})`)
      }
    }
  }

  /** Back to the tools Pi has without this module. */
  release(status: string | null): void {
    this.asked += 1
    this.choice = null
    this.heldBack = []
    this.loaded = []
    this.findable = false
    this.broughtBack.clear()
    if (this.own.has(FINDER)) {
      this.apply()
    }
    this.bridge.showStatus(status)
  }

  refreshLoaded(): Promise<void> | undefined {
    return this.loaded.length > 0 ? this.refresh() : undefined
  }

  /** What `/quirky-tools` answers. */
  async command(args: string): Promise<string> {
    if (!this.choice) {
      await this.refresh()
    }
    const { choice } = this
    if (!choice) {
      return 'Tool selection is off, so every tool this chat started with is on.'
    }
    const [action = '', name = ''] = args.trim().split(/\s+/)
    const task = TASKS.find((known) => known === action)
    if (task || action === 'all') {
      await this.choose({ ...choice, task: task ?? null })
    } else if (action === 'pin' && name) {
      const refusal = await this.pin(choice, name)
      if (refusal) {
        return refusal
      }
    } else if (action === 'unpin' && choice.pins.includes(name)) {
      this.loaded = this.loaded.filter((entry) => entry !== name)
      await this.choose({ ...choice, pins: choice.pins.filter((pin) => pin !== name) })
    } else if (action) {
      return `Usage: ${USAGE}`
    }
    return this.describe()
  }

  private async choose(choice: ToolChoice): Promise<void> {
    if (choice.task !== this.choice?.task) {
      this.broughtBack.clear()
      this.loaded = []
    }
    this.bridge.report('chosen', choice)
    await this.refresh(choice)
  }

  private async pin(choice: ToolChoice, name: string): Promise<string | null> {
    if (this.isForeign(name) && !this.isPiTool(name)) {
      return `${name} belongs to another extension, so tool selection never holds it back.`
    }
    if (choice.pins.includes(name)) {
      return null
    }
    if (choice.pins.length >= PIN_LIMIT) {
      return `Only ${PIN_LIMIT} tools can be pinned.`
    }
    await this.choose({ ...choice, pins: [...choice.pins, name] })
    if (this.choice && !this.bridge.tools.getActiveTools().includes(name)) {
      await this.choose(choice)
      return `${name} isn’t a tool this chat can use, so it wasn’t pinned.`
    }
    return null
  }

  private describe(): string {
    const { choice, heldBack, loaded } = this
    if (!choice) {
      return 'Tool selection is off, so every tool this chat started with is on.'
    }
    const lists = [
      ['Held back', heldBack],
      ['Added', loaded],
      ['Pinned', choice.pins]
    ] as const
    return [
      `Tools for: ${choice.task ?? 'all'}.`,
      ...lists.flatMap(([label, names]) =>
        names.length > 0 ? [`${label}: ${names.join(', ')}.`] : []
      )
    ].join(' ')
  }

  private showTask(): void {
    const task = this.choice?.task
    this.bridge.showStatus(
      task
        ? `Tools for: ${task}${this.heldBack.length > 0 ? ` · ${this.heldBack.length} held back` : ''}`
        : null
    )
  }

  private activeTools(): { name: string; owner: 'pi' | 'extension' }[] {
    const own = [FINDER, ...this.own.keys()]
    return this.bridge.tools
      .getActiveTools()
      .filter((name) => !own.includes(name))
      .map((name) => ({
        name,
        owner: this.isPiTool(name) ? ('pi' as const) : ('extension' as const)
      }))
      .toSorted((a, b) => b.owner.localeCompare(a.owner))
      .slice(0, ACTIVE_TOOLS_SENT)
  }

  private isPiTool(name: string): boolean {
    return this.bridge.tools
      .getAllTools()
      .some(
        (tool) =>
          tool.name === name &&
          tool.sourceInfo.source === 'builtin' &&
          tool.sourceInfo.path === `builtin:${name}`
      )
  }

  /** Whether somebody else already has a tool of this name. Theirs is never replaced. */
  private isForeign(name: string): boolean {
    return !this.own.has(name) && this.bridge.tools.getAllTools().some((tool) => tool.name === name)
  }

  private register(capabilities: readonly OfferedCapability[]): {
    added: string[]
    taken: string[]
  } {
    const taken = capabilities.map(({ name }) => name).filter((name) => this.isForeign(name))
    const free = capabilities.filter(({ name }) => !taken.includes(name))
    for (const capability of free) {
      const { name, description, inputSchema } = capability
      if (JSON.stringify(this.own.get(name)) === JSON.stringify(capability)) {
        continue
      }
      this.own.set(name, capability)
      this.bridge.tools.registerTool({
        name,
        label: name,
        description,
        parameters: inputSchema,
        defaultActive: false,
        annotations: { readOnlyHint: true },
        execute: (toolCallId, input, signal) => this.invoke(capability, toolCallId, input, signal)
      })
    }
    return { added: free.map(({ name }) => name), taken }
  }

  /** Puts the state above into Pi. Registering the finder again is what makes Pi read it. */
  private apply(): void {
    const { tools } = this.bridge
    const { findable } = this
    const finderOn = findable || this.heldBack.length > 0 || this.broughtBack.size > 0
    this.own.set(FINDER, null)
    const sources = [
      ...(this.heldBack.length > 0
        ? [`held back to keep requests small: ${this.heldBack.join(', ')}`]
        : []),
      ...(findable ? ['read-only tools for this project'] : [])
    ]
    tools.registerTool({
      name: FINDER,
      label: 'Find tools',
      description: `Finds a tool you need that isn't listed and adds it from your next step (${sources.join('; ')}).`,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', minLength: 1, maxLength: 200, description: 'What it should do' }
        },
        required: ['query']
      },
      promptGuidelines: [`Use ${FINDER} when a step needs a tool that isn't listed.`],
      defaultActive: false,
      annotations: { readOnlyHint: true },
      prepareLoadout: () => ({ descriptions: {}, hiddenDeclarations: this.heldBack }),
      execute: (_toolCallId, { query }, signal) => this.find(String(query), signal)
    })
    const active = tools.getActiveTools()
    const wanted = [
      ...active.filter((name) => !this.own.has(name)),
      ...(finderOn ? [FINDER] : []),
      ...this.loaded
    ]
    if (active.length !== wanted.length || wanted.some((name) => !active.includes(name))) {
      tools.setActiveTools(wanted)
    }
  }

  private async find(query: string, signal?: AbortSignal) {
    const { choice } = this
    if (!choice) {
      throw new Error('Tool selection is off. Every tool this chat started with is listed.')
    }
    let found
    try {
      found = await this.bridge.request(
        'find',
        { query, task: choice.task, heldBack: this.heldBack },
        { timeoutMs: PLUGIN_TIMEOUT_MS, signal }
      )
    } catch (error) {
      signal?.throwIfAborted()
      const code = failureCode(error)
      this.release(`Tool selection is off: Quirky didn’t answer (${code})`)
      throw new Error(
        `Quirky did not answer (${code}). Every tool this chat started with is listed again.`,
        { cause: error }
      )
    }
    const { restore, capabilities, withheld, complete } = found
    const { added, taken } = this.register(capabilities)
    restore.forEach((name) => this.broughtBack.add(name))
    this.heldBack = this.heldBack.filter((name) => !restore.includes(name))
    this.loaded = [...new Set([...this.loaded, ...added])].slice(-LOADED_LIMIT)
    this.apply()
    this.showTask()
    const ready = [...restore, ...added]
    return textResult(
      [
        ready.length > 0
          ? `You can use these from your next step: ${ready.join(', ')}.`
          : 'No tool you can add matches.',
        ...withheld.map(({ name, reason }) => `Not added: ${name}, because ${WITHHELD[reason]}.`),
        ...taken.map((name) => `Not added: ${name}, because another extension has that name.`),
        ...(complete ? [] : ['Some tools could not be listed right now.'])
      ].join('\n'),
      { restored: restore, added, taken, withheld }
    )
  }

  private async invoke(
    { id, name }: OfferedCapability,
    toolCallId: string,
    input: Record<string, unknown>,
    signal?: AbortSignal
  ) {
    let answer
    try {
      answer = await this.bridge.request(
        'invoke',
        { id, input, toolCallId },
        { timeoutMs: PLUGIN_TIMEOUT_MS, signal }
      )
    } catch (error) {
      throw new Error(`${name} did not run: Quirky did not answer (${failureCode(error)}).`, {
        cause: error
      })
    }
    if (answer.kind === 'result') {
      return textResult(answer.text)
    }
    if (answer.reason !== 'failed') {
      this.loaded = this.loaded.filter((entry) => entry !== name)
      await this.refresh()
    }
    throw new Error(`${name} did not run: ${answer.message ?? REFUSED[answer.reason]}.`)
  }
}

/** Sends the model only the tools a task needs. Tools held back still run if they are called: this
 *  is about the size of a request, and Quirky decides what is allowed. */
export const toolSelection = defineHarnessModule({
  id: 'tool-selection',
  start(bridge) {
    const selection = new Selection(bridge)
    // Registered at once, because Quirky lists a chat's commands when it opens.
    bridge.tools.registerCommand(COMMAND, {
      description: `Choose which tools the model sees: ${USAGE}`,
      handler: async (args, { ui }) => {
        await bridge.ready()
        const answer = await selection.command(args)
        ui.notify(answer)
        // The chat shows a module's status, but no notice.
        bridge.showStatus(answer)
      }
    })
    bridge.onConnected(() => selection.refresh())
    bridge.onTurnedOff(() => selection.release(null))
    // Another branch of the chat brings back the tools that were on there.
    bridge.on('session_tree', () => selection.refresh())
    bridge.on('agent_settled', () => void selection.refreshLoaded())
  }
})
