import { useRef, useState } from 'react'
import {
  Bell,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  GitBranch,
  Loader2,
  Plus,
  Settings,
  ShieldCheck,
  Trash2,
  WifiOff,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '../../src/renderer/src/components/ui/badge'
import { Button } from '../../src/renderer/src/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '../../src/renderer/src/components/ui/dialog'
import { Input } from '../../src/renderer/src/components/ui/input'
import { SearchablePicker } from '../../src/renderer/src/components/ui/searchable-picker'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger
} from '../../src/renderer/src/components/ui/tooltip'
import {
  SettingsRow,
  SettingsSubsectionHeader,
  SettingsSwitchRow
} from '../../src/renderer/src/components/settings/SettingsFormControls'
import { cn } from '../../src/renderer/src/lib/utils'

export type GalleryTheme = 'light' | 'dark'
export type GalleryWidth = 'regular' | 'narrow'
export type GalleryState = 'populated' | 'long' | 'empty' | 'loading' | 'error' | 'disconnected'

const workspaces = [
  { id: 'app', label: 'Quirky', description: 'main' },
  { id: 'release', label: 'Release train', description: 'release/candidate' },
  { id: 'phone', label: 'Mobile web', description: 'fix/sidebar-width' },
  { id: 'notes', label: 'Project notes', description: 'Folder' }
]
const longWorkspaces = [
  {
    id: 'long',
    label: 'Review workspace with an unusually long name for narrow panels',
    description: 'feature/reconnect-to-the-last-available-session'
  },
  ...workspaces
]
const activity = [
  {
    label: 'Check desktop layout',
    status: 'Working',
    Icon: Loader2,
    color: 'text-agent-working motion-safe:animate-spin'
  },
  {
    label: 'Approve the setup script',
    status: 'Needs you',
    Icon: CircleHelp,
    color: 'text-agent-question-text'
  },
  {
    label: 'Update release notes',
    status: 'Done',
    Icon: CircleCheck,
    color: 'text-agent-done-text'
  },
  { label: 'Run mobile tests', status: 'Failed', Icon: CircleAlert, color: 'text-agent-failed' }
]

