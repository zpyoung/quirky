import { useEffect, useState } from 'react'
import type { ProjectGroup } from '../../../src/shared/project-group-types'
import type { RpcClient } from '../transport/rpc-client'
import { hostProjectGroupsRead } from './project-sections-operations'

const NO_GROUPS: readonly ProjectGroup[] = []

/** The project groups `client`'s host owns; none while it hasn't answered or can't. */
export function useHostProjectGroups(client: RpcClient | null): readonly ProjectGroup[] {
  const [loaded, setLoaded] = useState<{ client: RpcClient; groups: ProjectGroup[] } | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    void hostProjectGroupsRead
      .request(client)
      .then((reply) => {
        const read = hostProjectGroupsRead.interpret(reply)
        if (active && read.accepted) {
          setLoaded({ client, groups: read.value })
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [client])
  return loaded !== null && loaded.client === client ? loaded.groups : NO_GROUPS
}
