import {
  ISSUE_ATTACHMENT_CHUNK_BYTES,
  ISSUE_ATTACHMENT_MAX_BYTES,
  ISSUE_ATTACHMENT_MAX_PER_ISSUE,
  ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY,
  readIssueAttachmentBytes,
  type IssueAttachment,
  type IssueAttachmentChunk
} from '../../../shared/issues/issue-attachments'
import type { IssueCreateResult, IssueMutationResult } from '../../../shared/issues/issue-types'
import {
  ISSUES_ATTACHMENT_RPC_METHOD,
  ISSUES_RPC_METHOD,
  type IssueCreateInput,
  type IssueRef,
  type IssueTarget
} from '../../../shared/rpc-contract/issues-params'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import type { RuntimeStatus } from '../../../shared/runtime-session-contracts'
import { captureRuntimeEnvironmentRequestRevision } from './runtime-environment-revision'
import { bytesToBase64 } from './runtime-paged-file-read'
import { callRuntimeRpc } from './runtime-rpc-client'

type AttachmentCall = <T>(method: string, params: unknown, signal?: AbortSignal) => Promise<T>

async function pinnedAttachmentCall(
  client: RuntimeClientTarget,
  signal: AbortSignal
): Promise<AttachmentCall> {
  if (client.kind === 'local') {
    return (method, params, requestSignal) =>
      callRuntimeRpc(client, method, params, { signal: requestSignal })
  }
  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    client.environmentId
  )
  const status = await callRuntimeRpc<RuntimeStatus>(client, 'status.get', undefined, {
    expectedEnvironmentPairingRevision,
    signal
  })
  if (!status.capabilities?.includes(ISSUES_ATTACHMENTS_RUNTIME_CAPABILITY)) {
    throw new Error('This host needs an update to use issue attachments.')
  }
  return (method, params, requestSignal) =>
    callRuntimeRpc(client, method, params, {
      expectedEnvironmentPairingRevision,
      expectedEnvironmentRuntimeId: status.runtimeId,
      signal: requestSignal
    })
}

async function withUploadedFiles<T>(
  client: RuntimeClientTarget,
  target: IssueTarget,
  files: readonly File[],
  signal: AbortSignal,
  commit: (
    send: AttachmentCall,
    attachmentIds: string[]
  ) => Promise<{ result: T; attached: boolean }>
): Promise<T> {
  const send = await pinnedAttachmentCall(client, signal)
  const attachmentIds: string[] = []
  let attached = false
  try {
    for (const file of files) {
      const attachment = await send<IssueAttachment>(
        ISSUES_ATTACHMENT_RPC_METHOD.start,
        {
          target,
          name: file.name,
          byteLength: file.size
        },
        signal
      )
      attachmentIds.push(attachment.id)
      for (let offset = 0; offset < file.size; offset += ISSUE_ATTACHMENT_CHUNK_BYTES) {
        signal.throwIfAborted()
        const chunk = new Uint8Array(
          await file.slice(offset, offset + ISSUE_ATTACHMENT_CHUNK_BYTES).arrayBuffer()
        )
        await send(
          ISSUES_ATTACHMENT_RPC_METHOD.append,
          { attachmentId: attachment.id, offset, contentBase64: bytesToBase64(chunk) },
          signal
        )
      }
    }
    const outcome = await commit(send, attachmentIds)
    attached = outcome.attached
    return outcome.result
  } finally {
    if (!attached) {
      for (const attachmentId of attachmentIds) {
        void send(ISSUES_ATTACHMENT_RPC_METHOD.abort, { attachmentId }).catch(() => undefined)
      }
    }
  }
}

export function createIssueWithFiles(
  client: RuntimeClientTarget,
  input: IssueCreateInput,
  files: readonly File[],
  signal: AbortSignal
): Promise<IssueCreateResult> {
  return withUploadedFiles(client, input.target, files, signal, async (send, attachmentIds) => {
    const result = await send<IssueCreateResult>(
      ISSUES_RPC_METHOD.create,
      { ...input, attachmentIds },
      signal
    )
    return { result, attached: result.kind === 'created' }
  })
}

export function addFilesToIssue(
  client: RuntimeClientTarget,
  target: IssueTarget,
  id: string,
  files: readonly File[],
  signal: AbortSignal
): Promise<IssueMutationResult> {
  return withUploadedFiles(client, target, files, signal, async (send, attachmentIds) => ({
    result: await send<IssueMutationResult>(
      ISSUES_ATTACHMENT_RPC_METHOD.commit,
      { target, id, attachmentIds },
      signal
    ),
    attached: true
  }))
}

export function removeFileFromIssue(
  client: RuntimeClientTarget,
  ref: IssueRef,
  attachmentId: string,
  signal: AbortSignal
): Promise<IssueMutationResult> {
  return callRuntimeRpc(
    client,
    ISSUES_ATTACHMENT_RPC_METHOD.remove,
    { ...ref, attachmentId },
    { signal }
  )
}

export async function readIssueFile(
  client: RuntimeClientTarget,
  ref: IssueRef,
  attachment: IssueAttachment,
  mime: string,
  signal: AbortSignal
): Promise<Blob> {
  const send = await pinnedAttachmentCall(client, signal)
  const bytes = await readIssueAttachmentBytes(attachment.byteLength, (offset) =>
    send<IssueAttachmentChunk>(
      ISSUES_ATTACHMENT_RPC_METHOD.read,
      { ...ref, attachmentId: attachment.id, offset },
      signal
    )
  )
  return new Blob([bytes], { type: mime })
}

export function issueFileSelectionError(
  files: readonly File[],
  totalCount: number
): 'count' | 'size' | null {
  if (totalCount > ISSUE_ATTACHMENT_MAX_PER_ISSUE) {
    return 'count'
  }
  return files.some((file) => file.size > ISSUE_ATTACHMENT_MAX_BYTES) ? 'size' : null
}
