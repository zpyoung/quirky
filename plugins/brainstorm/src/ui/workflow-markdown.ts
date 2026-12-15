import { Lexer, type MarkedToken, type Token, type Tokens } from 'marked'

function appendTableRow(row: HTMLTableRowElement, cells: Tokens.TableCell[], header = false) {
  for (const cell of cells) {
    const node = document.createElement(header ? 'th' : 'td')
    if (header) {
      node.scope = 'col'
    }
    if (cell.align) {
      node.style.textAlign = cell.align
    }
    appendTokens(node, cell.tokens)
    row.append(node)
  }
}

function appendTokens(parent: HTMLElement, tokens: readonly Token[]) {
  for (const item of tokens) {
    // SAFETY: The built-in Lexer has no extensions here, so all tokens are built in.
    const token = item as MarkedToken
    switch (token.type) {
      case 'paragraph':
      case 'blockquote':
      case 'heading':
      case 'strong':
      case 'em':
      case 'del': {
        const tag =
          token.type === 'paragraph'
            ? 'p'
            : token.type === 'heading'
              ? `h${Math.min(token.depth + 2, 6)}`
              : token.type
        const node = document.createElement(tag)
        appendTokens(node, token.tokens)
        parent.append(node)
        break
      }
      case 'codespan':
      case 'code': {
        const code = document.createElement('code')
        code.textContent = token.text
        if (token.type === 'code') {
          const pre = document.createElement('pre')
          pre.append(code)
          parent.append(pre)
        } else {
          parent.append(code)
        }
        break
      }
      case 'list': {
        const list = token.ordered ? document.createElement('ol') : document.createElement('ul')
        if (list instanceof HTMLOListElement && typeof token.start === 'number') {
          list.start = token.start
        }
        for (const item of token.items) {
          const li = document.createElement('li')
          appendTokens(li, item.tokens)
          list.append(li)
        }
        parent.append(list)
        break
      }
      case 'table': {
        const table = document.createElement('table')
        appendTableRow(table.createTHead().insertRow(), token.header, true)
        const body = table.createTBody()
        for (const row of token.rows) {
          appendTableRow(body.insertRow(), row)
        }
        parent.append(table)
        break
      }
      case 'checkbox': {
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.checked = token.checked
        checkbox.disabled = true
        checkbox.setAttribute('aria-label', 'Task')
        parent.append(checkbox, ' ')
        break
      }
      case 'br':
      case 'hr':
        parent.append(document.createElement(token.type))
        break
      case 'text':
      case 'escape':
        if ('tokens' in token && token.tokens) {
          appendTokens(parent, token.tokens)
        } else {
          parent.append(token.text)
        }
        break
      case 'space':
        break
      default:
        // Interactive Markdown belongs in native chat. Never interpret those tokens as markup.
        parent.append(token.raw)
    }
  }
}

export function workflowMarkdown(text: string) {
  const prose = document.createElement('div')
  prose.className = 'workflow-prose'
  appendTokens(prose, Lexer.lex(text, { gfm: true, breaks: true }))
  return prose
}
