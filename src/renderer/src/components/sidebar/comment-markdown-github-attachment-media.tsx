import React from 'react'
import type { CommentMarkdownLinkClickHandler } from './comment-markdown-element-renderers'

export const InsideMarkdownAnchorContext = React.createContext(false)

export function isGitHubUserAttachmentUrl(href: string | undefined): href is string {
  if (!href) {
    return false
  }
  try {
    const url = new URL(href)
    return (
      url.protocol === 'https:' &&
      url.hostname === 'github.com' &&
      url.pathname.startsWith('/user-attachments/assets/')
    )
  } catch {
    return false
  }
}

function isBareAutolink(children: React.ReactNode, href: string): boolean {
  const text = React.Children.toArray(children).join('').trim()
  return text === href
}

export function isGitHubUserAttachmentVideoLink(
  href: string | undefined,
  children: React.ReactNode
): href is string {
  return isGitHubUserAttachmentUrl(href) && isBareAutolink(children, href)
}

// Shared fallback link for attachments that can't render inline (see the image
// note below on why load failures drop to a session-scoped link).
export function AttachmentFallbackLink({
  href,
  children,
  onLinkClick,
  className = 'break-all text-primary underline underline-offset-2 hover:text-primary/80'
}: {
  href: string
  children: React.ReactNode
  onLinkClick?: CommentMarkdownLinkClickHandler
  className?: string
}): React.ReactElement {
  if (React.useContext(InsideMarkdownAnchorContext)) {
    return <span>{children}</span>
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={className}
      onClick={(event) => {
        event.stopPropagation()
        onLinkClick?.(event, href)
      }}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.stopPropagation()
          onLinkClick?.(event, href)
        }
      }}
    >
      {children}
    </a>
  )
}

export function GitHubUserAttachmentVideo({
  href,
  children,
  onLinkClick
}: {
  href: string
  children: React.ReactNode
  onLinkClick?: CommentMarkdownLinkClickHandler
}): React.ReactElement {
  const [failed, setFailed] = React.useState(false)

  if (failed) {
    return (
      <AttachmentFallbackLink href={href} onLinkClick={onLinkClick}>
        {children}
      </AttachmentFallbackLink>
    )
  }

  return (
    <video
      src={href}
      controls
      preload="metadata"
      playsInline
      className="my-3 max-h-[28rem] max-w-full rounded-md bg-black/80 outline outline-1 outline-black/10 dark:outline-white/10"
      onClick={(e) => e.stopPropagation()}
      onError={() => setFailed(true)}
    >
      <AttachmentFallbackLink href={href} onLinkClick={onLinkClick}>
        {children}
      </AttachmentFallbackLink>
    </video>
  )
}

export function GitHubUserAttachmentImage({
  src,
  alt,
  onLinkClick
}: {
  src: string
  alt: string | undefined
  onLinkClick?: CommentMarkdownLinkClickHandler
}): React.ReactElement {
  const [failed, setFailed] = React.useState(false)
  const label = alt?.trim() || src

  // Why: private-repo attachment images can't load cross-origin without the
  // user's GitHub session cookies, so wrap in a top-level link (opening the
  // URL where that session exists) and drop to a text link on load error.
  if (failed) {
    return (
      <AttachmentFallbackLink href={src} onLinkClick={onLinkClick}>
        {label}
      </AttachmentFallbackLink>
    )
  }

  return (
    <AttachmentFallbackLink
      href={src}
      onLinkClick={onLinkClick}
      className="inline-block max-w-full"
    >
      <img
        src={src}
        alt={alt ?? ''}
        className="my-3 max-h-96 max-w-full rounded-md object-contain outline outline-1 outline-black/10 dark:outline-white/10"
        onError={() => setFailed(true)}
      />
    </AttachmentFallbackLink>
  )
}
