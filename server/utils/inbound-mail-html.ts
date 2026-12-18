import { Buffer } from 'node:buffer'
import type { Attachment } from 'postal-mime'
import sanitizeHtml from 'sanitize-html'
import { sniffMime } from '../../shared/mime'

// Keep the inline typography and table layout of transactional mail. No sender
// stylesheets, external resources, positioning over the Client or CSS functions
// other than literal colours. The Client adds a separate sandbox and CSP.
const properties = [
  'background', 'background-color', 'color', 'display', 'direction', 'vertical-align',
  'border', 'border-color', 'border-radius', 'border-style', 'border-width', 'border-collapse', 'border-spacing',
  'font', 'font-family', 'font-size', 'font-style', 'font-weight', 'letter-spacing', 'line-height',
  'text-align', 'text-decoration', 'text-transform', 'white-space', 'word-break',
  'width', 'max-width', 'height', 'margin', 'padding',
  ...['top', 'bottom', 'left', 'right'].flatMap(side => ['padding', 'margin', 'border'].map(name => `${name}-${side}`)),
]
const literal = /^[\w\s#%.,'"/-]{1,256}$|^rgba?\([\d\s.,%]+\)$/iu
const styles = Object.fromEntries(properties.map(name => [name, [literal]]))

function inlineImages(attachments: Attachment[]) {
  const images = new Map<string, string>()
  let remaining = 1024 * 1024
  for (const part of attachments) {
    if (!part.contentId || typeof part.content === 'string' || part.content.byteLength > remaining) continue
    const bytes = new Uint8Array(part.content)
    const mime = sniffMime(bytes, '')
    if (!mime || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime)) continue
    remaining -= bytes.length
    images.set(part.contentId.replace(/^<|>$/gu, ''), `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`)
  }
  return images
}

/** Parse the saved MIME, including mail received before the HTML reader existed. */
export async function inboundMailHtml(raw: ArrayBuffer | Uint8Array): Promise<string | null> {
  const { default: PostalMime } = await import('postal-mime')
  const { html, attachments } = await PostalMime.parse(raw)
  if (!html?.trim() || html.length > 500_000) return null
  const images = inlineImages(attachments)
  let imageBudget = 1_500_000
  let hasText = false
  const body = sanitizeHtml(html, {
    textFilter(text) {
      if (text.trim()) hasText = true
      return text
    },
    nestingLimit: 80,
    allowedTags: [
      'div', 'span', 'p', 'br', 'hr', 'center', 'font', 'strong', 'em', 'b', 'i', 'u', 's', 'del', 'sup', 'sub',
      'a', 'img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ol', 'ul', 'li', 'pre', 'code', 'blockquote',
      'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'colgroup', 'col',
    ],
    nonTextTags: ['head', 'style', 'script', 'template', 'textarea', 'option', 'iframe', 'svg', 'math', 'object'],
    allowedAttributes: {
      '*': ['style', 'dir', 'lang', 'align', 'valign', 'bgcolor', 'width', 'height'],
      a: ['href', 'target', 'rel'], img: ['src', 'alt'], font: ['color', 'face', 'size'], ol: ['start'],
      table: ['border', 'cellpadding', 'cellspacing'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'],
    },
    allowedStyles: { '*': styles },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowedSchemesByTag: { img: ['data'] },
    allowProtocolRelative: false,
    transformTags: {
      body: 'div',
      a: (_, attrs) => {
        const href = attrs.href?.trim()
        if (!href || !/^(?:https?:\/\/|mailto:)\S+$/iu.test(href) || !URL.canParse(href)) {
          return { tagName: 'span', attribs: attrs }
        }
        return { tagName: 'a', attribs: { ...attrs, href, target: '_blank', rel: 'noopener noreferrer' } }
      },
      img: (_, attrs) => {
        const src = attrs.src?.startsWith('cid:') && images.get(attrs.src.slice(4))
        if (src && src.length <= imageBudget) {
          imageBudget -= src.length
          return { tagName: 'img', attribs: { ...attrs, src } }
        }
        return { tagName: 'span', attribs: {}, text: attrs.alt || '' }
      },
    },
  }).trim()
  return hasText || body.includes('<img ') || body.includes('<a ') ? body : null
}
