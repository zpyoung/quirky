import AsyncStorage from '@react-native-async-storage/async-storage'
import { useRouter, useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AccountsSnapshot } from '../components/AccountUsage'
import { getHomeUsageProviders, type HomeUsageProvider } from './home-usage-providers'
import { useUnreadWorkspaceBadge } from '../notifications/unread-workspace-badge'
import { loadHomeSnapshot } from '../cache/home-snapshot-cache'
import {
  HOME_STATS_KEY,
  HOME_WORKTREE_INFO_KEY,
  homeWorktreeInfoSchema
} from '../cache/home-screen-snapshot'
import { readScreenSnapshot } from '../cache/screen-snapshot'
import { storedWorkspaceRows, WORKSPACE_SNAPSHOT_KEY } from '../cache/workspace-snapshot'
import { homeHostStatsSchema } from './home-host-reply-schema'
import { getCachedWorktrees, setCachedWorktrees } from '../cache/worktree-cache'
import {
  loadMobileOnboardingSteps,
  mobileOnboardingDestination
} from '../onboarding/mobile-onboarding-plan'
import { totalHomeStats, type HomeStatsRow } from '../stats/home-stats-total'
import type { TaskProvider } from '../../../src/shared/task-providers'
import {
  selectConnectableHostProfiles,
  sortHostsByLastConnected
} from '../transport/host-catalog-selection'
import { loadHostCatalog } from '../transport/host-store'
import type { HostCatalogEntry, HostProfile } from '../transport/types'
import { fetchHomeHostWorktreeInfo } from '../worktree/home-host-worktree-fetch'
import type { HomeWorktreeSummary, HostWorktreeInfo } from '../worktree/home-worktree-info'
import {
  LAST_VISITED_WORKTREE_STORAGE_KEY,
  readLastVisitedWorktreeRecord
} from '../worktree/last-visited-worktree-repo'
import { selectHomeResumeCard } from '../worktree/home-resume-card'
import {
  fetchMobileHomeAccounts,
  fetchMobileHomeStats,
  fetchMobileHomeTaskProviders
} from './mobile-home-host-requests'
import { projectHomeHostConnections } from './home-host-connection-projection'
import { useMobileHomeHostConnections } from './use-mobile-home-host-connections'

