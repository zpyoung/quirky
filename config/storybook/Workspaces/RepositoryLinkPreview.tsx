import { useLayoutEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Github, Gitlab, Link2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

export type LinkPreview =
  | 'projects'
  | 'chooser'
  | 'providers'
  | 'other'
  | 'offline'
  | 'error'
  | 'narrow'

type Destination = {
  project: 'Atlas' | 'Beacon'
  provider: 'GitHub' | 'GitLab' | 'Bitbucket' | 'Azure Repos' | 'Codeberg' | 'Other'
  address: string
  remote: string
}

const origin: Destination = {
  project: 'Beacon',
  provider: 'GitHub',
  address: 'github.com/zach/beacon',
  remote: 'origin'
}
const atlas: Destination = {
  project: 'Atlas',
  provider: 'GitLab',
  address: 'gitlab.com/team/atlas',
  remote: 'origin'
}
const alternatives: Destination[] = [
  { ...origin, address: 'github.com/ops/beacon', remote: 'mirror' },
  { ...origin, provider: 'GitLab', address: 'gitlab.com/team/beacon', remote: 'release' }
]

function destinations(preview: LinkPreview, beacon: boolean): Destination[] {
  switch (preview) {
    case 'chooser':
      return beacon ? alternatives : []
    case 'providers':
      return beacon
        ? [{ ...origin, provider: 'Bitbucket', address: 'bitbucket.org/team/beacon' }]
        : [{ ...atlas, provider: 'Azure Repos', address: 'dev.azure.com/team/Apps/_git/atlas' }]
    case 'other':
      return beacon
        ? [{ ...origin, provider: 'Codeberg', address: 'codeberg.org/team/beacon' }]
        : [{ ...atlas, provider: 'Other', address: 'code.example.org/team/atlas' }]
    default:
      return [beacon ? origin : atlas]
  }
}

function HostMark({ provider }: Pick<Destination, 'provider'>) {
  const props = { className: 'size-3.5', 'aria-hidden': true }
  if (provider === 'GitHub') {
    return <Github {...props} />
  }
  if (provider === 'GitLab') {
    return <Gitlab {...props} />
  }
  if (provider === 'Other') {
    return <Link2 {...props} />
  }
  const marks = {
    Bitbucket: 'M1 3h22l-3 18H4zm7 6h8l-1 6H9z',
    'Azure Repos': 'M1 8l5-2v12l-5-2zm5-2 11-5 6 4v14l-6 4-11-5h11V7l-6 3V6z',
    Codeberg: 'M1 17a12 12 0 1 1 22 0L12 5zm11-9 8 13-5-2z'
  }
  return (
    <svg {...props} viewBox="0 0 24 24" fill="currentColor">
      <path fillRule="evenodd" d={marks[provider]} />
    </svg>
  )
}

function RepositoryButton({
  links,
  saved,
  onOpen
}: {
  links: Destination[]
  saved: boolean
  onOpen: (link: Destination) => void
}) {
  const [first] = links
  if (!first) {
    return null
  }
  const choose = links.length > 1
  const label = choose
    ? 'Choose repository remote'
    : `${saved ? 'Last known: ' : ''}Open ${first.address} in Quirky`
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="gap-0 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:text-foreground"
      data-remote-link=""
      data-repo-header-actions=""
      aria-label={label}
      onClick={choose ? undefined : () => onOpen(first)}
    >
      {choose ? (
        <>
          <Link2 className="size-3.5" />
          <ChevronDown className="size-2.5" />
        </>
      ) : (
        <HostMark provider={first.provider} />
      )}
    </Button>
  )
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          {choose ? <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger> : button}
        </TooltipTrigger>
        <TooltipContent sideOffset={4}>{label}</TooltipContent>
      </Tooltip>
      {choose && (
        <DropdownMenuContent align="start">
          {links.map((link) => (
            <DropdownMenuItem key={link.remote} onSelect={() => onOpen(link)}>
              <HostMark provider={link.provider} />
              {link.remote} · {link.address}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}

// SectionHeader has no accessory slot. Keep this prototype scoped to the story's virtual rows.
function useProjectLabels(sidebar: RefObject<HTMLDivElement | null>) {
  const [labels, setLabels] = useState<HTMLElement[]>([])
  useLayoutEffect(() => {
    const root = sidebar.current
    if (!root) {
      return
    }
    const sync = () => {
      const next: HTMLElement[] = []
      for (const header of root.querySelectorAll('[data-repo-header-id]')) {
        const label = header.querySelector<HTMLElement>('.truncate')
        if (label) {
          next.push(label)
        }
      }
      setLabels((previous) =>
        previous.length === next.length && previous.every((label, i) => label === next[i])
          ? previous
          : next
      )
    }
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [sidebar])
  return labels
}

export function RepositoryLinkPreview({
  sidebar,
  preview
}: {
  sidebar: RefObject<HTMLDivElement | null>
  preview: LinkPreview
}) {
  const labels = useProjectLabels(sidebar)
  const [pages, setPages] = useState<Destination[]>([])
  const [active, setActive] = useState('')
  const [error, setError] = useState(false)
  function open(link: Destination) {
    if (preview === 'error') {
      setError(true)
      return
    }
    setPages((current) =>
      current.some((page) => page.address === link.address) ? current : [...current, link]
    )
    setActive(link.address)
  }
  const project = pages.find((page) => page.address === active)?.project
  const visible = pages.filter((page) => page.project === project)
  return (
    <>
      {labels.map((label) => {
        const id = label.closest<HTMLElement>('[data-repo-header-id]')?.dataset.repoHeaderId
        if (!id || !label.parentElement) {
          return null
        }
        return createPortal(
          <RepositoryButton
            links={destinations(preview, id === 'story-beacon')}
            saved={preview === 'offline'}
            onOpen={open}
          />,
          label.parentElement,
          id
        )
      })}
      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border bg-popover p-2 text-xs text-popover-foreground"
        >
          Workspace browser unavailable. Reconnect and try again.
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            onClick={() => setError(false)}
          >
            <X />
          </Button>
        </div>
      )}
      {project && (
        <div className="min-w-0 rounded-md border bg-background p-2 text-xs">
          <div className="mb-1 flex items-center justify-between text-muted-foreground">
            {project} · {project === 'Atlas' ? 'Keyboard shortcuts' : 'Index metrics'}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Hide browser preview"
              onClick={() => setActive('')}
            >
              <X />
            </Button>
          </div>
          <Tabs value={active} onValueChange={setActive}>
            <TabsList variant="line" aria-label="Quirky browser preview">
              {visible.map((page) => (
                <TabsTrigger key={page.address} value={page.address}>
                  <HostMark provider={page.provider} />
                  {page.provider}
                </TabsTrigger>
              ))}
            </TabsList>
            {visible.map((page) => (
              <TabsContent
                key={page.address}
                value={page.address}
                className="break-all rounded bg-muted px-2 py-1 font-mono"
              >
                https://{page.address}
              </TabsContent>
            ))}
          </Tabs>
        </div>
      )}
    </>
  )
}
