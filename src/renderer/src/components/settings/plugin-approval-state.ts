import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { usePluginApprovalRequest, type PluginApprovalTarget } from './plugin-approval-request'

export function isSamePluginApproval(
  row: PluginApprovalRow,
  target: PluginApprovalTarget
): boolean {
  return (
    row.pluginKey === target.pluginKey &&
    row.subject.kind === target.subject.kind &&
    row.subject.id === target.subject.id
  )
}

/** The host's approval rows and the one under review. Rows reload whenever the plugin list does,
 *  and again before a review opens. */
export function usePluginApprovals(
  active: boolean,
  plugins: readonly PluginHostListEntry[],
  consentOpen = false
) {
  const [rows, setRows] = useState<PluginApprovalRow[]>([])
  const [loadFailed, setLoadFailed] = useState(false)
  const [opening, setOpening] = useState(false)
  const [review, setReview] = useState<{ row: PluginApprovalRow; opened: number } | null>(null)
  const loadRef = useRef(0)
  const openRef = useRef(0)
  const request = usePluginApprovalRequest((state) => state.request)

  const reload = useCallback(async (): Promise<PluginApprovalRow[] | null> => {
    const requestId = ++loadRef.current
    try {
      const next = await window.api.plugins.approvals()
      if (requestId === loadRef.current) {
        setRows(next)
        setLoadFailed(false)
      }
      return next
    } catch (cause) {
      console.warn('[plugins] failed to load approvals:', cause)
      if (requestId === loadRef.current) {
        setLoadFailed(true)
      }
      return null
    }
  }, [])

  const show = useCallback(
    async (matches: (row: PluginApprovalRow) => boolean): Promise<void> => {
      const opened = ++openRef.current
      setOpening(true)
      const row = (await reload())?.find(matches)
      if (opened === openRef.current) {
        setOpening(false)
        if (row) {
          setReview({ row, opened })
        }
      }
    },
    [reload]
  )

  const open = useCallback(
    (target: PluginApprovalTarget) => void show((row) => isSamePluginApproval(row, target)),
    [show]
  )

  /** Opens the plugin's first part that still waits for a decision, if it has one. An extension
   *  that was never on isn't waiting: nothing is missing without it. */
  const openWaiting = useCallback(
    (pluginKey: string) =>
      void show(
        (row) =>
          row.pluginKey === pluginKey &&
          (row.state === 'changed' || (row.state === 'pending' && row.subject.kind !== 'extension'))
      ),
    [show]
  )

  const close = useCallback(() => {
    openRef.current += 1
    setOpening(false)
    setReview(null)
  }, [])

  useEffect(() => {
    if (!active) {
      loadRef.current += 1
      setRows([])
      setLoadFailed(false)
      close()
      return
    }
    void reload()
  }, [active, plugins, reload, close])

  // Why it waits: swapping the open dialog would put another Allow button under the pointer.
  useEffect(() => {
    if (
      !active ||
      consentOpen ||
      !request ||
      (review && !isSamePluginApproval(review.row, request))
    ) {
      return
    }
    usePluginApprovalRequest.setState({ request: null })
    if (!review) {
      open(request)
    }
  }, [active, consentOpen, request, review, open])

  const context = useMemo(() => ({ rows, open }), [rows, open])

  return { context, loadFailed, opening, review, reload, openWaiting, close }
}

export type PluginApprovalsState = ReturnType<typeof usePluginApprovals>
