import { useCallback, useEffect, useRef, useState } from 'react'
import type { IssueProjectSettings } from '../../../../shared/issues/issue-types'
import type { Repo } from '../../../../shared/repo-types'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../../shared/execution-host'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { SearchableSetting } from './SearchableSetting'
import { getRepositoryIssuesSectionId } from './repository-settings-targets'
import { translate } from '@/i18n/i18n'
import { issuesClientTarget } from '@/store/slices/issues'
import {
  IssuesRpcError,
  isIssuesReadOnlyHostError,
  issuesSettingsGet,
  issuesSettingsSet
} from '@/runtime/runtime-issues-client'

const PREFIX_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/
const MIN_STALE_DAYS = 1
const MAX_STALE_DAYS = 3650

function isValidStaleDays(value: string): boolean {
  const parsed = Number(value)
  return (
    value.trim().length > 0 &&
    Number.isInteger(parsed) &&
    parsed >= MIN_STALE_DAYS &&
    parsed <= MAX_STALE_DAYS
  )
}

function settingsErrorMessage(cause: unknown): string {
  if (cause instanceof IssuesRpcError && cause.code === 'conflict') {
    return translate('settings.repository.issues.prefixTaken', 'Another project uses this prefix')
  }
  return cause instanceof Error ? cause.message : String(cause)
}

/** Edits a project's issue ID prefix and the days a Backlog issue may sit untouched before Triage. */
export function RepositoryIssuesSection({
  repo,
  forceVisible
}: {
  repo: Repo
  forceVisible: boolean
}): React.JSX.Element {
  const [settings, setSettings] = useState<IssueProjectSettings | null>(null)
  const [prefixDraft, setPrefixDraft] = useState('')
  const [daysDraft, setDaysDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [readOnlyHost, setReadOnlyHost] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const generation = useRef(0)
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  const environmentId = host?.kind === 'runtime' ? host.environmentId : undefined
  const projectKey = `project:${getProjectIdentityKey(repo)}`
  const sectionId = getRepositoryIssuesSectionId(repo.id)

  const load = useCallback(async () => {
    const requestGeneration = ++generation.current
    setLoading(true)
    setError(null)
    try {
      const loaded = await issuesSettingsGet(issuesClientTarget(environmentId), { projectKey })
      if (requestGeneration !== generation.current) {
        return
      }
      setReadOnlyHost(false)
      setSettings(loaded)
      setPrefixDraft(loaded.prefix)
      setDaysDraft(String(loaded.staleDays))
    } catch (cause) {
      if (requestGeneration !== generation.current) {
        return
      }
      setSettings(null)
      setReadOnlyHost(isIssuesReadOnlyHostError(cause))
      setError(isIssuesReadOnlyHostError(cause) ? null : settingsErrorMessage(cause))
    } finally {
      if (requestGeneration === generation.current) {
        setLoading(false)
      }
    }
  }, [environmentId, projectKey])

  useEffect(() => {
    void load()
  }, [load])

  const prefixValid = PREFIX_PATTERN.test(prefixDraft)
  const daysValid = isValidStaleDays(daysDraft)
  const unchanged =
    settings === null ||
    (prefixDraft === settings.prefix && Number(daysDraft) === settings.staleDays)

  const save = async (): Promise<void> => {
    if (!settings) {
      return
    }
    const requestGeneration = generation.current
    setPending(true)
    setError(null)
    setSaved(false)
    try {
      const next = await issuesSettingsSet(issuesClientTarget(environmentId), {
        projectKey,
        ...(prefixDraft === settings.prefix ? {} : { prefix: prefixDraft }),
        ...(Number(daysDraft) === settings.staleDays ? {} : { staleDays: Number(daysDraft) })
      })
      if (requestGeneration !== generation.current) {
        return
      }
      setSettings(next)
      setPrefixDraft(next.prefix)
      setDaysDraft(String(next.staleDays))
      setSaved(true)
    } catch (cause) {
      if (requestGeneration === generation.current) {
        setError(settingsErrorMessage(cause))
      }
    } finally {
      setPending(false)
    }
  }

  const title = translate('settings.repository.issues.title', 'Issues')
  const description = translate(
    'settings.repository.issues.description',
    'The ID prefix for this project’s issues, and how many days a Backlog issue can sit untouched before it returns to Triage.'
  )
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={[repo.displayName, 'issues', 'prefix', 'stale', 'triage']}
      className="space-y-2"
      id={sectionId}
      forceVisible={forceVisible}
    >
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground">{description}</p>
      {loading ? (
        <p className="text-sm text-muted-foreground">
          {translate(
            'settings.repository.issues.loading',
            'Reading this project’s issue settings…'
          )}
        </p>
      ) : settings ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-prefix`}>
              {translate('settings.repository.issues.prefixLabel', 'ID prefix')}
            </Label>
            <Input
              id={`${sectionId}-prefix`}
              className="w-28"
              value={prefixDraft}
              maxLength={6}
              disabled={pending}
              aria-invalid={!prefixValid}
              onChange={(event) => {
                setSaved(false)
                setPrefixDraft(event.target.value.toUpperCase())
              }}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${sectionId}-days`}>
              {translate('settings.repository.issues.staleLabel', 'Stale after (days)')}
            </Label>
            <Input
              id={`${sectionId}-days`}
              type="number"
              min={MIN_STALE_DAYS}
              max={MAX_STALE_DAYS}
              className="w-24"
              value={daysDraft}
              disabled={pending}
              aria-invalid={!daysValid}
              onChange={(event) => {
                setSaved(false)
                setDaysDraft(event.target.value)
              }}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={pending || unchanged || !prefixValid || !daysValid}
            onClick={() => void save()}
          >
            {translate('settings.repository.issues.save', 'Save')}
          </Button>
          {saved && unchanged ? (
            <span className="text-sm text-muted-foreground">
              {translate('settings.repository.issues.saved', 'Saved')}
            </span>
          ) : null}
        </div>
      ) : readOnlyHost ? (
        <p className="text-sm text-muted-foreground">
          {translate(
            'settings.repository.issues.readOnlyHost',
            'This host needs an update to change issue settings.'
          )}
        </p>
      ) : null}
      {settings && !prefixValid ? (
        <p className="text-sm text-muted-foreground">
          {translate(
            'settings.repository.issues.prefixRule',
            'Use 2 to 6 capital letters or digits, starting with a letter.'
          )}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </SearchableSetting>
  )
}