function Decision({
  trust,
  disabled,
  onConfirm
}: {
  trust: boolean
  disabled: boolean
  onConfirm: () => void
}) {
  const action = trust ? 'Trust project' : 'Remove workspace'
  const Icon = trust ? ShieldCheck : Trash2
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled}>
          <Icon /> {action}…
        </Button>
      </DialogTrigger>
      <DialogContent size="compact" surface={trust ? 'security' : 'default'}>
        <DialogHeader>
          <DialogTitle>{action}?</DialogTitle>
          <DialogDescription>
            {trust
              ? 'Trust allows project setup scripts to run. This preview never runs code.'
              : 'Remove this workspace from the example list. Your files stay on disk.'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              Cancel
            </Button>
          </DialogClose>
          <DialogClose asChild>
            <Button type="button" variant={trust ? 'default' : 'destructive'} onClick={onConfirm}>
              {action}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function DesktopPreview({
  theme,
  width,
  state
}: {
  theme: GalleryTheme
  width: GalleryWidth
  state: GalleryState
}) {
  const [rows, setRows] = useState(
    state === 'long' ? longWorkspaces : state === 'empty' || state === 'loading' ? [] : workspaces
  )
  const [selected, setSelected] = useState(rows[0]?.id)
  const current = rows.find((row) => row.id === selected)
  const [alerts, setAlerts] = useState(true)
  const [notice, setNotice] = useState('Release notes are ready for review.')
  const [trusted, setTrusted] = useState(false)
  const [recovered, setRecovered] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const nextId = useRef(1)
  const loading = state === 'loading'
  const offline = !recovered && state === 'disconnected'
  const unavailable = loading || offline

  function choose(id: string) {
    setSelected(id)
    setInvalid(false)
  }

  function addWorkspace() {
    const id = nextId.current++
    const row = { id: `workspace-${id}`, label: `New workspace ${id}`, description: 'Folder' }
    setRows([...rows, row])
    choose(row.id)
    requestAnimationFrame(() => input.current?.select())
  }

  function save() {
    const label = input.current?.value.trim()
    setInvalid(!label)
    if (!label) {
      input.current?.focus()
      return
    }
    setRows(rows.map((row) => (row.id === selected ? { ...row, label } : row)))
    toast.success('Preferences saved in this preview')
  }

  return (
    <div
      data-preview="desktop"
      data-theme={theme}
      data-width={width}
      data-state={state}
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xs"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0 flex-1">
          <SearchablePicker
            options={rows}
            value={selected ?? ''}
            onValueChange={choose}
            ariaLabel="Choose workspace"
            placeholderLabel="Choose workspace"
            searchPlaceholder="Search workspaces…"
            searchAriaLabel="Search workspaces"
            emptyLabel="No workspaces found."
          />
        </div>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Edit workspace name"
              disabled={!current || unavailable}
              onClick={() => input.current?.select()}
            >
              <Settings />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            Edit workspace name
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="New workspace"
              disabled={unavailable}
              onClick={addWorkspace}
            >
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            New workspace
          </TooltipContent>
        </Tooltip>
      </div>
      {!recovered && (offline || state === 'error') && (
        <div
          role="alert"
          className="m-3 flex items-center gap-2 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-sm text-status-warning-foreground"
        >
          {offline ? (
            <WifiOff className="size-4 shrink-0" />
          ) : (
            <CircleAlert className="size-4 shrink-0" />
          )}
          <span className="min-w-0 flex-1">
            {offline
              ? 'Disconnected. Showing the last known agent states.'
              : 'Could not refresh workspaces.'}
          </span>
          <Button size="sm" variant="outline" onClick={() => setRecovered(true)}>
            {offline ? 'Reconnect' : 'Retry'}
          </Button>
        </div>
      )}
      <div
        className={cn(
          'grid min-w-0 grid-cols-1',
          width === 'regular' && 'min-[720px]:grid-cols-[minmax(0,220px)_minmax(0,1fr)]'
        )}
      >
        <section className="min-w-0 bg-sidebar p-3">
          <h3 className="mb-2 text-2xs font-semibold tracking-[0.05em] text-muted-foreground uppercase">
            Workspaces
          </h3>
          {loading ? (
            <p role="status" aria-busy="true" className="flex items-center gap-2 text-sm">
              <Loader2 className="size-4 motion-safe:animate-spin" />
              Loading workspaces…
            </p>
          ) : !rows.length ? (
            <div className="space-y-2">
              <p className="text-sm">No workspaces yet</p>
              <Button size="sm" onClick={addWorkspace}>
                New workspace
              </Button>
            </div>
          ) : (
            <ul aria-label="Workspaces">
              {rows.map((row) => (
                <li key={row.id}>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-current={row.id === selected}
                    data-current={row.id === selected}
                    onClick={() => choose(row.id)}
                    className="h-auto min-h-8 w-full min-w-0 justify-start py-1.5 text-left hover:bg-sidebar-accent data-[current=true]:bg-sidebar-accent"
                  >
                    <GitBranch />
                    <span className="min-w-0 wrap-anywhere whitespace-normal">{row.label}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <div className="min-w-0 space-y-5 p-4">
          {current && (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                save()
              }}
            >
              <SettingsSubsectionHeader title="Workspace settings" />
              <SettingsRow
                label="Workspace name"
                description="Shown in the sidebar."
                control={
                  <Input
                    key={current.id}
                    ref={input}
                    aria-label="Workspace name"
                    defaultValue={current.label}
                    disabled={unavailable}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? 'name-error' : undefined}
                    className="w-36"
                  />
                }
              />
              {invalid && (
                <p id="name-error" role="alert" className="text-sm">
                  Enter a workspace name.
                </p>
              )}
              <SettingsSwitchRow
                label="Agent notifications"
                description="Notify me when an agent needs a decision."
                checked={alerts}
                disabled={unavailable}
                onChange={() => setAlerts(!alerts)}
              />
              <Button type="submit" size="sm" disabled={unavailable}>
                Save preferences
              </Button>
            </form>
          )}
          <section>
            <SettingsSubsectionHeader title="Agent activity" />
            {!current ? (
              <p className="mt-2 text-sm text-muted-foreground">
                {loading ? 'Loading activity…' : 'Choose a workspace to see agent activity.'}
              </p>
            ) : (
              <ul className="divide-y divide-border">
                {activity.map(({ label, Icon, status, color }) => (
                  <li key={label} className="flex items-center gap-2 py-2 text-sm">
                    <Icon className={cn('size-4 shrink-0', color)} />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <Badge variant="secondary">{status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <SettingsSubsectionHeader title="Notifications" />
            {alerts && notice && current ? (
              <div className="mt-2 flex items-center gap-2 rounded-md border border-status-success-border bg-status-success-background p-2 text-sm text-status-success-foreground">
                <Bell className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">{notice}</span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Dismiss notification"
                  onClick={() => setNotice('')}
                >
                  <X />
                </Button>
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">No notifications.</p>
            )}
          </section>
          <div className="flex flex-wrap items-center gap-2">
            <Decision
              trust={false}
              disabled={!current || unavailable}
              onConfirm={() => {
                const remaining = rows.filter((row) => row.id !== selected)
                setRows(remaining)
                choose(remaining[0]?.id ?? '')
              }}
            />
            {trusted ? (
              <Badge variant="secondary">Project trusted</Badge>
            ) : (
              <Decision
                trust
                disabled={!current || unavailable}
                onConfirm={() => setTrusted(true)}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
