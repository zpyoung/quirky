import { useEffect, useState } from 'react'
import type { RpcClient } from '../transport/rpc-client'
import { hostTagsRead } from './workspace-tag-operations'

/** The tag names `client`'s host owns, or null while it hasn't answered or can't tag. */
export function useHostTagNames(client: RpcClient | null): readonly string[] | null {
  const [loaded, setLoaded] = useState<{ client: RpcClient; names: readonly string[] } | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let active = true
    void hostTagsRead
      .request(client)
      .then((reply) => {
        const read = hostTagsRead.interpret(reply)
        if (active && read.accepted) {
          setLoaded({ client, names: read.value.tags.map((tag) => tag.name) })
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [client])
  return loaded !== null && loaded.client === client ? loaded.names : null
}
