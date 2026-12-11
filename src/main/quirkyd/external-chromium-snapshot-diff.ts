import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from 'diff'
import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import type { CdpCommandSender } from '../browser/snapshot-engine'
import {
  parseAgentBrowserTabs,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import { maskExternalChromiumSnapshotPasswords } from './external-chromium-password-mask'
import type { ExternalChromiumPageRecord } from './external-chromium-tab-projection'

const MAX_BASELINE_BYTES = 64 * 1024
const MAX_BASELINES = 8
const CAPTURE_BUDGET_MS = 2_000
const MAX_EDIT_LENGTH = 512

type Session = Pick<ExternalChromiumBrowserSession, 'run' | 'runSteps' | 'readTabs'>
type CapturedSnapshot = { scope: string; snapshot: string; payload: Record<string, unknown> }

type SnapshotCommand = {
  args: string[]
  baseline: string | undefined
  isDiff: boolean
}

// Leave all unknown flags, batch steps and helper-specific operands to the helper.
function readSnapshotCommand(command: readonly string[]): SnapshotCommand | null {
  const isDiff = command[0] === 'diff' && command[1] === 'snapshot'
  if (!isDiff && command[0] !== 'snapshot') {
    return null
  }
  const args = ['snapshot']
  let baseline: string | undefined
  for (let i = isDiff ? 2 : 1; i < command.length; i++) {
    const flag = command[i]
    if (flag === '-c' || flag === '--compact') {
      args.push('-c')
    } else if (flag === '-d' || flag === '--depth') {
      const depth = command[++i]
      if (!depth || !/^\d{1,9}$/.test(depth)) {
        return null
      }
      args.push('-d', depth)
    } else if (flag === '-s' || flag === '--selector') {
      const selector = command[++i]
      if (!selector || selector.startsWith('-')) {
        return null
      }
      args.push('-s', selector)
    } else if (isDiff && (flag === '-b' || flag === '--baseline')) {
      baseline = command[++i]
      if (baseline === undefined || (baseline !== '' && !isAbsolute(baseline))) {
        return null
      }
    } else {
      return null
    }
  }
  return { args, baseline, isDiff }
}

async function matchesBaseline(path: string, snapshot: string): Promise<boolean> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const size = Buffer.byteLength(snapshot)
      const stat = await file.stat()
      if (!stat.isFile() || stat.size < size || stat.size > size + 2) {
        return false
      }
      const content = Buffer.allocUnsafe(stat.size + 1)
      let length = 0
      while (length < content.length) {
        const { bytesRead } = await file.read(content, length, content.length - length, length)
        if (!bytesRead) {
          break
        }
        length += bytesRead
      }
      if (length !== stat.size || !content.subarray(0, size).equals(Buffer.from(snapshot))) {
        return false
      }
      const ending = content.toString('utf8', size, length)
      return ending === '' || ending === '\n' || ending === '\r\n'
    } finally {
      await file.close()
    }
  } catch {
    return false
  }
}

async function readDocument(send: CdpCommandSender, url: string): Promise<string | null> {
  const raw = await send('Page.getFrameTree')
  if (!isRecord(raw) || !isRecord(raw.frameTree) || !isRecord(raw.frameTree.frame)) {
    return null
  }
  const { id, loaderId, url: frameUrl, urlFragment } = raw.frameTree.frame
  const children = raw.frameTree.childFrames
  if (
    (children !== undefined && (!Array.isArray(children) || children.length !== 0)) ||
    typeof id !== 'string' ||
    !id ||
    typeof loaderId !== 'string' ||
    !loaderId ||
    typeof frameUrl !== 'string' ||
    frameUrl + (typeof urlFragment === 'string' ? urlFragment : '') !== url
  ) {
    return null
  }
  return JSON.stringify([id, loaderId, url])
}

