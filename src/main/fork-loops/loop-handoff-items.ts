import { posix } from 'node:path'
import {
  boundHandoffSummary,
  handoffResourceItem,
  handoffTextItem,
  type HandoffItem,
  type HandoffResourceFound,
  type HandoffResourceRef
} from '../../packages/plugin-sdk/handoff'
import {
  failedCheckOutput,
  iterationHeader,
  loopPreamble
} from '../../shared/fork-loops/loop-prompt'
import { withoutCredentials } from '../../shared/fork-loops/loop-credential-redaction'
import type { LoopHandoffConfig } from '../../shared/fork-loops/loop-handoff'
import type { CheckOutcome } from '../../shared/fork-loops/loop-types'
import { sha256Of } from './loop-artifact-store'
import type { QueueItem, SteerNote } from './loop-database'
import type { IterationContext } from './loop-driver-types'
import { loopNotesPath, readLoopNotes, type LoopWorkspaceTarget } from './loop-notes-file'
import type { ObjectiveStatus } from './loop-objective-runner'

const ARTIFACT_BYTES_LIMIT = 5 * 1024 * 1024

export type VerifiedCheck = {
  outcome: CheckOutcome | null
  /** The workspace state the check ran on. */
  input: string | null
}

export function handoffItem(
  id: string,
  kind: string,
  label: string,
  text: string,
  evidence: Partial<Pick<HandoffItem, 'appliesTo' | 'verifiedBy'>> = {}
): HandoffItem {
  return handoffTextItem({ id, kind, label, text, digest: sha256Of(text), ...evidence })
}

/** Redacted before it is cut, so a token can't lose the part that gives it away. */
function notesItem(notes: string): HandoffItem {
  return handoffItem('notes', 'summary', 'Notes', boundHandoffSummary(withoutCredentials(notes)))
}

async function artifactItem(
  workspace: LoopWorkspaceTarget | null,
  { path, digest }: NonNullable<LoopHandoffConfig['artifacts']>[number],
  index: number
): Promise<HandoffItem> {
  const item = handoffItem(`artifact-${index}`, 'artifact', path, '')
  const absolute = workspace && posix.join(workspace.workspacePath, path)
  let found: string | null = null
  let problem: string | null = 'missing'
  if (workspace && absolute) {
    try {
      const entry = await workspace.fs.stat(absolute)
      problem = entry.type !== 'file' ? 'not_a_file' : null
      problem ??= entry.size > ARTIFACT_BYTES_LIMIT ? 'too_large' : null
      if (problem === null) {
        const { content, isBinary } = await workspace.fs.readFile(absolute)
        // hosts read files as text, so the digest of anything else would not describe its bytes
        const isText = !isBinary && !content.includes('\uFFFD')
        found = isText ? sha256Of(content) : null
        problem = isText ? null : 'binary_not_checked'
      }
    } catch {
      problem = 'missing'
    }
  }
  return {
    ...item,
    digest: digest ?? found ?? item.digest,
    held: { digest: found, text: null, reference: path, problem }
  }
}

type ReadExactCopy = (ref: HandoffResourceRef) => Promise<HandoffResourceFound | null>

/** The files and exact copies a loop names for its workers, each looked at anew. */
export async function namedInputItems(
  { artifacts = [], resources = [] }: Pick<LoopHandoffConfig, 'artifacts' | 'resources'>,
  workspace: LoopWorkspaceTarget | null,
  readResource: ReadExactCopy
): Promise<HandoffItem[]> {
  return Promise.all([
    ...artifacts.map((artifact, index) => artifactItem(workspace, artifact, index)),
    ...resources.map(async (ref, index) =>
      handoffResourceItem(`resource-${index}`, ref, await readResource(ref).catch(() => null))
    )
  ])
}

/** Everything a new worker of this loop could be given; the policy decides what it does get. */
export async function gatherLoopHandoffItems(args: {
  ctx: IterationContext
  item: QueueItem | null
  config: LoopHandoffConfig
  objective: ObjectiveStatus
  check: VerifiedCheck
  readResource: ReadExactCopy
}): Promise<HandoffItem[]> {
  const { ctx, config, objective, check } = args
  const { loop, targets } = ctx
  const workspace = targets?.workspace ?? null
  const { promptSource, protectedPaths, done } = loop.config
  const body = args.item?.body ?? (promptSource.kind === 'repeat' ? promptSource.body : '')
  const failure = failedCheckOutput(check.outcome)
  const notes = workspace && (await readLoopNotes(workspace, loop.slug))
  const verified = { verifiedBy: 'host' }
  return [
    handoffItem('task', 'goal', 'Task', body),
    ...objective.goal.map((text, index) =>
      handoffItem(`objective-${index}`, 'instruction', 'Objective', text)
    ),
    ...objective.restored.map((text, index) =>
      handoffItem(`restored-${index}`, 'instruction', 'Restored files', text)
    ),
    handoffItem(
      'workspace',
      'scope',
      'Workspace',
      workspace ? `Work only in ${workspace.workspacePath}` : 'Work only in this workspace'
    ),
    ...(protectedPaths?.length
      ? [
          handoffItem(
            'protected-paths',
            'constraint',
            'Protected paths',
            `Do not change files that match: ${protectedPaths.join(', ')}`
          )
        ]
      : []),
    ...(done.check
      ? [
          handoffItem(
            'done-check',
            'test-reference',
            'Done check',
            `Done check: ${done.check.command}`
          )
        ]
      : []),
    ...(failure === null
      ? []
      : [
          handoffItem('failed-check', 'verified-failure', 'The done check failed', failure, {
            ...verified,
            appliesTo: check.input
          })
        ]),
    ...(objective.failures.length > 0
      ? [
          handoffItem(
            'failed-signals',
            'verified-failure',
            'Objective checks',
            objective.failures.join('\n'),
            { ...verified, appliesTo: objective.input }
          )
        ]
      : []),
    ...(await namedInputItems(config, workspace, args.readResource)),
    ...(notes ? [notesItem(notes)] : [])
  ]
}

/** `keepsNotes` is off when the worker must not be pointed to what earlier ones wrote. */
export function loopInstructionItems(
  ctx: IterationContext,
  options: { preamble: boolean; keepsNotes: boolean }
): HandoffItem[] {
  const { loop, targets } = ctx
  const notesPath =
    options.keepsNotes && targets ? loopNotesPath(targets.workspace, loop.slug) : null
  return [
    ...(options.preamble
      ? [handoffItem('loop', 'instruction', 'Loop', loopPreamble(notesPath))]
      : []),
    handoffItem(
      'iteration',
      'instruction',
      'Iteration',
      iterationHeader(ctx.n, loop.config.caps.maxIterations ?? null)
    ),
    ...(ctx.replyRequests ?? []).map((text, index) =>
      handoffItem(`reply-${index}`, 'instruction', 'Reply', text)
    )
  ]
}

export function steeringItems(notes: readonly SteerNote[]): HandoffItem[] {
  return notes.map((note) => handoffItem(`steer-${note.id}`, 'steering', 'User note', note.body))
}

/** `flowQueries` promises these citations in each prompt, so no policy leaves them out. */
export function codePathItems(codePaths: string | undefined): HandoffItem[] {
  return codePaths ? [handoffItem('code-paths', 'instruction', 'Code evidence', codePaths)] : []
}
