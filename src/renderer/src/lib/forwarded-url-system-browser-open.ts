import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { PortForwardEntry } from '../../../shared/ssh-types'
import type { ForwardedUrlOpenRequest } from '../../../shared/forwarded-url-open'

function showOpenFailure(url: string): void {
  toast.error(
    translate(
      'auto.lib.workspace.ports.forwardedUrl.openFailed',
      "Couldn't open {{address}} in your default browser.",
      { address: new URL(url).host }
    )
  )
}

/** Opens `url`, which names `forward`'s local port, in the system browser; returns the URL opened,
 *  or null once the launch failed (already reported). */
export async function openForwardedUrlInSystemBrowser(
  url: string,
  forward: PortForwardEntry,
  forwardKind: ForwardedUrlOpenRequest['forwardKind']
): Promise<string | null> {
  const open = window.api.shell.openForwardedUrl
  try {
    if (!open) {
      await window.api.shell.openUrl(url)
      return url
    }
    const result = await open({
      url,
      forwardKind,
      connectionId: forward.connectionId,
      forwardId: forward.id,
      localPort: forward.localPort,
      remoteHost: forward.remoteHost,
      remotePort: forward.remotePort
    })
    if (!result.opened) {
      showOpenFailure(url)
      return null
    }
    if (result.movedToIpv4) {
      toast.info(
        translate(
          'auto.lib.workspace.ports.forwardedUrl.openedIpv4',
          'Opened 127.0.0.1:{{port}} instead of localhost',
          { port: forward.localPort }
        ),
        {
          description: translate(
            'auto.lib.workspace.ports.forwardedUrl.openedIpv4Reason',
            'Another app on this computer uses localhost:{{port}}.',
            { port: forward.localPort }
          )
        }
      )
    }
    return result.url
  } catch {
    showOpenFailure(url)
    return null
  }
}
