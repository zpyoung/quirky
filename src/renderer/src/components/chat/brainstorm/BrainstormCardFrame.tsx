import { BrainstormMarkdown } from './BrainstormMarkdown'

/** The open step's card: title, the agent's intro, the body, and the actions along the bottom. */
export function BrainstormCardFrame({
  stepId,
  title,
  meta,
  introMd,
  footer,
  children
}: {
  stepId: string
  title: string
  meta?: string
  introMd?: string
  footer?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      aria-label={title}
      data-brainstorm-step={stepId}
      data-brainstorm-state="open"
      className="flex min-w-0 flex-col rounded-lg border border-primary bg-card text-card-foreground"
    >
      <header className="flex flex-col gap-1 px-4 pt-3">
        <h3 className="text-sm font-semibold">
          {title}
          {meta ? (
            <span className="ml-1 text-xs font-normal text-muted-foreground">· {meta}</span>
          ) : null}
        </h3>
        {introMd ? (
          <div className="text-muted-foreground">
            <BrainstormMarkdown text={introMd} />
          </div>
        ) : null}
      </header>
      <div className="flex min-w-0 flex-col gap-3 px-4 py-3">{children}</div>
      {footer ? (
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2">
          {footer}
        </footer>
      ) : null}
    </section>
  )
}
