import { describe, expect, it } from 'vitest'
import { plainMailBody, readableMailContent } from '../../shared/mail-content'
import { splitMailQuote } from '../../shared/mail-quotes'
import { mailThreadDto } from '../../server/utils/mail-data'

describe('mail text bodies', () => {
  it('keeps genuine plain text, angle brackets, and code examples intact', () => {
    const text = 'Contact <person@example.com>\n2 < 3 & 5 > 4\nUse <strong>text</strong>.'
    expect(plainMailBody(text, '<p>Other version</p>')).toBe(text)
    expect(readableMailContent(text)).toBe(text)
  })

  it('converts an HTML-only fallback with paragraphs, entities, and useful link URLs', () => {
    expect(plainMailBody('   ', '<h2>Welcome</h2><p>Grow &amp; sell &#x1f680;.</p><p><a href="https://example.com/start">Start here</a></p>'))
      .toBe('Welcome\n\nGrow & sell 🚀.\n\nStart here [https://example.com/start]')
  })

  it('omits scripts, styles, and image tracking URLs and returns escaped text for the view', () => {
    const html = '<!doctype html><html><head><style>body { color:red }</style></head><body><script>alert(1)</script><p>&lt;script&gt;example&lt;/script&gt;</p><img src="https://example.com/track"></body></html>'
    expect(readableMailContent(html)).toBe('<script>example</script>')
  })

  it('converts XML-prefixed and truncated HTML layouts such as transactional emails', () => {
    const appleMail = '<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><meta charset="utf-8"><style>.a{color:red}</style></head><body><table><tr><td>Welcome to the Apple Developer Program.</td></tr>'
    expect(readableMailContent(appleMail)).toBe('Welcome to the Apple Developer Program.')
    const row = { channelId: 'thread', mailboxChannelId: 'mailbox', subject: 'Welcome', status: 'inbox' as const, participantsJson: '[]', lastMessageAt: '2026-10-14T00:00:00Z', preview: appleMail, previewInbound: true }
    expect(mailThreadDto(row).preview).toBe('Welcome to the Apple Developer Program.')
  })

  it('cleans mail-client comments and tracking links out of inbound previews', () => {
    const preview = 'Your account <!--[if !mso]><!--> <!--[if false]><!--> Review <https://example.com/tracking> today'
    const row = { channelId: 'thread', mailboxChannelId: 'mailbox', subject: 'Hi', status: 'inbox' as const, participantsJson: '[]', lastMessageAt: '', preview }
    expect(mailThreadDto({ ...row, previewInbound: true }).preview).toBe('Your account Review today')
    expect(mailThreadDto(row).preview).toBe(preview)
  })

  it('keeps the body limit and truncation notice for text and HTML', () => {
    for (const text of ['x'.repeat(200_001), `<table><tr><td>${'x'.repeat(200_001)}</td></tr></table>`]) {
      const body = plainMailBody(text, undefined)
      expect(body).toContain('[Message truncated by Zugoid]')
      expect(body.length).toBeLessThanOrEqual(200_000 + '\n\n[Message truncated by Zugoid]'.length)
    }
  })

  it('preserves markup written in outbound mail and internal note previews', () => {
    const preview = '<div>Example HTML</div>'
    const row = { channelId: 'thread', mailboxChannelId: 'mailbox', subject: 'Example', status: 'inbox' as const, participantsJson: '[]', lastMessageAt: '2026-10-14T00:00:00Z', preview }
    expect(mailThreadDto(row).preview).toBe(preview)
    expect(mailThreadDto({ ...row, previewInbound: true }).preview).toBe('Example HTML')
  })
})

describe('mail quote display', () => {
  it('separates a quoted tail from HTML or plain text and keeps the text available', () => {
    const plain = 'Thanks!\r\n\r\nOn Tuesday, Alex wrote:\r\n> Previous text\r\n>> Earlier text'
    expect(splitMailQuote(plain)).toEqual({
      body: 'Thanks!', quote: 'On Tuesday, Alex wrote:\n> Previous text\n>> Earlier text',
    })
    const html = plainMailBody(undefined, '<p>Thanks!</p><blockquote><p>Previous text</p></blockquote>')
    expect(splitMailQuote(html)).toEqual({ body: 'Thanks!', quote: '> Previous text' })
  })

  it('folds a delimited original message with a mail header', () => {
    const quote = '-----Original Message-----\nFrom: Alex <alex@example.net>\nSubject: Question\n\nPrevious text'
    expect(splitMailQuote(`Thanks!\n\n${quote}`)).toEqual({ body: 'Thanks!', quote })
  })

  it.each([
    '> Only quoted text',
    'On Tuesday, Alex wrote:\n> Only quoted text',
    '> Question\n\nA reply below the quote',
    'Some text\n-----Original Message-----\nMore text with no header',
  ])('leaves the original visible when a quoted tail cannot be separated: %s', (body) => {
    expect(splitMailQuote(body)).toEqual({ body, quote: '' })
  })
})
