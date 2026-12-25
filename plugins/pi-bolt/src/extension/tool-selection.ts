import {
  defineHarnessModule,
  HarnessBridgeError,
  type HarnessModule,
  type HarnessModuleMessages,
  type OfferedCapability,
  type ToolChoice,
  type ToolSelectionTask
} from '@quirky/plugin-sdk/harness-bridge'

type Bridge = Parameters<HarnessModule<'tool-selection'>['start']>[0]
type Plan = HarnessModuleMessages['tool-selection']['requests']['plan']['result']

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

const OFF = 'Tool selection is off, so every tool this chat started with is on.'
const NOT_ALL_LISTED = 'Some tools couldn’t be listed right now.'

const withoutPin = (choice: ToolChoice, name: string): ToolChoice => ({
  ...choice,
  pins: choice.pins.filter((pin) => pin !== name)
})

const failureCode = (error: unknown): string =>
  error instanceof HarnessBridgeError ? error.code : 'failed'

const textResult = (text: string, details?: unknown) => ({
  content: [{ type: 'text' as const, text }],
  details
})

class Selection {
  /** The newest choice, whether or not Quirky has planned for it. Null until Quirky answers, and
   *  whenever it doesn't: then Pi's own tools are all there is. */
  private choice: ToolChoice | null = null
  private heldBack: string[] = []
  /** What this task needed after all. */
  private readonly broughtBack = new Set<string>()
  /** Every tool registered here, so another extension's is never taken for one of them. */
  private readonly own = new Map<string, OfferedCapability | null>()
  /** What the model found, newest last. */
  private loaded: string[] = []
  /** The capabilities Quirky last said the chat may use. */
  private readonly usable = new Set<string>()
  /** Whether Quirky has anything of its own to find, and whether everything it has was listed. */
  private findable = false
  private complete = true
  /** Counts what a plan depends on, so one made for older facts is made again. */
  private revision = 0
  private planning: { stop: AbortController; done: Promise<void> } | null = null

  constructor(private readonly bridge: Bridge) {}

  /** Asks Quirky what fits now. Everyone who asks while it plans waits for the newest answer. */
  refresh(): Promise<void> {
    this.revision += 1
    return this.planned()
  }

  /** Resolves once the plan being made is in place, or a new one when none is. */
  planned(): Promise<void> {
    if (!this.planning) {
      const stop = new AbortController()
      this.planning = { stop, done: Promise.resolve().then(() => this.plan(stop.signal)) }
    }
    return this.planning.done
  }

  private async plan(signal: AbortSignal): Promise<void> {
    let revision
    do {
      revision = this.revision
      const { choice, loaded } = this
      try {
        const answer = await this.bridge.request(
          'plan',
          { choice, loaded, tools: this.activeTools() },
          { timeoutMs: PLUGIN_TIMEOUT_MS, signal }
        )
        if (revision === this.revision) {
          this.accept(answer)
        }
      } catch (error) {
        if (revision === this.revision) {
          this.release(`Tool selection is off: Quirky didn’t answer (${failureCode(error)})`)
        }
      }
    } while (!signal.aborted && revision !== this.revision)
    if (!signal.aborted) {
      this.planning = null
    }
  }

  private accept(plan: Plan): void {
    if (this.isForeign(FINDER)) {
      this.release(`Tool selection is off: another extension has a tool called ${FINDER}`)
      return
    }
    const { added } = this.register(plan.capabilities)
    // A plugin that didn't answer hasn't taken anything back, and every call is checked again.
    const stillUsable = plan.complete ? added : [...added, ...this.usable]
    this.usable.clear()
    stillUsable.forEach((name) => this.usable.add(name))
    this.choice = plan.choice
    this.heldBack = plan.holdBack.filter(
      (name) => !this.broughtBack.has(name) && this.mayHoldBack(name)
    )
    this.loaded = this.loaded.filter((name) => this.usable.has(name))
    this.findable = plan.findable
    this.complete = plan.complete
    this.apply()
    this.showTask()
  }

  /** Back to the tools Pi has without this module. */
  release(status: string | null): void {
    this.revision += 1
    this.planning?.stop.abort()
    this.planning = null
    this.choice = null
    this.heldBack = []
    this.loaded = []
    this.usable.clear()
    this.findable = false
    this.broughtBack.clear()
    if (this.own.has(FINDER)) {
      this.apply()
    }
    this.bridge.showStatus(status)
  }

  /** What `/quirky-tools` answers. */
  async command(args: string): Promise<string> {
    const [action = '', name = ''] = args.trim().split(/\s+/)
    if (!this.choice || !action) {
      await this.refresh()
    }
    const { choice } = this
    if (!choice) {
      return this.describe()
    }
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
      await this.choose(withoutPin(choice, name))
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
    this.choice = choice
    this.bridge.report('chosen', choice)
    await this.refresh()
  }

