import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PiCandidateExportView,
  PiCandidateList,
  PiCandidateObjectiveState,
  PiCandidateObjectiveView,
  PiCandidateRefusal
} from '../../../../src/shared/pi-candidate-checkpoint'
import {
  buildRestoreSelection,
  initialSelection,
  type ShownPreview
} from '../../../../src/shared/pi-candidate-selection'
import {
  cleanupMobileCandidateExport,
  exportMobileCandidate,
  getMobileCandidateObjectiveState,
  listMobileCandidateExports,
  listMobileCandidates,
  previewMobileCandidate,
  promoteMobileCandidate,
  recordMobileCandidate,
  restoreMobileCandidate,
  setMobileCandidateObjective
} from './mobile-candidate-checkpoints-client'
import type { MobileCandidateSource } from './mobile-candidate-source'

/** What the last ask came to, worded by the sheet that shows it. */
export type MobileCandidateOutcome =
  | { kind: 'refusal'; reason: PiCandidateRefusal }
  | { kind: 'recorded'; seq: number }
  | { kind: 'promoted'; seq: number }
  | { kind: 'restored'; restored: number; leftAlone: number }
  | { kind: 'exported'; path: string }
  | { kind: 'cleaned' }
  | { kind: 'objective' }
  | { kind: 'dirty' }

export type MobileCandidates = {
  list: PiCandidateList | null
  exports: readonly PiCandidateExportView[]
  loading: boolean
  busy: string | null
  outcome: MobileCandidateOutcome | null
  preview: ShownPreview | null
  selected: ReadonlySet<string>
  includeNotOwned: boolean
  restoreSelection: { paths: string[]; includeNotOwned: boolean } | null
  candidateExports: boolean
  objectiveState: PiCandidateObjectiveState | null
  viewRevision: string | null
  browsingEarlier: boolean
  viewObjective: (revision: string | null) => void
  advanceObjective: () => void
  reload: () => Promise<void>
  record: () => void
  promote: (candidate: number) => void
  showPreview: (candidate: number) => void
  toggle: (path: string, checked: boolean) => void
  setIncludeNotOwned: (include: boolean) => void
  cancelPreview: () => void
  confirmRestore: () => void
  exportCandidate: (candidate: number) => void
  cleanup: (candidateExport: PiCandidateExportView) => void
}

/** The display name of one objective revision; the caller supplies the words. */
export function mobileObjectiveName(
  objective: PiCandidateObjectiveView,
  words: { initial: string; numbered: (seq: number) => string }
): string {
  return objective.label ?? (objective.seq === 0 ? words.initial : words.numbered(objective.seq))
}