export function useMobileHomeData() {
  const router = useRouter()
  const [hostCatalog, setHostCatalog] = useState<HostCatalogEntry[]>([])
  const [statsByHost, setStatsByHost] = useState<Record<string, HomeStatsRow>>({})
  const [worktreeInfo, setWorktreeInfo] = useState<Record<string, HostWorktreeInfo>>({})
  const [accountsByHost, setAccountsByHost] = useState<Record<string, AccountsSnapshot>>({})
  const [taskProvidersByHost, setTaskProvidersByHost] = useState<Record<string, TaskProvider[]>>({})
  const [lastVisited, setLastVisited] = useState<{ hostId: string; worktreeId: string } | null>(
    null
  )
  const onboardingCheckedRef = useRef(false)
  const hosts = useMemo(() => selectConnectableHostProfiles(hostCatalog), [hostCatalog])
  const hostIds = useMemo(() => hosts.map((host) => host.id), [hosts])
  const connections = useMobileHomeHostConnections(hosts, hostCatalog, {
    setStats: setStatsByHost,
    setWorktreeInfo,
    setAccounts: setAccountsByHost,
    setTaskProviders: setTaskProvidersByHost
  })
  const allClientsRef = useRef(connections.allClients)

  useEffect(() => {
    if (hostIds.length === 0) {
      return
    }
    let stale = false
    const legacy = loadHomeSnapshot()
    for (const hostId of hostIds) {
      void Promise.all([
        readScreenSnapshot(hostId, HOME_WORKTREE_INFO_KEY),
        readScreenSnapshot(hostId, HOME_STATS_KEY),
        readScreenSnapshot(hostId, WORKSPACE_SNAPSHOT_KEY),
        legacy
      ]).then(([infoSnapshot, statsSnapshot, catalogSnapshot, previous]) => {
        if (stale) {
          return
        }
        const info = homeWorktreeInfoSchema.safeParse(
          infoSnapshot?.data ?? previous?.worktreeInfo?.[hostId]
        )
        if (info.success && info.data.hostId === hostId) {
          setWorktreeInfo((rows) => {
            const current = rows[hostId]
            return current?.countsProvenAt !== undefined
              ? rows
              : { ...rows, [hostId]: { ...info.data, staleCounts: true } }
          })
        }
        const stats = homeHostStatsSchema.parse(statsSnapshot?.data)
        if (stats) {
          setStatsByHost((rows) =>
            rows[hostId] != null ? rows : { ...rows, [hostId]: { ...stats, fromCache: true } }
          )
        }
        const catalog = storedWorkspaceRows.safeParse(catalogSnapshot?.data)
        if (catalog.success && !getCachedWorktrees(hostId, { allowStale: true })) {
          setCachedWorktrees(hostId, catalog.data)
        }
      })
    }
    return () => {
      stale = true
    }
  }, [hostIds])

  useEffect(() => {
    allClientsRef.current = connections.allClients
  }, [connections.allClients])

  useFocusEffect(
    useCallback(() => {
      let stale = false
      void loadHostCatalog().then(async (catalog) => {
        if (stale) {
          return
        }
        setHostCatalog(catalog)
        if (catalog.length === 0 || onboardingCheckedRef.current) {
          return
        }
        onboardingCheckedRef.current = true
        const steps = await loadMobileOnboardingSteps()
        if (!stale && steps.length > 0) {
          router.replace(mobileOnboardingDestination(steps))
        }
      })
      void AsyncStorage.getItem(LAST_VISITED_WORKTREE_STORAGE_KEY).then((raw) => {
        if (!stale) {
          setLastVisited(readLastVisitedWorktreeRecord(raw))
        }
      })
      for (const entry of allClientsRef.current) {
        if (entry.client.getState() === 'connected') {
          fetchMobileHomeStats(entry.client, entry.hostId, setStatsByHost, () => stale)
          void fetchHomeHostWorktreeInfo(entry.client, entry.hostId, setWorktreeInfo, () => stale)
          fetchMobileHomeAccounts(entry.client, entry.hostId, setAccountsByHost, () => stale)
          fetchMobileHomeTaskProviders(
            entry.client,
            entry.hostId,
            setTaskProvidersByHost,
            () => stale
          )
        }
      }
      return () => {
        stale = true
      }
    }, [router])
  )

  const sortedHosts = useMemo(() => sortHostsByLastConnected(hosts), [hosts])
  const sortedHostCatalog = useMemo(() => sortHostsByLastConnected(hostCatalog), [hostCatalog])
  const stats = useMemo(() => totalHomeStats(statsByHost, hostIds), [statsByHost, hostIds])
  const statsLastKnown = hostIds.some(
    (hostId) =>
      statsByHost[hostId] != null &&
      (statsByHost[hostId]?.fromCache || connections.hostStates[hostId] !== 'connected')
  )
  const resumeCard = useMemo(
    () =>
      selectHomeResumeCard({
        hosts: sortedHosts,
        hostStates: connections.hostStates,
        worktreeInfo,
        lastVisited,
        cachedWorktrees: (hostId) => getCachedWorktrees(hostId) as HomeWorktreeSummary[] | null
      }),
    [sortedHosts, connections.hostStates, worktreeInfo, lastVisited]
  )
  useUnreadWorkspaceBadge(
    hostIds.reduce((count, hostId) => count + (worktreeInfo[hostId]?.unreadCount ?? 0), 0)
  )
  const accountsHosts = useMemo(() => {
    const items: { host: HostProfile; providers: HomeUsageProvider[] }[] = []
    for (const host of sortedHosts) {
      const snapshot = accountsByHost[host.id]
      if (connections.hostStates[host.id] === 'connected' && snapshot) {
        const providers = getHomeUsageProviders(snapshot)
        if (providers.length > 0) {
          items.push({ host, providers })
        }
      }
    }
    return items
  }, [sortedHosts, connections.hostStates, accountsByHost])
  const connectedHosts = useMemo(
    () => sortedHosts.filter((host) => connections.hostStates[host.id] === 'connected'),
    [sortedHosts, connections.hostStates]
  )
  const hostConnections = useMemo(
    () => projectHomeHostConnections(connections.allClients),
    [connections.allClients]
  )

  return {
    ...connections,
    accountsHosts,
    connectedHosts,
    hostCatalog,
    hostConnections,
    resumeCard,
    router,
    setHostCatalog,
    sortedHostCatalog,
    stats,
    statsLastKnown,
    taskProvidersByHost,
    worktreeInfo
  }
}