  private async pin(choice: ToolChoice, name: string): Promise<string | null> {
    if (this.alwaysOn().includes(name)) {
      return `${name} is one of Quirky’s own tools, so tool selection never holds it back.`
    }
    // Pi still knows the tool of a Quirky module that was turned off, but the chat no longer has it.
    if (this.isActive(name) && this.isForeign(name) && !this.mayHoldBack(name)) {
      return `${name} belongs to another extension, so tool selection never holds it back.`
    }
    const [covering] = this.covered([name])
    if (covering) {
      return `${covering.by} asks ${name} already, so it wasn’t pinned.`
    }
    if (choice.pins.includes(name)) {
      return null
    }
    if (choice.pins.length >= PIN_LIMIT) {
      return `Only ${PIN_LIMIT} tools can be pinned.`
    }
    await this.choose({ ...choice, pins: [...choice.pins, name] })
    if (!this.choice || this.isActive(name)) {
      return null
    }
    const { complete } = this
    await this.choose(withoutPin(this.choice, name))
    return complete
      ? `${name} isn’t a tool this chat can use, so it wasn’t pinned.`
      : `${name} wasn’t pinned. ${NOT_ALL_LISTED}`
  }

  private describe(): string {
    const { choice, heldBack, loaded } = this
    if (!choice) {
      return OFF
    }
    const lists = [
      ['Held back', heldBack],
      ['Added', loaded],
      ['Pinned', choice.pins.filter((name) => this.isActive(name))],
      ['Pinned, but this chat can’t use it now', choice.pins.filter((name) => !this.isActive(name))]
    ] as const
    return [
      `Tools for: ${choice.task ?? 'all'}.`,
      ...lists.flatMap(([label, names]) =>
        names.length > 0 ? [`${label}: ${names.join(', ')}.`] : []
      ),
      ...(this.complete ? [] : [NOT_ALL_LISTED])
    ].join(' ')
  }

  private isActive(name: string): boolean {
    return this.bridge.tools.getActiveTools().includes(name)
  }

  private showTask(): void {
    const task = this.choice?.task
    this.bridge.showStatus(
      task
        ? `Tools for: ${task}${this.heldBack.length > 0 ? ` · ${this.heldBack.length} held back` : ''}`
        : null
    )
  }

  /** Never another extension's tool, even if it has the name of one of these. */
  private mayHoldBack(name: string): boolean {
    return this.isPiTool(name) || this.bridge.optionalTools().includes(name)
  }

  /** Quirky's own tools that no task holds back. */
  private alwaysOn(): string[] {
    const optional = this.bridge.optionalTools()
    return this.bridge.offeredTools().filter((name) => !optional.includes(name))
  }

  private activeTools(): { name: string; owner: 'pi' | 'extension' }[] {
    const own = [FINDER, ...this.own.keys(), ...this.alwaysOn()]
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

  /** The plugin tools that a tool of Quirky's own already asks, with its name. */
  private covered(names: readonly string[]): { name: string; by: string }[] {
    return names.flatMap((name) => {
      const by = this.bridge.coveringTool(name)
      return by ? [{ name, by }] : []
    })
  }

  private register(capabilities: readonly OfferedCapability[]): {
    added: string[]
    taken: string[]
    covered: { name: string; by: string }[]
  } {
    const covered = this.covered(capabilities.map(({ name }) => name))
    const uncovered = capabilities.filter(({ name }) => !covered.some((one) => one.name === name))
    const taken = uncovered.map(({ name }) => name).filter((name) => this.isForeign(name))
    const free = uncovered.filter(({ name }) => !taken.includes(name))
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
    return { added: free.map(({ name }) => name), taken, covered }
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
      ...new Set(
        [...(this.choice?.pins ?? []), ...this.loaded].filter((name) => this.usable.has(name))
      )
    ]
    if (active.length !== wanted.length || wanted.some((name) => !active.includes(name))) {
      tools.setActiveTools(wanted)
    }
  }

  private async find(query: string, signal?: AbortSignal) {
    const { choice } = this
    if (!choice) {
      throw new Error(OFF)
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
    if (!this.choice) {
      throw new Error(OFF)
    }
    const { capabilities, withheld, others, complete } = found
    const { added, taken, covered } = this.register(capabilities)
    const instead = covered.map(({ by }) => by).filter((name) => this.heldBack.includes(name))
    const restore = [...new Set([...found.restore, ...instead])]
    restore.forEach((name) => this.broughtBack.add(name))
    this.heldBack = this.heldBack.filter((name) => !restore.includes(name))
    added.forEach((name) => this.usable.add(name))
    this.loaded = [...new Set([...this.loaded, ...added])].slice(-LOADED_LIMIT)
    // A plan being made now doesn't know of these yet.
    this.revision += 1
    this.apply()
    this.showTask()
    const ready = [...restore, ...added]
    return textResult(
      [
        ready.length > 0
          ? `You can use these from your next step: ${ready.join(', ')}.`
          : 'Nothing was added.',
        ...withheld.map(({ name, reason }) => `Not added: ${name}, because ${WITHHELD[reason]}.`),
        ...covered.map(({ name, by }) => `Not added: ${name}, because ${by} asks it for you.`),
        ...taken.map((name) => `Not added: ${name}, because another extension has that name.`),
        ...(others.length > 0
          ? [
              'To add one of these, look for its exact name:',
              ...others.map(({ name, description }) => `- ${name}: ${description}`)
            ]
          : []),
        ...(complete ? [] : [NOT_ALL_LISTED])
      ].join('\n'),
      { restored: restore, added, taken, withheld, covered }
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
      this.usable.delete(name)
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
    // A grant given or taken back since the last message counts from this one.
    bridge.on('before_agent_start', () => selection.planned())
  }
})
