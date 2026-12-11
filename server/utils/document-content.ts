import sanitizeHtml from 'sanitize-html'
import { marked } from 'marked'
import { compile } from 'html-to-text'
import { DOCUMENT_CONTENT_MAX } from '../../shared/documents'
import { pageEmbed, pageEmbedAttributes } from '../../shared/page-embeds'
import { fail } from './cf'

/** Images in pages load from this Server only, matching CSP `img-src 'self'`. */
const SAFE_IMAGE_SRC = /^\/api\/(?:item-files|media|files)\/[\w./%-]+$/iu
const SAFE_IMAGE_WIDTH = /^(?:full|(?:[2-9]\d|100)%)$/u
const SAFE_IMAGE_ALIGN = new Set(['left', 'center', 'right'])
const SAFE_CALLOUT_COLORS = new Set(['neutral', 'blue', 'amber', 'green', 'red', 'purple'])
const documentText = compile({ wordwrap: false })

export function hasDocumentContent(content: string): boolean {
  return /<(?:img\b|section\b[^>]*\bdata-zugoid-embed\s*=)/iu.test(content) || Boolean(documentText(content).trim())
}

/** Only formatting understood by the document editor crosses the storage boundary. */
export function sanitizeDocumentHtml(content: string): string {
  const html = sanitizeHtml(content, {
    allowedTags: [
      'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'mark', 'a', 'span',
      'ul', 'ol', 'li', 'label', 'input', 'div', 'details', 'summary',
      'blockquote', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
      'img', 'figure', 'figcaption',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col',
      'section',
    ],
    allowedAttributes: {
      a: ['href', 'title', 'rel'],
      ol: ['start'],
      ul: ['data-type'],
      li: ['data-type', 'data-checked'],
      input: ['type', 'checked'],
      span: ['data-type', 'data-id', 'data-label', 'data-mention-suggestion-char'],
      div: ['data-callout', 'data-callout-color', 'data-toggle-body'],
      details: ['data-toggle', 'open'],
      img: ['src', 'alt', 'title', 'width', 'height', 'data-attachment-id', 'data-width', 'data-align', 'data-caption'],
      th: ['colspan', 'rowspan'],
      td: ['colspan', 'rowspan'],
      section: ['data-zugoid-embed', 'data-resource-id', 'data-view-id'],
    },
    allowedSchemes: ['https', 'http', 'mailto', 'tel'],
    allowProtocolRelative: false,
    nonTextTags: ['script', 'style', 'textarea', 'option', 'template', 'iframe', 'svg', 'math'],
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }),
      img: (tagName, attributes) => {
        const src = (attributes.src || '').trim()
        if (!SAFE_IMAGE_SRC.test(src)) return { tagName: 'span', attribs: {} }
        const attribs: Record<string, string> = { src }
        if (attributes.alt) attribs.alt = attributes.alt
        if (attributes.title) attribs.title = attributes.title
        if (attributes['data-attachment-id']) attribs['data-attachment-id'] = attributes['data-attachment-id']
        if (attributes['data-width'] && SAFE_IMAGE_WIDTH.test(attributes['data-width'].trim())) {
          attribs['data-width'] = attributes['data-width'].trim()
        }
        if (attributes['data-align'] && SAFE_IMAGE_ALIGN.has(attributes['data-align'].trim())) {
          attribs['data-align'] = attributes['data-align'].trim()
        }
        if (attributes['data-caption']) {
          attribs['data-caption'] = attributes['data-caption'].slice(0, 300)
        }
        return { tagName, attribs }
      },
      input: (tagName, attributes) => {
        if (attributes.type !== 'checkbox') return { tagName: 'span', attribs: {} }
        return { tagName, attribs: { type: 'checkbox', ...(attributes.checked !== undefined ? { checked: 'checked' } : {}) } }
      },
      div: (tagName, attributes) => {
        const attribs: Record<string, string> = {}
        if ('data-callout' in attributes) {
          attribs['data-callout'] = ''
          const color = attributes['data-callout-color'] || 'neutral'
          attribs['data-callout-color'] = SAFE_CALLOUT_COLORS.has(color) ? color : 'neutral'
        }
        if ('data-toggle-body' in attributes) attribs['data-toggle-body'] = ''
        return { tagName, attribs }
      },
      span: (tagName, attributes) => {
        if (attributes['data-type'] === 'mention') {
          const attribs: Record<string, string> = { 'data-type': 'mention' }
          if (attributes['data-id']) attribs['data-id'] = attributes['data-id']
          if (attributes['data-label']) attribs['data-label'] = attributes['data-label']
          if (attributes['data-mention-suggestion-char']) attribs['data-mention-suggestion-char'] = attributes['data-mention-suggestion-char']
          return { tagName, attribs }
        }
        return { tagName, attribs: {} }
      },
      section: (tagName, attributes) => {
        const embed = pageEmbed(attributes['data-zugoid-embed'], attributes['data-resource-id'], attributes['data-view-id'])
        return embed ? { tagName, attribs: pageEmbedAttributes(embed) } : { tagName: 'div', attribs: {} }
      },
    },
  })
  if (html.length > DOCUMENT_CONTENT_MAX) fail(400, 'document_too_large', 'Document content exceeds the supported size')
  return html
}

export function documentInputHtml(content: string, format: 'html' | 'markdown' = 'html'): string {
  return sanitizeDocumentHtml(format === 'markdown' ? marked.parse(content, { async: false }) : content)
}

/** Only export uses Turndown and its DOM, so a Worker starting for anything else does not load them. */
export async function documentMarkdown(content: string): Promise<string> {
  const { default: TurndownService } = await import('turndown')
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' })
  td.addRule('taskListItem', {
    filter: node => node.nodeName === 'LI' && node.getAttribute('data-type') === 'taskItem',
    replacement: (text, node) => {
      const checked = 'getAttribute' in node && node.getAttribute('data-checked') === 'true'
      return `- [${checked ? 'x' : ' '}] ${text.trim()}\n`
    },
  })
  td.addRule('callout', {
    filter: node => node.nodeName === 'DIV' && node.hasAttribute('data-callout'),
    replacement: text => `\n> ${text.trim().replace(/\n/gu, '\n> ')}\n\n`,
  })
  return td.turndown(sanitizeDocumentHtml(content))
}
