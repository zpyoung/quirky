import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { ProjectRepositoryOpener } from '@/components/sidebar/worktree-list/rows/ProjectRepositoryButton'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAppStore } from '@/store'
import type { Repo } from '../../../src/shared/repo-types'
import type { RepositoryHomepage } from '../../../src/shared/repository-homepages'
import type { RepositoryPreview } from './repository-link-data'

const providerNames = {
  github: 'GitHub',
  gitlab: 'GitLab',
  bitbucket: 'Bitbucket',
  azure: 'Azure Repos',
  codeberg: 'Codeberg',
  other: 'Repository'
} satisfies Record<RepositoryHomepage['provider'], string>

const unavailableMessage = 'Workspace browser unavailable. Reconnect and try again.'
const beaconIssue = { url: 'https://github.com/zach/beacon/issues/42', title: 'Issue 42' }

type Page = { url: string; title: string }
type BrowserPreview = { worktreeId: string; label: string; url: string }

export function RepositoryLinkPreview({
  children,
  preview
}: {
  children: ReactNode
  preview: RepositoryPreview
}) {
  const [pagesByWorktree, setPagesByWorktree] = useState<Record<string, Page[]>>({})
  const [active, setActive] = useState<BrowserPreview | null>(null)
  const unavailable = preview === 'error'
  useEffect(() => {
    if (!unavailable) {
      return
    }
    return () => {
      for (const notification of toast.getToasts()) {
        if ('title' in notification && notification.title === unavailableMessage) {
          toast.dismiss(notification.id)
        }
      }
    }
  }, [unavailable])

  const open = useCallback(
    async (repo: Repo, url: string): Promise<void> => {
      const [worktree] = useAppStore.getState().worktreesByRepo[repo.id] ?? []
      if (unavailable || !worktree) {
        throw new Error(unavailableMessage)
      }
      const provider = repo.repositoryHomepages?.find((homepage) => homepage.url === url)?.provider
      const title = providerNames[provider ?? 'other']
      setPagesByWorktree((current) => {
        const pages =
          current[worktree.id] ??
          (preview === 'projects' && repo.id === 'story-beacon' ? [beaconIssue] : [])
        return pages.some((page) => page.url === url)
          ? current
          : { ...current, [worktree.id]: [...pages, { url, title }] }
      })
      useAppStore.setState({ activeWorktreeId: worktree.id })
      setActive({
        worktreeId: worktree.id,
        label: `${repo.displayName} · ${worktree.displayName}`,
        url
      })
    },
    [preview, unavailable]
  )

  const visible = active ? (pagesByWorktree[active.worktreeId] ?? []) : []
  return (
    <ProjectRepositoryOpener.Provider value={open}>
      {children}
      {unavailable && <Toaster duration={Infinity} closeButton />}
      {active && (
        <section
          aria-label="Repository browser preview"
          className="min-w-0 rounded-md border bg-background p-2 text-xs text-foreground"
        >
          <div className="mb-1 flex items-center justify-between text-muted-foreground">
            {active.label}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Hide browser preview"
              onClick={() => setActive(null)}
            >
              <X />
            </Button>
          </div>
          <Tabs value={active.url} onValueChange={(url) => setActive({ ...active, url })}>
            <TabsList variant="line" aria-label="Quirky browser preview">
              {visible.map((page) => (
                <TabsTrigger key={page.url} value={page.url}>
                  {page.title}
                </TabsTrigger>
              ))}
            </TabsList>
            {visible.map((page) => (
              <TabsContent
                key={page.url}
                value={page.url}
                className="break-all rounded bg-muted px-2 py-1 font-mono"
              >
                {page.url}
              </TabsContent>
            ))}
          </Tabs>
        </section>
      )}
    </ProjectRepositoryOpener.Provider>
  )
}
