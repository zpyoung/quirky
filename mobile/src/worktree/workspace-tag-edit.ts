import type { ExecutionHostId } from '../../../src/shared/execution-host'
import { isRecoverableRemoteRuntimeConnectionError } from '../../../src/shared/remote-runtime-client-error-classification'
import {
  TAG_NAME_MAX,
  normalizeTagName,
  type WorktreeTagColor
} from '../../../src/shared/worktree-tags/worktree-tag-types'
import { scopeRpcClientToExecutionHost } from '../transport/execution-host-scoped-rpc-client'
import type { RpcClient } from '../transport/rpc-client'
import { RpcIncompatibleReplyError } from '../transport/rpc-incompatible-reply-error'
import type { RpcFailure } from '../transport/types'
import {
  folderWorkspaceTagsWrite,
  hostTagCreate,
  hostTagRecolor,
  worktreeTagsWrite
} from './workspace-tag-operations'

/** A paired server; undefined is the paired computer itself. */
export type TagHost = ExecutionHostId | undefined

type AssignTagEdit = {
  kind: 'assign'
  host: TagHost
  /** The list row the change shows on. */
  rowIdentity: string
  target: { worktreeId: string } | { folderWorkspaceId: string }
  name: string
  assigned: boolean
  /** The color to create the tag with on a host that lacks it; without one the host makes it grey. */
  createColor?: WorktreeTagColor
}

type RecolorTagEdit = {
  kind: 'recolor'
  host: TagHost
  name: string
  color: WorktreeTagColor | null
}

/** One wanted value, so sending it again after a lost reply is safe. */
export type TagEdit = AssignTagEdit | RecolorTagEdit

export type TagEditOutcome =
  /** `tags` is what the workspace now holds, after an assignment. */
  | { kind: 'settled'; tags?: readonly string[] }
  | { kind: 'refused'; message: string }
  /** The host was not reached; the edit still stands. */
  | { kind: 'waiting' }

const UNSUPPORTED_MESSAGE = 'This host doesn’t take tag edits from a phone. Edit tags on desktop.'
const WORKSPACE_GONE_MESSAGE = 'That workspace is no longer on its host.'
const NOT_TAKEN_MESSAGE = 'The host didn’t take that tag change.'

function refusal(error: RpcFailure['error']): TagEditOutcome {
  if (isRecoverableRemoteRuntimeConnectionError(error)) {
    return { kind: 'waiting' }
  }
  switch (error.code) {
    case 'forbidden':
    case 'method_not_found':
      return { kind: 'refused', message: UNSUPPORTED_MESSAGE }
    case 'invalid_tag_name':
      return { kind: 'refused', message: `Tag names need 1 to ${TAG_NAME_MAX} characters.` }
    case 'selector_not_found':
      return { kind: 'refused', message: WORKSPACE_GONE_MESSAGE }
    default:
      return { kind: 'refused', message: error.message || NOT_TAKEN_MESSAGE }
  }
}

async function sendRecolor(client: RpcClient, edit: RecolorTagEdit): Promise<TagEditOutcome> {
  const reply = await hostTagRecolor.request(
    client,
    { name: edit.name, color: edit.color },
    { failWhenDisconnected: true }
  )
  // A tag deleted on another device has no color left to change.
  return reply.ok || reply.error.code === 'tag_not_found'
    ? { kind: 'settled' }
    : refusal(reply.error)
}

async function sendAssign(client: RpcClient, edit: AssignTagEdit): Promise<TagEditOutcome> {
  if (edit.assigned && edit.createColor) {
    const created = await hostTagCreate.request(
      client,
      { name: edit.name, color: edit.createColor },
      { failWhenDisconnected: true }
    )
    if (!created.ok && created.error.code !== 'tag_exists') {
      return refusal(created.error)
    }
  }
  const change = edit.assigned ? { addTags: [edit.name] } : { removeTags: [edit.name] }
  let tags: readonly string[] | undefined
  if ('worktreeId' in edit.target) {
    const reply = await worktreeTagsWrite.request(
      client,
      { worktree: `id:${edit.target.worktreeId}`, ...change },
      { failWhenDisconnected: true }
    )
    if (!reply.ok) {
      return refusal(reply.error)
    }
    tags = worktreeTagsWrite.interpret(reply).worktree.tags
  } else {
    const reply = await folderWorkspaceTagsWrite.request(
      client,
      { folderWorkspaceId: edit.target.folderWorkspaceId, updates: change },
      { failWhenDisconnected: true }
    )
    if (!reply.ok) {
      return refusal(reply.error)
    }
    const { folderWorkspace } = folderWorkspaceTagsWrite.interpret(reply)
    if (!folderWorkspace) {
      return { kind: 'refused', message: WORKSPACE_GONE_MESSAGE }
    }
    // A host leaves `tags` out of a folder workspace that holds none.
    tags = folderWorkspace.tags ?? []
  }
  const key = normalizeTagName(edit.name)
  // An older host answers the call and ignores the tags in it.
  return tags && tags.some((name) => normalizeTagName(name) === key) === edit.assigned
    ? { kind: 'settled', tags }
    : { kind: 'refused', message: NOT_TAKEN_MESSAGE }
}

/** Sends one edit to the host that owns the tag or workspace. */
export async function sendTagEdit(client: RpcClient, edit: TagEdit): Promise<TagEditOutcome> {
  const owner = edit.host ? scopeRpcClientToExecutionHost(client, edit.host) : client
  try {
    return await (edit.kind === 'assign' ? sendAssign(owner, edit) : sendRecolor(owner, edit))
  } catch (error) {
    // An unreadable reply reads the same next time; any other rejection never got an answer.
    return error instanceof RpcIncompatibleReplyError
      ? { kind: 'refused', message: error.message }
      : { kind: 'waiting' }
  }
}
