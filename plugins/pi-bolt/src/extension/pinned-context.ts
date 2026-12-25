import {
  defineHarnessModule,
  type ContextRequestReport,
  type PiRunFacts
} from '@quirky/plugin-sdk/harness-bridge'

const FIRST_ANSWER_MS = 5_000
const ANSWER_MS = 2_000

type Effective = { text: string | null; entries: { id: string; revision: string }[] }
type ProjectFile = { name: string; content: string }

const estimatedTokens = (length: number): number => Math.ceil(length / 4)

/** Every text in a request body, whatever the provider's shape. */
function textsIn(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') {
    found.push(value)
  } else if (typeof value === 'object' && value !== null) {
    for (const part of Object.values(value)) {
      textsIn(part, found)
    }
  }
  return found
}

const lengthOf = (value: unknown): number =>
  value === undefined ? 0 : JSON.stringify(value).length

function occurrences(texts: readonly string[], part: string): number {
  return texts.reduce((count, text) => count + text.split(part).length - 1, 0)
}

/** A name a person knows the file by, never where their home folder is. */
function projectFileName(path: string, workspace: string): string {
  return path.startsWith(`${workspace}/`)
    ? path.slice(workspace.length + 1)
    : (path.split('/').at(-1) ?? path)
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Reads what a request holds, and says so in ids, counts and a digest. */
async function readRequest(
  payload: unknown,
  {
    effective,
    stale,
    files,
    run
  }: {
    effective: Effective
    stale: boolean
    files: readonly ProjectFile[]
    run: PiRunFacts
  }
): Promise<ContextRequestReport> {
  const body: Record<string, unknown> = { ...(typeof payload === 'object' ? payload : {}) }
  const texts = textsIn(payload)
  const { text, entries } = effective
  // Read back from the request, not from what was handed over.
  const block = texts
    .map((part) => /<quirky-context>[\s\S]*?<\/quirky-context>/.exec(part)?.[0])
    .find((part) => part !== undefined)
  const copies = text === null ? 0 : occurrences(texts, text)
  const { system, systemInstruction, instructions, tools } = body
  const systemLength = lengthOf(system ?? systemInstruction ?? instructions)
  const toolsLength = lengthOf(tools)
  const pinnedLength = (text?.length ?? 0) * copies
  return {
    at: Date.now(),
    digest: block === undefined ? null : await sha256(block),
    copies,
    stale,
    windowTokens: run.windowTokens,
    conversationTokens: run.conversationTokens,
    entries: entries.map(({ id, revision }) => ({
      id,
      revision,
      count: occurrences(texts, `<quirky-entry id="${id}" revision="${revision}"`)
    })),
    parts: {
      system: estimatedTokens(systemLength),
      tools: estimatedTokens(toolsLength),
      conversation: estimatedTokens(
        Math.max(0, lengthOf(payload) - systemLength - toolsLength - pinnedLength)
      ),
      pinned: estimatedTokens(pinnedLength)
    },
    tools: Array.isArray(tools) ? tools.length : 0,
    projectFiles: files.slice(0, 64).map(({ name, content }) => ({
      name: name.slice(0, 400),
      tokens: estimatedTokens(content.length),
      sent: texts.some((part) => part.includes(content.trim()))
    }))
  }
}

/** Adds what the person pinned to each model request, and tells Quirky what the request held.
 *  Quirky keeps the pins; nothing here is saved into the chat, so nothing can bring one back. */
export const pinnedContext = defineHarnessModule({
  id: 'pinned-context',
  start(bridge) {
    let latest: Effective | null = null
    let files: ProjectFile[] = []
    /** What the request being built was given; null for one this module had no part in. */
    let building: { effective: Effective; stale: boolean } | null = null
    let connected = Promise.withResolvers<void>()

    const settle = (): void => connected.resolve()
    bridge.onConnected(settle)
    bridge.onTurnedOff(() => {
      settle()
      connected = Promise.withResolvers<void>()
      latest = null
      building = null
    })

    const ask = async (run: PiRunFacts): Promise<void> => {
      const { windowTokens, conversationTokens } = run
      latest = await bridge.request(
        'effective',
        { windowTokens, conversationTokens },
        { timeoutMs: ANSWER_MS }
      )
    }

    bridge.hook('before_agent_start', async ({ systemPromptOptions }, run) => {
      files = (systemPromptOptions?.contextFiles ?? []).map(({ path, content }) => ({
        name: projectFileName(path, run.workspace),
        content
      }))
      // The first message can be quicker than Quirky's welcome.
      let timer: ReturnType<typeof setTimeout> | undefined
      const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FIRST_ANSWER_MS)
      })
      await Promise.race([connected.promise, waited])
      clearTimeout(timer)
    })

    bridge.hook('context', async ({ messages }, run) => {
      let stale = false
      try {
        await ask(run)
      } catch {
        stale = true
      }
      bridge.showStatus(
        stale
          ? latest
            ? 'Pinned context may be out of date'
            : 'Pinned context wasn’t added: Quirky couldn’t be reached'
          : null
      )
      building = latest && { effective: latest, stale }
      return latest?.text
        ? {
            messages: [
              { role: 'user', content: [{ type: 'text', text: latest.text }], timestamp: 0 },
              ...messages
            ]
          }
        : undefined
    })

    bridge.hook('before_provider_request', async ({ payload }, run) => {
      const given = building
      building = null
      if (given) {
        bridge.report('request-sent', await readRequest(payload, { ...given, files, run }))
      }
    })
  }
})