/** One chat's candidates on this phone: read when the chat stops working, acted on by press. */
export function useMobileCandidateCheckpoints(
  source: MobileCandidateSource,
  busy: boolean
): MobileCandidates {
  const [list, setList] = useState<PiCandidateList | null>(null)
  const [exports, setExports] = useState<readonly PiCandidateExportView[]>([])
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<MobileCandidateOutcome | null>(null)
  const [preview, setPreview] = useState<ShownPreview | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [includeNotOwned, setIncludeNotOwned] = useState(false)
  const [objectiveState, setObjectiveState] = useState<PiCandidateObjectiveState | null>(null)
  const [viewRevision, setViewRevision] = useState<string | null>(null)
  /** A read that started before an action must not undo it on screen. */
  const newest = useRef(0)

  const reload = useCallback(async (): Promise<void> => {
    const order = ++newest.current
    const state = source.candidateObjective ? await getMobileCandidateObjectiveState(source) : null
    if (order === newest.current) {
      setObjectiveState(state)
    }
    const viewed = viewRevision ?? state?.current.revision
    const [next, nextExports] = await Promise.all([
      listMobileCandidates(source, viewed),
      source.candidateExports ? listMobileCandidateExports(source, viewed) : Promise.resolve(null)
    ])
    if (order === newest.current) {
      setList(next)
      setExports(nextExports?.exports ?? [])
      setLoading(false)
    }
  }, [source, viewRevision])

  useEffect(() => {
    if (!busy) {
      void reload()
    }
    return () => {
      newest.current++
    }
  }, [busy, reload])

  const run = useCallback(async (key: string, work: () => Promise<void>): Promise<void> => {
    setRunning(key)
    setOutcome(null)
    try {
      await work()
    } finally {
      setRunning(null)
    }
  }, [])

  const viewedRevision = viewRevision ?? objectiveState?.current.revision

  const viewObjective = useCallback((revision: string | null) => {
    setViewRevision(revision)
    setPreview(null)
    setOutcome(null)
    setSelected(new Set())
    setIncludeNotOwned(false)
  }, [])

  const advanceObjective = useCallback(() => {
    void run('objective', async () => {
      if (!objectiveState) {
        return
      }
      const reply = await setMobileCandidateObjective(source, objectiveState.current.revision)
      if (!reply.ok) {
        setOutcome({ kind: 'refusal', reason: reply.reason })
        return
      }
      setViewRevision(null)
      setPreview(null)
      setSelected(new Set())
      setIncludeNotOwned(false)
      setOutcome({ kind: 'objective' })
      await reload()
    })
  }, [objectiveState, reload, run, source])

  const record = useCallback(() => {
    void run('record', async () => {
      const reply = await recordMobileCandidate(source, objectiveState?.current.revision)
      setOutcome(
        reply.ok
          ? { kind: 'recorded', seq: reply.candidate.reference.candidate }
          : { kind: 'refusal', reason: reply.reason }
      )
      await reload()
    })
  }, [objectiveState, reload, run, source])

  const promote = useCallback(
    (candidate: number) => {
      void run(`promote-${candidate}`, async () => {
        const reply = await promoteMobileCandidate(source, candidate, viewedRevision)
        setOutcome(
          reply.ok
            ? { kind: 'promoted', seq: reply.candidate.reference.candidate }
            : { kind: 'refusal', reason: reply.reason }
        )
        await reload()
      })
    },
    [reload, run, source, viewedRevision]
  )

  const showPreview = useCallback(
    (candidate: number) => {
      void run(`preview-${candidate}`, async () => {
        const reply = await previewMobileCandidate(source, candidate, viewedRevision)
        if (!reply.ok) {
          setOutcome({ kind: 'refusal', reason: reply.reason })
          return
        }
        setPreview(reply)
        setSelected(initialSelection(reply))
        setIncludeNotOwned(false)
      })
    },
    [run, source, viewedRevision]
  )

  const toggle = useCallback((path: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(path)
      } else {
        next.delete(path)
      }
      return next
    })
  }, [])

  const cancelPreview = useCallback(() => setPreview(null), [])

  const restoreSelection = preview
    ? buildRestoreSelection(preview, selected, includeNotOwned)
    : null

  const confirmRestore = useCallback(() => {
    if (!preview || !restoreSelection) {
      return
    }
    const shown = preview
    void run('restore', async () => {
      const reply = await restoreMobileCandidate(source, {
        candidate: shown.reference.candidate,
        previewId: shown.previewId,
        objectiveRevision: shown.reference.objectiveRevision,
        paths: restoreSelection.paths,
        includeNotOwned: restoreSelection.includeNotOwned
      })
      setOutcome(
        reply.ok
          ? {
              kind: 'restored',
              restored: reply.files.filter((file) => file.state === 'restored').length,
              leftAlone: reply.files.filter((file) => file.state === 'left-alone').length
            }
          : { kind: 'refusal', reason: reply.reason }
      )
      setPreview(null)
      await reload()
    })
  }, [preview, reload, restoreSelection, run, source])

  const exportCandidate = useCallback(
    (candidate: number) => {
      void run(`export-${candidate}`, async () => {
        const reply = await exportMobileCandidate(source, candidate, viewedRevision)
        setOutcome(
          reply.ok
            ? { kind: 'exported', path: reply.export.path }
            : { kind: 'refusal', reason: reply.reason }
        )
        await reload()
      })
    },
    [reload, run, source, viewedRevision]
  )

  const cleanup = useCallback(
    (candidateExport: PiCandidateExportView) => {
      void run(`cleanup-${candidateExport.id}`, async () => {
        const reply = await cleanupMobileCandidateExport(source, candidateExport.id)
        if (!reply.ok && reply.reason === 'changed') {
          setOutcome({ kind: 'dirty' })
          return
        }
        setOutcome(reply.ok ? { kind: 'cleaned' } : { kind: 'refusal', reason: reply.reason })
        await reload()
      })
    },
    [reload, run, source]
  )

  return {
    list,
    exports,
    loading,
    busy: running,
    outcome,
    preview,
    selected,
    includeNotOwned,
    restoreSelection,
    candidateExports: source.candidateExports,
    objectiveState,
    viewRevision,
    browsingEarlier:
      objectiveState !== null &&
      viewRevision !== null &&
      viewRevision !== objectiveState.current.revision,
    viewObjective,
    advanceObjective,
    reload,
    record,
    promote,
    showPreview,
    toggle,
    setIncludeNotOwned,
    cancelPreview,
    confirmRestore,
    exportCandidate,
    cleanup
  }
}
