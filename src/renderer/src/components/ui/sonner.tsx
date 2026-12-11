import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon
} from 'lucide-react'
import { useRef, type SyntheticEvent } from 'react'
import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import {
  NOTIFICATION_CARD_STACK_BOTTOM,
  NOTIFICATION_CARD_STACK_HEIGHT_VAR
} from '@/lib/notification-card-stack-height'
import { useNotificationCardLayoutVarReader } from '@/lib/notification-card-layout-vars'
import { isModalOverlayOpen } from './modal-overlay-state'
import { useToasterModalLayer } from './toaster-modal-layer'

function blockModalToastInteraction(event: SyntheticEvent): void {
  const target = event.target
  if (
    target instanceof Element &&
    target.closest('[data-sonner-toast]') !== null &&
    target.closest('[data-close-button]') === null &&
    isModalOverlayOpen(target.ownerDocument.body)
  ) {
    event.preventDefault()
    event.stopPropagation()
  }
}

// Clear the status bar, then any notification cards in this corner, at both breakpoints; 1rem is the cards' right edge.
const TOASTER_OFFSET = {
  // Keep top toast controls below the titlebar's fixed window controls.
  top: 'calc(var(--app-titlebar-height) + 1rem)',
  bottom: `calc(${NOTIFICATION_CARD_STACK_BOTTOM} + env(safe-area-inset-bottom, 0px) + var(${NOTIFICATION_CARD_STACK_HEIGHT_VAR}, 0px))`,
  right: '1rem'
}

const Toaster = ({ toastOptions, ...props }: ToasterProps) => {
  const theme = useAppStore((s) => s.settings?.theme) || 'system'
  const wrapperRef = useRef<HTMLDivElement>(null)
  useNotificationCardLayoutVarReader(wrapperRef)
  const { raised } = useToasterModalLayer(wrapperRef)
  // Lowered behind a modal, toasts keep a close-only gate; raised, their actions run.
  const gateModalToastInteraction = raised ? undefined : blockModalToastInteraction

  return (
    <div
      ref={wrapperRef}
      data-toasts-raised={raised ? '' : undefined}
      onPointerDownCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-close-button]') &&
          isModalOverlayOpen(event.target.ownerDocument.body)
        ) {
          // Dismissing a toast must not reach the backdrop or move modal focus.
          event.preventDefault()
          event.stopPropagation()
        } else {
          gateModalToastInteraction?.(event)
        }
      }}
      onClickCapture={gateModalToastInteraction}
      onAuxClickCapture={gateModalToastInteraction}
      onContextMenuCapture={gateModalToastInteraction}
    >
      <Sonner
        theme={theme as ToasterProps['theme']}
        position="bottom-right"
        offset={TOASTER_OFFSET}
        mobileOffset={TOASTER_OFFSET}
        className="toaster group"
        toastOptions={{
          ...toastOptions,
          classNames: {
            ...toastOptions?.classNames,
            warning: cn('border-l-2! border-l-agent-question!', toastOptions?.classNames?.warning)
          }
        }}
        icons={{
          success: <CircleCheckIcon className="size-4" />,
          info: <InfoIcon className="size-4" />,
          warning: <TriangleAlertIcon className="size-4" />,
          error: <OctagonXIcon className="size-4" />,
          loading: <Loader2Icon className="size-4 animate-spin" />
        }}
        style={
          {
            '--normal-bg': 'var(--popover)',
            '--normal-text': 'var(--popover-foreground)',
            '--normal-border': 'var(--border)',
            '--border-radius': 'var(--radius)',
            '--width': 'min(26rem, calc(100vw - 2rem))'
          } as React.CSSProperties
        }
        {...props}
      />
    </div>
  )
}

export { Toaster }
