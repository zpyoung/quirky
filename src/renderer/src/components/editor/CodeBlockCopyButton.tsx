import React, { useMemo } from 'react'
import { Copy, Check } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useClipboardTextCopyFeedback } from '@/hooks/use-clipboard-text-copy-feedback'

type CodeBlockCopyButtonProps = React.HTMLAttributes<HTMLPreElement> & {
  children?: React.ReactNode
}

export default function CodeBlockCopyButton({
  children,
  ...props
}: CodeBlockCopyButtonProps): React.JSX.Element {
  const text = useMemo(() => extractText(children), [children])
  const { copyText, status } = useClipboardTextCopyFeedback(text)
  const copied = status === 'copied'

  return (
    <div className="code-block-wrapper">
      <pre {...props}>{children}</pre>
      <button
        type="button"
        className="code-block-copy-btn"
        onClick={() => void copyText()}
        aria-label={translate('auto.components.editor.CodeBlockCopyButton.1f9f4def45', 'Copy code')}
        title={translate('auto.components.editor.CodeBlockCopyButton.1f9f4def45', 'Copy code')}
      >
        {copied ? (
          <>
            <Check size={14} />
            <span className="code-block-copy-label">
              {translate('auto.components.editor.CodeBlockCopyButton.28921f5bf9', 'Copied')}
            </span>
          </>
        ) : (
          <Copy size={14} />
        )}
      </button>
    </div>
  )
}

/** The plain source react-markdown rendered inside `<pre>`, so the clipboard gets no markup. */
function extractText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
  if (Array.isArray(node)) {
    return node.map(extractText).join('')
  }
  if (React.isValidElement(node) && node.props) {
    return extractText((node.props as { children?: React.ReactNode }).children)
  }
  return ''
}