async function captureSnapshot(
  session: Session,
  page: ExternalChromiumPageRecord,
  args: string[],
  expectedScope?: string
): Promise<CapturedSnapshot | null> {
  try {
    return await withExternalChromiumPageCdp(
      session,
      session,
      page.agentPageId,
      async (send, tab) => {
        if (!tab.active) {
          return null
        }
        const document = await readDocument(send, tab.url)
        if (document === null) {
          return null
        }
        const scope = JSON.stringify([
          page.publicPageId,
          page.worktreeId,
          tab.tabId,
          tab.targetId,
          document,
          args
        ])
        if (expectedScope !== undefined && scope !== expectedScope) {
          return null
        }
        const [before, captured, after] = await session.runSteps([['tab'], args, ['tab']], {
          bail: true,
          timeoutMs: CAPTURE_BUDGET_MS
        })
        const sameTab = (step: typeof before): boolean =>
          Boolean(
            step?.success &&
            parseAgentBrowserTabs(step.result).some(
              (candidate) =>
                candidate.active &&
                candidate.tabId === tab.tabId &&
                candidate.targetId === tab.targetId &&
                candidate.url === tab.url
            )
          )
        if (
          !sameTab(before) ||
          !sameTab(after) ||
          !captured?.success ||
          !isRecord(captured.result) ||
          captured.result.origin !== tab.url ||
          !isRecord(captured.result.refs) ||
          typeof captured.result.snapshot !== 'string' ||
          Buffer.byteLength(captured.result.snapshot) > MAX_BASELINE_BYTES
        ) {
          return null
        }
        const snapshot = await maskExternalChromiumSnapshotPasswords(
          { runSteps: (commands) => session.runSteps(commands, { timeoutMs: CAPTURE_BUDGET_MS }) },
          captured.result.snapshot,
          tab,
          { capturedRefs: captured.result.refs }
        )
        if (typeof snapshot !== 'string' || (await readDocument(send, tab.url)) !== document) {
          return null
        }
        return { scope, snapshot, payload: { ...captured.result, snapshot } }
      },
      { timeoutMs: CAPTURE_BUDGET_MS }
    )
  } catch {
    return null
  }
}

function comparisonText(snapshot: string): string {
  return snapshot.replace(/"(?:[^"\\\n]|\\.)*"| \[([^\]\n]*)\]/g, (match, attributes: unknown) => {
    if (typeof attributes !== 'string') {
      return match
    }
    const fields = attributes.split(', ').filter((field) => !/^ref=e\d+$/.test(field))
    return fields.length ? ` [${fields.join(', ')}]` : ''
  })
}

function compareSnapshots(before: string, after: string): Record<string, unknown> | null {
  before = comparisonText(before)
  after = comparisonText(after)
  let unchanged = before === '' ? 0 : 1
  for (let pos = before.indexOf('\n'); pos !== -1; pos = before.indexOf('\n', pos + 1)) {
    unchanged++
  }
  if (before.endsWith('\n')) {
    unchanged--
  }
  if (before === after) {
    return { diff: '', additions: 0, removals: 0, unchanged, changed: false }
  }
  const patch = structuredPatch('before', 'after', before, after, undefined, undefined, {
    context: 3,
    maxEditLength: MAX_EDIT_LENGTH
  })
  if (!patch) {
    return null
  }
  let additions = 0
  let removals = 0
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      additions += Number(line.startsWith('+'))
      removals += Number(line.startsWith('-'))
    }
  }
  return {
    diff: formatPatch(patch, FILE_HEADERS_ONLY),
    additions,
    removals,
    unchanged: unchanged - removals,
    changed: true
  }
}

export class ExternalChromiumSnapshotDiff {
  private readonly baselines = new Map<string, Pick<CapturedSnapshot, 'scope' | 'snapshot'>>()

  async exec(
    session: Session,
    page: ExternalChromiumPageRecord,
    command: readonly string[]
  ): Promise<Record<string, unknown> | null> {
    const parsed = readSnapshotCommand(command)
    if (!parsed) {
      return null
    }
    const key = page.agentPageId
    const previous = parsed.baseline ? this.baselines.get(key) : undefined
    if (
      parsed.baseline &&
      (!previous || !(await matchesBaseline(parsed.baseline, previous.snapshot)))
    ) {
      return null
    }
    const current = await captureSnapshot(session, page, parsed.args, previous?.scope)
    if (!current) {
      this.baselines.delete(key)
      return null
    }
    if (parsed.isDiff) {
      return compareSnapshots(previous?.snapshot ?? '', current.snapshot)
    }
    this.baselines.delete(key)
    this.baselines.set(key, { scope: current.scope, snapshot: current.snapshot })
    if (this.baselines.size > MAX_BASELINES) {
      const oldest = this.baselines.keys().next()
      if (!oldest.done) {
        this.baselines.delete(oldest.value)
      }
    }
    return current.payload
  }

  clear(): void {
    this.baselines.clear()
  }
}
