import { toast } from 'sonner'
import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { usePluginPanelDialogStore } from '@/store/plugin-panel-dialog'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { i18n, translate } from '@/i18n/i18n'
import { problemWords } from '@/components/chat/context/chat-context-words'
import type {
  PanelAgentSessions,
  PanelCaptures
} from '@/components/right-sidebar/plugin-panel-bridge-host'
import type { PluginHostListEntry } from '../../../preload/api-types'
import { CAPTURE_LIMITS, type CaptureOffer } from '../../../shared/plugins/capture-draft'
import { agentSessionOpenParams } from '../../../shared/plugins/project-activity'
import { localWorkspaceProject } from './local-workspace-project'

/** A plugin the user can save what they picked to. */
export type CaptureReviewer = {
  pluginKey: string
  tabKey: string
  title: string
  projectScopes: readonly string[]
  recordsFrom: readonly string[]
}

export function captureReviewers(
  plugins: readonly PluginHostListEntry[],
  language: string
): CaptureReviewer[] {
  return plugins.flatMap((plugin) => {
    const review = plugin.captureReview
    const panel = plugin.panels.find(({ id }) => id === review?.panel)
    if (
      !review ||
      !panel ||
      !plugin.generation ||
      plugin.needsReconsent ||
      !['idle', 'running', 'restarting'].includes(plugin.status) ||
      !plugin.projectScopes?.length
    ) {
      return []
    }
    const translated = Object.entries(review.translations ?? {}).find(
      ([lang]) => lang === language.split('-')[0]
    )
    return {
      pluginKey: plugin.pluginKey,
      tabKey: panel.tabKey,
      title: translated?.[1] ?? review.title,
      projectScopes: plugin.projectScopes,
      recordsFrom: review.recordsFrom
    }
  })
}

const NONE: CaptureReviewer[] = []

/** Reviewers for something in a workspace of this Mac, whose project they must be able to use. */
export function useWorkspaceCaptureReviewers(
  workspace: string | null | undefined
): CaptureReviewer[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const projectKey = useAppStore((state) =>
    workspace ? localWorkspaceProject(state, workspace)?.projectKey : undefined
  )
  const { language } = i18n
  return useMemo(
    () =>
      projectKey === undefined
        ? NONE
        : captureReviewers(plugins, language).filter(({ projectScopes }) =>
            projectScopes.includes(projectKey)
          ),
    [language, plugins, projectKey]
  )
}

/** Reviewers for something that belongs to no project, such as a web page. */
export function useCaptureReviewers(): CaptureReviewer[] {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const { language } = i18n
  return useMemo(() => captureReviewers(plugins, language), [language, plugins])
}

let offering = false

/** Only one capture is held at a time, so an open review is never replaced by another one. */
async function openReview(
  { pluginKey, tabKey, title }: CaptureReviewer,
  offer: () => Promise<{ captureId: string }> | undefined
): Promise<void> {
  const dialog = usePluginPanelDialogStore
  if (offering || dialog.getState().request) {
    throw new Error('review_open')
  }
  offering = true
  try {
    const held = await offer()
    if (!held) {
      throw new Error('unsupported_contract')
    }
    const { captureId } = held
    if (!dialog.getState().open({ pluginKey, tabKey, title, captureId })) {
      await window.api.plugins.discardCapture?.(captureId)
      throw new Error('review_open')
    }
  } finally {
    offering = false
  }
}

/** Opens the review of what the user picked. Call it from their own action only. */
export function offerCapture(reviewer: CaptureReviewer, chosen: CaptureOffer): void {
  const { pluginKey } = reviewer
  const offer = {
    ...chosen,
    title: chosen.title.slice(0, CAPTURE_LIMITS.offeredText),
    text: chosen.text?.slice(0, CAPTURE_LIMITS.offeredText)
  }
  openReview(reviewer, () => window.api.plugins.offerCapture?.({ pluginKey, offer })).catch(
    (error: unknown) =>
      toast.error(
        // Electron wraps the message, so it is matched inside.
        String(error).includes('credentials_refused')
          ? problemWords('looks-like-credential')
          : translate(
              'plugins.capture.offerFailed',
              "Couldn't open this to save it. It may be gone, or its project may not be shared with the plugin."
            )
      )
  )
}

/** The workspace an offer names, in the form plugins use. */
export const captureWorkspaceId = (workspace: string): string | undefined =>
  localWorkspaceProject(useAppStore.getState(), workspace)?.workspaceId

/** Lets a plugin's panel offer its own records. The host checks the record's plugin again. */
export function panelCaptures(pluginKey: string, sessionToken: string): PanelCaptures {
  const reviewer = () =>
    captureReviewers(usePluginPanelsStore.getState().plugins, i18n.language).find(
      ({ recordsFrom }) => recordsFrom.includes(pluginKey)
    )
  return {
    destination() {
      const found = reviewer()
      return found ? { title: found.title } : null
    },
    async offer(offer) {
      const found = reviewer()
      // A click inside the panel's frame counts here too, and a script alone does not.
      if (!found || !navigator.userActivation.isActive) {
        throw new Error('scope_denied')
      }
      await openReview(found, () =>
        window.api.plugins.offerPanelCapture?.({ pluginKey: found.pluginKey, sessionToken, offer })
      )
    }
  }
}

/** Lets a plugin's panel open one of its granted project's sessions here. The host checks the grant and the session again. */
export function panelAgentSessions(pluginKey: string, sessionToken: string): PanelAgentSessions {
  return {
    async open(target) {
      const parsed = agentSessionOpenParams.safeParse(target)
      // A click inside the panel's frame counts here too, and a script alone does not.
      if (!parsed.success || !navigator.userActivation.isActive) {
        return false
      }
      const { projectKey, sessionId } = parsed.data
      const plugin = usePluginPanelsStore
        .getState()
        .plugins.find((entry) => entry.pluginKey === pluginKey)
      if (!plugin || plugin.needsReconsent || !plugin.projectScopes?.includes(projectKey)) {
        return false
      }
      try {
        return (
          (await window.api.plugins.openPanelAgentSession?.({
            pluginKey,
            sessionToken,
            projectKey,
            sessionId
          })) === true
        )
      } catch {
        return false
      }
    }
  }
}
