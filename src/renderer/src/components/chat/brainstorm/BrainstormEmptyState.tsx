import { translate } from '@/i18n/i18n'

/** The new brainstorm chat before its first message: what to type, and what happens next. */
export function BrainstormEmptyState(): React.JSX.Element {
  return (
    <section
      data-brainstorm-empty=""
      className="flex max-w-xl flex-col gap-1 rounded-lg border border-border bg-card px-4 py-3 text-card-foreground"
    >
      <h3 className="text-sm font-semibold">
        {translate('components.chat.brainstorm.emptyTitle', 'What do you want to brainstorm?')}
      </h3>
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.chat.brainstorm.emptyBody',
          'Describe the idea in a sentence or two. The agent reads the project first, then asks its first questions here.'
        )}
      </p>
    </section>
  )
}
