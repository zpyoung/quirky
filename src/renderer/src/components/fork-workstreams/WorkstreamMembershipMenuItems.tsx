import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { CircleX, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import {
  selectActiveOneOffByWorkspace,
  selectListedWorkstreams
} from '@/fork-workstreams/one-off-run-selectors'
import { selectWorkstreamIdForWorkspace } from '@/fork-workstreams/workstream-selectors'
import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { WorkspaceKey } from '../../../../shared/folder-workspace-types'
import type { Member, Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import type { WorkstreamsBridge } from '../../../../shared/fork-workstreams/workstreams-bridge-contract'

type CurrentMembership = { workstream: Workstream; ownership: Member['ownership'] }

type WorkstreamMembership = {
  workstreams: readonly Workstream[]
  current: CurrentMembership | null
  /** A workstream's home workspace is claimed by it but is neither attachable nor detachable. */
  isHome: boolean
  attach: (workstreamId: string) => void
  detach: () => void
  requestDetach: () => void
}

const MembershipContext = createContext<WorkstreamMembership | null>(null)

/** The bridge when this runtime can attach and detach members, else null (older runtime). */
function getMembershipBridge(): WorkstreamsBridge | null {
  const bridge = getWorkstreamsBridge()
  return bridge &&
    typeof bridge.attachMember === 'function' &&
    typeof bridge.detachMember === 'function'
    ? bridge
    : null
}

function readErrorReason(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) {
    return null
  }
  const data: unknown = Reflect.get(error, 'data')
  if (typeof data !== 'object' || data === null) {
    return null
  }
  const reason: unknown = Reflect.get(data, 'reason')
  return typeof reason === 'string' ? reason : null
}

function reportMembershipFailure(title: string, error: unknown): void {
  const reason = readErrorReason(error)
  const description =
    reason === 'workspace_in_other_workstream'
      ? translate(
          'components.fork-workstreams.sidebar.errorInOtherWorkstream',
          'This workspace already belongs to another workstream.'
        )
      : reason === 'workstream_archived'
        ? translate(
            'components.fork-workstreams.sidebar.errorArchived',
            'This workstream is archived.'
          )
        : error instanceof Error
          ? error.message
          : undefined
  toast.error(title, { description })
}

function WorkstreamMembershipProvider({
  bridge,
  workspaceKey,
  hostId,
  children
}: {
  bridge: WorkstreamsBridge
  workspaceKey: WorkspaceKey
  hostId: string
  children: React.ReactNode
}): React.JSX.Element {
  const workstreams = useAppStore(selectListedWorkstreams)
  const claimingId = useAppStore((s) => selectWorkstreamIdForWorkspace(s, hostId, workspaceKey))
  const hasActiveOneOff = useAppStore(
    (s) => selectActiveOneOffByWorkspace(s, hostId, workspaceKey) !== undefined
  )
  const [confirmOpen, setConfirmOpen] = useState(false)

  const claiming = claimingId ? workstreams.find((entry) => entry.id === claimingId) : undefined
  const member = claiming?.members.find(
    (entry) => entry.workspaceKey === workspaceKey && entry.hostId === hostId
  )
  const current = useMemo<CurrentMembership | null>(
    () => (claiming && member ? { workstream: claiming, ownership: member.ownership } : null),
    [claiming, member]
  )
  const isHome = hasActiveOneOff || (claimingId !== null && !current)

  const attach = useCallback(
    (workstreamId: string) => {
      bridge.attachMember({ id: workstreamId, hostId, workspaceKey }).catch((error: unknown) => {
        reportMembershipFailure(
          translate(
            'components.fork-workstreams.sidebar.attachFailed',
            'Could not add to workstream'
          ),
          error
        )
      })
    },
    [bridge, hostId, workspaceKey]
  )

  const detach = useCallback(() => {
    if (!current) {
      return
    }
    bridge
      .detachMember({ id: current.workstream.id, hostId, workspaceKey })
      .catch((error: unknown) => {
        reportMembershipFailure(
          translate(
            'components.fork-workstreams.sidebar.detachFailed',
            'Could not remove from workstream'
          ),
          error
        )
      })
  }, [bridge, current, hostId, workspaceKey])

  const requestDetach = useCallback(() => {
    if (current?.ownership === 'owned') {
      setConfirmOpen(true)
      return
    }
    detach()
  }, [current, detach])

  const value = useMemo<WorkstreamMembership>(
    () => ({ workstreams, current, isHome, attach, detach, requestDetach }),
    [workstreams, current, isHome, attach, detach, requestDetach]
  )

  return (
    <MembershipContext.Provider value={value}>
      {children}
      {current ? (
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent className="sm:max-w-[420px]">
            <DialogHeader>
              <DialogTitle>
                {translate(
                  'components.fork-workstreams.sidebar.detachConfirmTitle',
                  'Remove from {{name}}?',
                  { name: current.workstream.name }
                )}
              </DialogTitle>
              <DialogDescription>
                {translate(
                  'components.fork-workstreams.sidebar.detachConfirmDescription',
                  'The worktree is kept, but this workstream no longer manages it. Its branch and files stay as they are.'
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setConfirmOpen(false)}>
                {translate('components.fork-workstreams.sidebar.detachCancel', 'Cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  setConfirmOpen(false)
                  detach()
                }}
              >
                {translate(
                  'components.fork-workstreams.sidebar.removeFromWorkstreamGeneric',
                  'Remove from workstream'
                )}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </MembershipContext.Provider>
  )
}

/**
 * Scopes workstream membership for one workspace around a menu. Without a bridge that can
 * attach and detach it renders `children` alone, so the menu items inside render nothing.
 */
export function WorkstreamMembershipScope({
  workspaceKey,
  hostId = LOCAL_EXECUTION_HOST_ID,
  children
}: {
  workspaceKey: WorkspaceKey
  hostId?: string
  children: React.ReactNode
}): React.JSX.Element {
  const bridge = getMembershipBridge()
  if (!bridge) {
    return <>{children}</>
  }
  return (
    <WorkstreamMembershipProvider bridge={bridge} workspaceKey={workspaceKey} hostId={hostId}>
      {children}
    </WorkstreamMembershipProvider>
  )
}

/** Dropdown items: "Add to workstream" for a free workspace, "Remove from <name>" for a member. */
export function WorkstreamMembershipMenuItems({
  disabled
}: {
  disabled?: boolean
}): React.JSX.Element | null {
  const membership = useContext(MembershipContext)
  if (!membership || membership.isHome) {
    return null
  }
  const { current, workstreams } = membership
  if (current) {
    return (
      <>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={membership.requestDetach} disabled={disabled}>
          <CircleX className="size-3.5" />
          {translate(
            'components.fork-workstreams.sidebar.removeFromWorkstream',
            'Remove from {{name}}',
            { name: current.workstream.name }
          )}
        </DropdownMenuItem>
      </>
    )
  }
  if (workstreams.length === 0) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabled}>
          <Workflow className="size-3.5" />
          {translate('components.fork-workstreams.sidebar.addToWorkstream', 'Add to workstream')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {workstreams.map((workstream) => (
            <DropdownMenuItem key={workstream.id} onSelect={() => membership.attach(workstream.id)}>
              <span className="max-w-48 truncate">{workstream.name}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}

function WorkstreamMemberContextMenuBody({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  const membership = useContext(MembershipContext)
  if (!membership?.current) {
    return <>{children}</>
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onSelect={membership.requestDetach}>
          <CircleX className="size-3.5" />
          {translate(
            'components.fork-workstreams.sidebar.removeFromWorkstreamGeneric',
            'Remove from workstream'
          )}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** Right-click menu for a member row in the sidebar; passes `children` through when unavailable. */
export function WorkstreamMemberContextMenu({
  workspaceKey,
  hostId,
  children
}: {
  workspaceKey: WorkspaceKey
  hostId: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <WorkstreamMembershipScope workspaceKey={workspaceKey} hostId={hostId}>
      <WorkstreamMemberContextMenuBody>{children}</WorkstreamMemberContextMenuBody>
    </WorkstreamMembershipScope>
  )
}
