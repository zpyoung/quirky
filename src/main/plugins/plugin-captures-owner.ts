import { join } from 'node:path'
import {
  captureOrigin,
  type CaptureWindowTarget,
  type ChatPart
} from '../../shared/plugins/capture-draft'
import { currentLocalArtifact } from '../ipc/local-artifact-directory'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { CapturesPort } from './plugin-captures'
import { pluginSessionRuntime } from './plugin-session-runtime'
import { rawWorkspaceId } from './plugin-session-workspaces'
import { sealedHandles } from './sealed-handle'

async function hasPart(sessionId: string, part: ChatPart): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (part.kind === 'message') {
    return !!(await host?.readItemBody(sessionId, part.id))
  }
  // It throws once its plugin was turned off, and its cards are gone then too.
  const active = await host?.workflows.engine.read(sessionId).catch(() => null)
  const { id, view } = active?.record ?? {}
  return [...(view?.rail ?? []), ...(view?.blocks ?? [])].some(
    (block) => `${id}:${block.id}` === part.id
  )
}

/** Reads what a capture came from on this Mac, and shows it again in the app's window. */
export function capturesOwner(
  runtime: QuirkyRuntimeService,
  profileDirectory: string,
  shell: {
    showInWindow: (target: CaptureWindowTarget) => boolean
    showInFinder: (path: string) => void
  }
): CapturesPort {
  const sessions = pluginSessionRuntime(runtime)
  const artifacts = join(profileDirectory, 'artifacts')
  return {
    handles: sealedHandles(
      join(profileDirectory, 'capture-source-key'),
      'capture-source',
      captureOrigin
    ),
    async chatWorkspace(sessionId, part) {
      const chat = (await sessions.chats()).find((entry) => entry.sessionId === sessionId)
      if (!chat || (part && !(await hasPart(sessionId, part)))) {
        return null
      }
      return chat.workspaceId.startsWith('folder:')
        ? chat.workspaceId
        : `worktree:${rawWorkspaceId(chat.workspaceId)}`
    },
    async artifact(entry, revision) {
      const { artifact } = (await currentLocalArtifact(artifacts, entry)) ?? {}
      if (!artifact) {
        return { state: 'missing' }
      }
      return artifact.revision === revision
        ? { state: 'available', expiresAt: artifact.expiresAt }
        : { state: 'changed' }
    },
    async show(target) {
      if (target.kind !== 'artifact') {
        return shell.showInWindow(target)
      }
      const found = await currentLocalArtifact(artifacts, target.entry)
      if (found) {
        shell.showInFinder(found.path)
      }
      return !!found
    }
  }
}
