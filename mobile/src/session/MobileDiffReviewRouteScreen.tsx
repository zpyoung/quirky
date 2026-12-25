import { useCallback } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { MobileDiffReviewScreenView } from '../components/MobileDiffReviewScreenView'
import { firstReviewParam, normalizeReviewFilterParam } from './mobile-diff-review-screen-model'
import {
  normalizeReviewAreaParam,
  type MobileDiffReviewInitialTarget
} from './mobile-diff-review-positioning'
import { useMobileDiffReviewController } from './use-mobile-diff-review-controller'
import { useForceReconnect } from '../transport/host-client-hooks'
import { useWorkspaceClient } from '../transport/use-workspace-client'
import { useHostProtocolGates } from '../components/host-protocol-gates-context'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { normalizePRHeadSha } from '../../../src/shared/github/pull-request-head-sha'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import type { MobileDiffReviewQueueFilter } from './mobile-diff-review-queue'

/**
 * The review screen as a component rather than a route module: the page's route file mounts it, and
 * the native route file, which mounts the shell, cannot be imported by the page. It reads its own
 * params.
 */
export function MobileDiffReviewRouteScreen() {
  const params = useLocalSearchParams<{
    hostId?: string | string[]
    worktreeId?: string | string[]
    name?: string | string[]
    scope?: string | string[]
    file?: string | string[]
    area?: string | string[]
    commit?: string | string[]
    line?: string | string[]
  }>()
  const hostId = firstReviewParam(params.hostId)
  const worktreeId = firstReviewParam(params.worktreeId)
  const name = firstReviewParam(params.name)
  const initialFilter = normalizeReviewFilterParam(firstReviewParam(params.scope))
  const initialFile = firstReviewParam(params.file)
  const initialArea = normalizeReviewAreaParam(firstReviewParam(params.area))
  const commitOid = normalizePRHeadSha(firstReviewParam(params.commit))
  const line = Number(firstReviewParam(params.line))
  const executionHost = useWorkspaceExecutionHost()
  const initialLine = Number.isSafeInteger(line) && line > 0 ? line : undefined
  const initialTarget =
    initialFile && initialArea ? { filePath: initialFile, area: initialArea } : null
  const source = JSON.stringify([
    hostId,
    executionHost,
    worktreeId,
    commitOid,
    initialFile,
    initialArea,
    initialFilter,
    initialLine
  ])
  return (
    <MobileTargetDiffReview
      key={source}
      hostId={hostId}
      worktreeId={worktreeId}
      name={name}
      initialFilter={initialFilter}
      initialTarget={initialTarget}
      commitOid={commitOid}
      initialLine={initialLine}
    />
  )
}

function MobileTargetDiffReview({
  hostId,
  worktreeId,
  name,
  initialFilter,
  initialTarget,
  commitOid,
  initialLine
}: {
  hostId: string
  worktreeId: string
  name: string
  initialFilter: MobileDiffReviewQueueFilter
  initialTarget: MobileDiffReviewInitialTarget | null
  commitOid?: string
  initialLine?: number
}) {
  // Not `useRouter`: inside the shell's page the session screen is native, so that replace has to
  // be handed back to the app rather than posted into a document that does not render it.
  const router = useWorkspaceRouteHandoff()
  const { client, state: connState } = useWorkspaceClient(hostId)
  const forceReconnect = useForceReconnect()

  const openSession = useCallback(() => {
    const query = name ? `?${new URLSearchParams({ name }).toString()}` : ''
    router.replace(
      `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}${query}`
    )
  }, [hostId, name, router, worktreeId])

  const { hostCapabilities, statusPending, statusReadable } = useHostProtocolGates()
  const controller = useMobileDiffReviewController({
    client,
    connState,
    hostCapabilities,
    hostStatusPending: statusPending,
    hostStatusReadable: statusReadable,
    hostId,
    worktreeId,
    name,
    initialFilter,
    initialTarget,
    commitOid,
    initialLine,
    onOpenSession: openSession,
    onReconnect: forceReconnect
  })

  return (
    <MobileDiffReviewScreenView
      hostId={hostId}
      controller={controller}
      onBack={() => router.back()}
    />
  )
}
