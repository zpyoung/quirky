import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  McpOAuthAttemptStatus,
  McpServer
} from '../../../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { translate } from '@/i18n/i18n'
import { Button } from '../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../ui/dialog'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'

type Attempt = { attemptId: string; authorizationUrl: string }

export function McpOAuthDialog({
  host,
  server,
  onClose
}: {
  host: RuntimeClientTarget
  server: McpServer
  onClose: () => void
}) {
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const [issuer, setIssuer] = useState('')
  const [redirect, setRedirect] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(false)
  const current = useRef<Attempt | null>(null)
  const lock = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const opened = current.current
      if (opened) {
        void callRuntimeRpc(host, 'mcpServers.oauth.cancel', { attemptId: opened.attemptId }).catch(
          () => undefined
        )
      }
    }
  }, [host])

  useEffect(() => {
    if (!attempt) {
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = new AbortController()
    const readStatus = async () => {
      try {
        const { status } = await callRuntimeRpc<{ status: McpOAuthAttemptStatus }>(
          host,
          'mcpServers.oauth.status',
          { attemptId: attempt.attemptId },
          { signal: abort.signal }
        )
        if (abort.signal.aborted) {
          return
        }
        if (status === 'signed-in') {
          toast.success(
            translate('components.settings.mcpServers.oauth.signedIn', 'MCP server signed in.')
          )
          onClose()
          return
        }
        if (status === 'failed' || status === 'cancelled') {
          setAttempt(null)
          setError(
            translate(
              'components.settings.mcpServers.oauth.failed',
              'Sign-in did not complete. Try again.'
            )
          )
          return
        }
        timer = setTimeout(() => void readStatus(), 1500)
      } catch {
        if (!abort.signal.aborted) {
          setAttempt(null)
          setError(
            translate(
              'components.settings.mcpServers.oauth.lost',
              'Sign-in ended or the host is no longer reachable.'
            )
          )
        }
      }
    }
    timer = setTimeout(() => void readStatus(), 1000)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [host, attempt, onClose])

  const run = (work: () => Promise<void>) => {
    if (lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    void work()
      .catch((caught: unknown) => {
        if (mounted.current) {
          setError(
            caught instanceof Error
              ? caught.message
              : translate(
                  'components.settings.mcpServers.oauth.failed',
                  'Sign-in did not complete. Try again.'
                )
          )
        }
      })
      .finally(() => {
        lock.current = false
        if (mounted.current) {
          setBusy(false)
        }
      })
  }
  const start = () =>
    run(async () => {
      const opened = await callRuntimeRpc<Attempt>(host, 'mcpServers.oauth.start', {
        id: server.id,
        issuer: issuer.trim() || undefined
      })
      if (!mounted.current) {
        await callRuntimeRpc(host, 'mcpServers.oauth.cancel', { attemptId: opened.attemptId })
        return
      }
      current.current = opened
      setAttempt(opened)
    })
  const openBrowser = () =>
    run(async () => {
      if (!attempt) {
        return
      }
      const url = new URL(attempt.authorizationUrl)
      if (
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
        url.username ||
        url.password
      ) {
        throw new Error('The host returned an unsafe sign-in address.')
      }
      await window.api.shell.openUrl(url.href)
    })
  const submit = () =>
    run(async () => {
      if (!attempt) {
        return
      }
      const { status } = await callRuntimeRpc<{ status: McpOAuthAttemptStatus }>(
        host,
        'mcpServers.oauth.finish',
        {
          attemptId: attempt.attemptId,
          redirect: redirect.trim()
        }
      )
      setRedirect('')
      if (status === 'signed-in') {
        onClose()
      }
    })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {translate('components.settings.mcpServers.oauth.title', 'Sign in to {{name}}', {
              name: server.name
            })}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.settings.mcpServers.oauth.description',
              'Quirky saves the sign-in on the MCP server’s host and supplies it to agents through the host bridge.'
            )}
          </DialogDescription>
        </DialogHeader>
        {!attempt ? (
          <div className="flex flex-col gap-2">
            <Label htmlFor="mcp-oauth-issuer">
              {translate(
                'components.settings.mcpServers.oauth.issuer',
                'Authorization server (optional)'
              )}
            </Label>
            <Input
              id="mcp-oauth-issuer"
              value={issuer}
              onChange={(event) => setIssuer(event.target.value)}
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.settings.mcpServers.oauth.issuerHint',
                'Leave blank when the provider signs in on the same site as the MCP server.'
              )}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={openBrowser}>
              {translate('accounts.pairedSignIn.open', 'Open sign-in page')}
            </Button>
            <Label htmlFor="mcp-oauth-response">
              {translate('components.settings.mcpServers.oauth.response', 'Callback address')}
            </Label>
            <Input
              id="mcp-oauth-response"
              type="password"
              autoComplete="off"
              value={redirect}
              onChange={(event) => setRedirect(event.target.value)}
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.settings.mcpServers.oauth.responseHint',
                'If the browser cannot reach Quirky after sign-in, copy the full address from the browser and paste it here.'
              )}
            </p>
          </div>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {translate('common.cancel', 'Cancel')}
          </Button>
          {!attempt ? (
            <Button type="button" disabled={busy} onClick={start}>
              {translate('components.settings.mcpServers.oauth.start', 'Prepare sign-in')}
            </Button>
          ) : (
            <Button type="button" disabled={busy || !redirect.trim()} onClick={submit}>
              {translate('components.settings.mcpServers.oauth.finish', 'Finish sign-in')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
