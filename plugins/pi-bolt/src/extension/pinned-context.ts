import {
  defineHarnessModule,
  type AgentManifestResult,
  type ContextRequestReport,
  type PiRunFacts
} from '@quirky/plugin-sdk/harness-bridge'
import { requestParts } from './request-parts'
import { sha256 } from './text-digest'

const ANSWER_MS = 2_000

type Effective = { text: string | null; entries: { id: string; revision: string }[] }
type ProjectFile = { name: string; content: string }

const estimatedTokens = (length: number): number => Math.ceil(length / 4)
const estimatedPart = (length: number | null): number | null =>
  length === null ? null : estimatedTokens(length)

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

function occurrences(texts: readonly string[], part: string): number {
  return texts.reduce((count, text) => count + text.split(part).length - 1, 0)
}

/** A name a person knows the file by, never where their home folder is. */
function projectFileName(path: string, workspace: string): string {
  return path.startsWith(`${workspace}/`)
    ? path.slice(workspace.length + 1)
    : (path.split('/').at(-1) ?? path)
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
  const texts = textsIn(payload)
  const { text, entries } = effective
  // Read back from the request, not from what was handed over.
  const block = texts
    .map((part) => /<quirky-context>[\s\S]*?<\/quirky-context>/.exec(part)?.[0])
    .find((part) => part !== undefined)
  const copies = text === null ? 0 : occurrences(texts, text)
  const { system, tools, toolCount, conversation } = requestParts(payload)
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
      system: estimatedPart(system),
      tools: estimatedPart(tools),
      conversation: estimatedPart(conversation && Math.max(0, conversation - pinnedLength)),
      pinned: estimatedTokens(pinnedLength)
    },
    tools: toolCount,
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
    /** Set once this build was answered, so a repeat signal cannot inject twice. */
    let answered = false

    bridge.onTurnedOff(() => {
      latest = null
      building = null
      answered = false
    })

    const ask = async (run: PiRunFacts): Promise<void> => {
      const { windowTokens, conversationTokens } = run
      latest = await bridge.request(
        'effective',
        { windowTokens, conversationTokens },
        { timeoutMs: ANSWER_MS }
      )
    }

    bridge.hook('before_agent_start', ({ systemPromptOptions }, run) => {
      files = (systemPromptOptions?.contextFiles ?? []).map(({ path, content }) => ({
        name: projectFileName(path, run.workspace),
        content
      }))
    })

    bridge.hook('context', async ({ messages }, run) => {
      if (answered) {
        return undefined
      }
      answered = true
      let stale = false
      try {
        await ask(run)
      } catch {
        // A failed ask drops the previous pins instead of sending them stale.
        stale = true
        latest = null
      }
      // Asked with every request build, so a fork, a compaction or a handoff re-resolves the
      // manifest instead of trusting handles from before. An older Quirky that cannot answer
      // at all is unavailable and leaves ordinary chats pins-only; a plugin that was asked
      // and refused, or a required input that cannot be supplied, blocks this request.
      let manifest: AgentManifestResult = { status: 'unavailable' }
      try {
        manifest = await bridge.request('manifest', {}, { timeoutMs: ANSWER_MS })
      } catch {
        manifest = { status: 'unavailable' }
      }
      bridge.report('manifest', manifest)
      const blocked =
        manifest.status === 'denied'
          ? 'Agent resources were revoked or could not be verified by Quirky. Resolve this in Project Resources, then try again.'
          : manifest.status === 'available' && manifest.unresolved.length > 0
            ? `Required agent resources are unresolved (${manifest.unresolved.map((one) => one.reason).join(', ')}). Resolve them in Project Resources, then try again.`
            : null
      if (blocked) {
        bridge.showStatus(blocked)
        return {
          messages: [{ role: 'user', content: [{ type: 'text', text: blocked }], timestamp: 0 }]
        }
      }
      bridge.showStatus(stale ? 'Pinned context wasn’t added: Quirky couldn’t be reached' : null)
      building = latest && { effective: latest, stale: false }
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
      answered = false
      if (given) {
        bridge.report('request-sent', await readRequest(payload, { ...given, files, run }))
      }
    })
  }
})
