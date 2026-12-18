import { compile } from 'html-to-text'

const MAX_BODY_LENGTH = 200_000
const TRUNCATED = '\n\n[Message truncated by Zugoid]'
let htmlToText: ReturnType<typeof compile> | undefined
const parser = () => htmlToText ??= compile({
  wordwrap: false,
  limits: { maxInputLength: MAX_BODY_LENGTH, maxDepth: 100, maxChildNodes: 10_000 },
  selectors: [
    { selector: 'img', format: 'skip' },
    { selector: 'style', format: 'skip' },
    { selector: 'script', format: 'skip' },
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(selector => ({ selector, options: { uppercase: false } })),
  ],
})

/** Some senders put an entire HTML layout in their text/plain MIME part (or a truncated preview of one). */
function isHtmlLayout(content: string): boolean {
  const trimmed = content
    .replace(/^\s*(?:<\?xml\b[^>]*\?>\s*)+/iu, '')
    .replace(/^\s*(?:<!--[\s\S]*?-->\s*)+/u, '')
    .replace(/^\s*<!doctype\s+html\b[^>]*>\s*/iu, '')
  if (!/^<(?:html|head|body|table|div|center|style|meta)\b[^>]*>/iu.test(trimmed)) return false
  if (/<\/(?:html|head|body|table|div|center|style)>/iu.test(trimmed)) return true
  const structuralTags = trimmed.match(/<(?:html|head|body|table|tbody|tr|td|div|p|meta|style|link|center|title)\b/giu)
  return (structuralTags?.length ?? 0) >= 2
}

function convertHtml(content: string): string {
  const text = parser()(content.slice(0, MAX_BODY_LENGTH)).trim()
  return text.slice(0, MAX_BODY_LENGTH) + (content.length > MAX_BODY_LENGTH || text.length > MAX_BODY_LENGTH ? TRUNCATED : '')
}

/** Returns text only: callers must continue rendering it as escaped text. */
export function readableMailContent(content: string): string {
  if (isHtmlLayout(content)) return convertHtml(content)
  // Some text alternatives contain Outlook conditional comments between lines.
  return content.replace(/<!--\[if [^\]\r\n]+\]>(?:<!)?-->|<!--<!\[endif\]-->/giu, '')
}

export function plainMailBody(text: string | undefined, html: string | undefined): string {
  const body = (text?.trim() ? readableMailContent(text) : html ? convertHtml(html) : '').replace(/\r\n/gu, '\n').trim()
  return body.length <= MAX_BODY_LENGTH ? body : body.slice(0, MAX_BODY_LENGTH) + TRUNCATED
}
