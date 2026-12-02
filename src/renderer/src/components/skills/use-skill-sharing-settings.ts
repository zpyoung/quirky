import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const NO_PATHS: readonly string[] = []

export type SkillSharingSettings = {
  /** SKILL.md paths the owner stopped sharing; null while a remote host's list is unknown. */
  unshared: ReadonlySet<string> | null
  /** Turns sharing of one skill's SKILL.md on or off on the runtime that owns the skills. */
  setShared: (skillFilePath: string, shared: boolean) => Promise<void>
}

function withSharing(
  paths: readonly string[],
  skillFilePath: string,
  shared: boolean
): readonly string[] {
  const rest = paths.filter((path) => path !== skillFilePath)
  return shared ? rest : [...rest, skillFilePath]
}

/**
 * The share switches of the runtime that owns the skills on the page: this computer's settings
 * locally, and the host's `settings.get` and `settings.update` for a paired runtime.
 */
export function useSkillSharingSettings(
  runtimeTarget: RuntimeClientTarget | null,
  hostLabel: string | null
): SkillSharingSettings {
  const localPaths = useAppStore((state) => state.settings?.nativeChatUnsharedSkills)
  const updateLocalSettings = useAppStore((state) => state.updateSettings)
  const environmentId = runtimeTarget?.kind === 'environment' ? runtimeTarget.environmentId : null
  const [remote, setRemote] = useState<{
    environmentId: string
    paths: readonly string[]
  } | null>(null)
  const known = remote?.environmentId === environmentId ? remote.paths : null
  // each write is applied to the host's latest confirmed list, so quick toggles compose
  const confirmed = useRef(new Map<string, readonly string[]>())
  const writes = useRef(new Map<string, Promise<void>>())

  useEffect(() => {
    if (environmentId === null) {
      return
    }
    let current = true
    void callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      { timeoutMs: 15_000 }
    ).then(
      (result) => {
        if (current) {
          const paths = result.settings.nativeChatUnsharedSkills ?? NO_PATHS
          confirmed.current.set(environmentId, paths)
          setRemote({ environmentId, paths })
        }
      },
      (error: unknown) => console.error('Failed to load host skill sharing:', error)
    )
    return () => {
      current = false
    }
  }, [environmentId])

  const setShared = useCallback(
    async (skillFilePath: string, shared: boolean): Promise<void> => {
      if (runtimeTarget === null) {
        return
      }
      if (environmentId === null) {
        const latest = useAppStore.getState().settings?.nativeChatUnsharedSkills ?? NO_PATHS
        await updateLocalSettings({
          nativeChatUnsharedSkills: [...withSharing(latest, skillFilePath, shared)]
        })
        return
      }
      if (known === null) {
        return
      }
      const write = (writes.current.get(environmentId) ?? Promise.resolve()).then(async () => {
        const latest = confirmed.current.get(environmentId) ?? known
        try {
          const result = await callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
            { kind: 'environment', environmentId },
            'settings.update',
            { nativeChatUnsharedSkills: [...withSharing(latest, skillFilePath, shared)] },
            { timeoutMs: 15_000 }
          )
          const paths = result.settings.nativeChatUnsharedSkills ?? NO_PATHS
          confirmed.current.set(environmentId, paths)
          setRemote({ environmentId, paths })
        } catch (error) {
          toast.error(
            translate(
              'auto.components.skills.useSkillSharingSettings.updateFailed',
              'Could not update skill sharing on {{host}}.',
              { host: hostLabel ?? '' }
            ),
            { description: error instanceof Error ? error.message : String(error) }
          )
        }
      })
      writes.current.set(environmentId, write)
      await write
    },
    [environmentId, hostLabel, known, runtimeTarget, updateLocalSettings]
  )

  const paths = environmentId === null ? (localPaths ?? NO_PATHS) : known
  const unshared = useMemo(() => (paths === null ? null : new Set(paths)), [paths])
  return { unshared, setShared }
}
