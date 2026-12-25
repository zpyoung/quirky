import { posix } from 'node:path'
import {
  boundHandoffSummary,
  handoffResourceItem,
  type HandoffItem,
  type HandoffResourceFound,
  type HandoffResourceRef
} from '../../packages/plugin-sdk/handoff'
import {
  failedCheckOutput,
  iterationHeader,
  loopPreamble
} from '../../shared/fork-loops/loop-prompt'
import {
  withoutKnownCredentials,
  withoutNamedCredentials
} from '../../shared/fork-loops/loop-credential-redaction'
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

function textItem(
  id: string,
  kind: string,
  label: string,
  text: string,
  evidence: Partial<Pick<HandoffItem, 'appliesTo' | 'verifiedBy'>> = {}
): HandoffItem {
  const digest = sha256Of(text)
  return {
    id,
    kind,
    label,
    audience: 'worker',
    required: false,
    digest,
    appliesTo: null,
    verifiedBy: null,
    source: null,
    grant: 'not-needed',
    held: { digest, text, reference: null, problem: null },
    ...evidence
  }
}

/** Redacted before it is cut, so a token can't lose the part that gives it away. */
function notesItem(notes: string): HandoffItem {
  const redacted = withoutNamedCredentials(withoutKnownCredentials(notes))
  return textItem('notes', 'summary', 'Notes', boundHandoffSummary(redacted))
}

async function artifactItem(
  workspace: LoopWorkspaceTarget | null,
  { path, digest }: NonNullable<LoopHandoffConfig['artifacts']>[number],
  index: number
): Promise<HandoffItem> {
  const item = textItem(`artifact-${index}`, 'artifact', path, '')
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

/** Everything a new worker of this loop could be given; the policy decides what it does get. */
export async function gatherLoopHandoffItems(args: {
  ctx: IterationContext
  item: QueueItem | null
  config: LoopHandoffConfig
  objective: ObjectiveStatus
  check: VerifiedCheck
  readResource(ref: HandoffResourceRef): Promise<HandoffResourceFound | null>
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
    textItem('task', 'goal', 'Task', body),
    ...objective.goal.map((text, index) =>
      textItem(`objective-${index}`, 'instruction', 'Objective', text)
    ),
    ...objective.restored.map((text, index) =>
      textItem(`restored-${index}`, 'instruction', 'Restored files', text)
    ),
    textItem(
      'workspace',
      'scope',
      'Workspace',
      workspace ? `Work only in ${workspace.workspacePath}` : 'Work only in this workspace'
    ),
    ...(protectedPaths?.length
      ? [
          textItem(
            'protected-paths',
            'constraint',
            'Protected paths',
            `Do not change files that match: ${protectedPaths.join(', ')}`
          )
        ]
      : []),
    ...(done.check
      ? [
          textItem(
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
          textItem('failed-check', 'verified-failure', 'The done check failed', failure, {
            ...verified,
            appliesTo: check.input
          })
        ]),
    ...(objective.failures.length > 0
      ? [
          textItem(
            'failed-signals',
            'verified-failure',
            'Objective checks',
            objective.failures.join('\n'),
            { ...verified, appliesTo: objective.input }
          )
        ]
      : []),
    ...(await Promise.all(
      (config.artifacts ?? []).map((artifact, index) => artifactItem(workspace, artifact, index))
    )),
    ...(await Promise.all(
      (config.resources ?? []).map(async (ref, index) =>
        handoffResourceItem(
          `resource-${index}`,
          ref,
          await args.readResource(ref).catch(() => null)
        )
      )
    )),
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
    ...(options.preamble ? [textItem('loop', 'instruction', 'Loop', loopPreamble(notesPath))] : []),
    textItem(
      'iteration',
      'instruction',
      'Iteration',
      iterationHeader(ctx.n, loop.config.caps.maxIterations ?? null)
    ),
    ...(ctx.replyRequests ?? []).map((text, index) =>
      textItem(`reply-${index}`, 'instruction', 'Reply', text)
    )
  ]
}

export function steeringItems(notes: readonly SteerNote[]): HandoffItem[] {
  return notes.map((note) => textItem(`steer-${note.id}`, 'steering', 'User note', note.body))
}

/** `flowQueries` promises these citations in each prompt, so no policy leaves them out. */
export function codePathItems(codePaths: string | undefined): HandoffItem[] {
  return codePaths ? [textItem('code-paths', 'instruction', 'Code evidence', codePaths)] : []
}
