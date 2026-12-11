import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import {
  agentBrowserEvalCommand,
  parseAgentBrowserTabs,
  type AgentBrowserStep,
  type AgentBrowserTab,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import {
  ANY_BULLET,
  applySnapshotPasswordMaskToLines,
  collectSnapshotPasswordCandidates
} from './external-chromium-snapshot-line-mask'

const MAX_REF_CHECKS = 128
const EMPTY_REFS = new Set<string>()

// Bounded check run only when a snapshot contains a ref-less non-input bullet line (e.g. `<input type="password" role="img">`).
const HAS_FILLED_CUSTOM_ROLE_PASSWORD_SCRIPT = `(() => {
  const MAX_FRAMES = 16, MAX_NODES = 1000;
  let frames = 0, nodes = 0;
  const checkRoot = (root) => {
    if (!root) { return false; }
    const walker = (root.ownerDocument || root).createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.nextNode(); el; el = walker.nextNode()) {
      if (++nodes > MAX_NODES) { return true; }
      if (el.localName === 'input' && el.type === 'password' && typeof el.value === 'string' && el.value.length > 0 && el.getAttribute('role')) {
        return true;
      }
      if (el.shadowRoot && checkRoot(el.shadowRoot)) { return true; }
    }
    return false;
  };
  const visitWin = (win) => {
    if (++frames > MAX_FRAMES) { return true; }
    try {
      if (checkRoot(win.document?.documentElement)) { return true; }
    } catch {
      return true;
    }
    let childCount = 0;
    try { childCount = win.frames.length; } catch { return true; }
    for (let i = 0; i < childCount; i += 1) {
      if (visitWin(win.frames[i])) { return true; }
    }
    return false;
  };
  return visitWin(window);
})()`

type SnapshotMaskSession = Pick<ExternalChromiumBrowserSession, 'runSteps'>

export type ExternalChromiumSnapshotPayload =
  | string
  | { kind: string; [key: string]: unknown }
  | undefined

type SnapshotMaskOptions = {
  expectedTab?: AgentBrowserTab
  unifiedDiff?: boolean
}

function readAttrValue(result: unknown): string | null {
  if (typeof result === 'string') {
    return result.toLowerCase()
  }
  if (!isRecord(result)) {
    return null
  }
  if (result.value === null) {
    return ''
  }
  return typeof result.value === 'string' ? result.value.toLowerCase() : null
}

function tabStillMatches(
  expectedTab: AgentBrowserTab,
  step: AgentBrowserStep | undefined
): boolean {
  if (!step?.success) {
    return false
  }
  try {
    const after = parseAgentBrowserTabs(step.result).find((t) => t.tabId === expectedTab.tabId)
    return Boolean(
      after &&
      after.active === expectedTab.active &&
      after.targetId === expectedTab.targetId &&
      after.url === expectedTab.url
    )
  } catch {
    return false
  }
}

async function resolvePasswordMaskTargets(
  session: SnapshotMaskSession,
  refsToCheck: readonly string[],
  checkReflessNonInput: boolean,
  expectedTab?: AgentBrowserTab
): Promise<{
  passwordRefs: Set<string>
  unverifiedRefs: Set<string>
  maskReflessNonInput: boolean
}> {
  const passwordRefs = new Set<string>()
  const unverifiedRefs = new Set<string>()
  const batchRefs = refsToCheck.slice(0, MAX_REF_CHECKS)
  for (let i = MAX_REF_CHECKS; i < refsToCheck.length; i += 1) {
    unverifiedRefs.add(refsToCheck[i])
  }
  const commands: string[][] = batchRefs.map((ref) => ['get', 'attr', `@${ref}`, 'type'])
  const reflessStepIndex = checkReflessNonInput ? commands.length : -1
  if (checkReflessNonInput) {
    commands.push(agentBrowserEvalCommand(HAS_FILLED_CUSTOM_ROLE_PASSWORD_SCRIPT))
  }
  const tabStepIndex = expectedTab && commands.length > 0 ? commands.length : -1
  if (tabStepIndex !== -1) {
    commands.push(['tab'])
  }
  if (commands.length === 0) {
    return { passwordRefs, unverifiedRefs, maskReflessNonInput: false }
  }
  let steps: AgentBrowserStep[]
  try {
    steps = await session.runSteps(commands)
  } catch {
    for (const ref of batchRefs) {
      unverifiedRefs.add(ref)
    }
    return { passwordRefs, unverifiedRefs, maskReflessNonInput: checkReflessNonInput }
  }
  if (tabStepIndex !== -1 && expectedTab && !tabStillMatches(expectedTab, steps[tabStepIndex])) {
    for (const ref of batchRefs) {
      unverifiedRefs.add(ref)
    }
    return { passwordRefs, unverifiedRefs, maskReflessNonInput: checkReflessNonInput }
  }
  for (let i = 0; i < batchRefs.length; i += 1) {
    const step = steps[i]
    const attr = step?.success ? readAttrValue(step.result) : null
    if (attr === null) {
      unverifiedRefs.add(batchRefs[i])
    } else if (attr === 'password') {
      passwordRefs.add(batchRefs[i])
    }
  }
  const reflessStep = reflessStepIndex === -1 ? undefined : steps[reflessStepIndex]
  const reflessResult = isRecord(reflessStep?.result)
    ? reflessStep.result.result
    : reflessStep?.result
  const maskReflessNonInput =
    checkReflessNonInput && (!reflessStep?.success || reflessResult !== false)
  return { passwordRefs, unverifiedRefs, maskReflessNonInput }
}

async function maskSnapshotLines(
  session: SnapshotMaskSession | null,
  lines: readonly string[],
  options: SnapshotMaskOptions
): Promise<string[] | null> {
  if (!session) {
    return applySnapshotPasswordMaskToLines(lines, EMPTY_REFS, EMPTY_REFS, true, {
      unifiedDiff: options.unifiedDiff,
      failClosedAll: true
    })
  }
  const { hasAnyCandidate, hasReflessNonInput, refsToCheck } = collectSnapshotPasswordCandidates(
    lines,
    { unifiedDiff: options.unifiedDiff }
  )
  if (!hasAnyCandidate) {
    return null
  }
  const { passwordRefs, unverifiedRefs, maskReflessNonInput } = await resolvePasswordMaskTargets(
    session,
    refsToCheck,
    hasReflessNonInput,
    options.expectedTab
  )
  return applySnapshotPasswordMaskToLines(
    lines,
    passwordRefs,
    unverifiedRefs,
    maskReflessNonInput,
    {
      unifiedDiff: options.unifiedDiff
    }
  )
}

/** Without a verification session, masks ambiguous bullet-only values conservatively. */
export async function maskExternalChromiumSnapshotPasswords(
  session: SnapshotMaskSession | null,
  snapshot: ExternalChromiumSnapshotPayload,
  maskOpts: SnapshotMaskOptions = {}
): Promise<ExternalChromiumSnapshotPayload> {
  if (typeof snapshot === 'string') {
    if (!ANY_BULLET.test(snapshot)) {
      return snapshot
    }
    const masked = await maskSnapshotLines(session, snapshot.split('\n'), maskOpts)
    return masked ? masked.join('\n') : snapshot
  }
  if (!isRecord(snapshot)) {
    return snapshot
  }
  if (snapshot.kind === 'full' && typeof snapshot.tree === 'string') {
    if (!ANY_BULLET.test(snapshot.tree)) {
      return snapshot
    }
    const masked = await maskSnapshotLines(session, snapshot.tree.split('\n'), maskOpts)
    return masked ? { ...snapshot, tree: masked.join('\n') } : snapshot
  }
  if (
    snapshot.kind === 'delta' &&
    isRecord(snapshot.treeChange) &&
    Array.isArray(snapshot.treeChange.lines)
  ) {
    const rawLines = snapshot.treeChange.lines
    const stringLines = rawLines.filter((line): line is string => typeof line === 'string')
    if (stringLines.length !== rawLines.length || !stringLines.some((l) => ANY_BULLET.test(l))) {
      return snapshot
    }
    const masked = await maskSnapshotLines(session, stringLines, maskOpts)
    return masked
      ? { ...snapshot, treeChange: { ...snapshot.treeChange, lines: masked } }
      : snapshot
  }
  return snapshot
}

async function maskExecPayloadRecord(
  record: Record<string, unknown>
): Promise<Record<string, unknown>> {
  let next = record
  if (
    typeof record.snapshot === 'string' ||
    (isRecord(record.snapshot) && typeof record.snapshot.kind === 'string')
  ) {
    const payload: ExternalChromiumSnapshotPayload =
      typeof record.snapshot === 'string'
        ? record.snapshot
        : { ...record.snapshot, kind: String(record.snapshot.kind) }
    const masked = await maskExternalChromiumSnapshotPasswords(null, payload)
    if (masked !== payload) {
      next = { ...next, snapshot: masked }
    }
  }
  if (typeof record.diff === 'string' && ANY_BULLET.test(record.diff)) {
    const maskedDiff = await maskExternalChromiumSnapshotPasswords(null, record.diff, {
      unifiedDiff: true
    })
    if (typeof maskedDiff === 'string' && maskedDiff !== record.diff) {
      next = { ...next, diff: maskedDiff }
    }
  }
  return next
}

/** Masks password lengths in `browserExec` snapshot, diff-snapshot, and batch replies. */
export async function maskExternalChromiumExecSnapshotResult(result: unknown): Promise<unknown> {
  if (Array.isArray(result)) {
    let changed = false
    const nextSteps: unknown[] = []
    for (const step of result) {
      if (!isRecord(step) || !isRecord(step.result)) {
        nextSteps.push(step)
        continue
      }
      const maskedResult = await maskExecPayloadRecord(step.result)
      if (maskedResult !== step.result) {
        changed = true
        nextSteps.push({ ...step, result: maskedResult })
      } else {
        nextSteps.push(step)
      }
    }
    return changed ? nextSteps : result
  }
  if (isRecord(result)) {
    return maskExecPayloadRecord(result)
  }
  return result
}
