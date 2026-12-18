import { describe, expect, it } from 'vitest'
import { inboundMailHtml } from '../../server/utils/inbound-mail-html'
import { plainMailBody } from '../../shared/mail-content'

const original = (html: string) => new TextEncoder().encode([
  'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary=mail', '',
  '--mail', 'Content-Type: text/plain', '', 'Click here',
  '--mail', 'Content-Type: text/html', '', html, '--mail--',
].join('\r\n'))

describe('reading saved inbound email', () => {
  it('recovers the invitation from the original even when the stored text has no URL', async () => {
    const html = '<table><tr><td style="background-color:#4285f4;padding:20px">Click <a href="https://example.org/invite?a=1&amp;b=2">here</a></td></tr></table>'
    expect(plainMailBody('Click here', html)).toBe('Click here')
    const body = await inboundMailHtml(original(html))
    expect(body).toContain('<table>')
    expect(body).toContain('background-color:#4285f4')
    expect(body).toContain('href="https://example.org/invite?a=1&amp;b=2"')
    expect(body).toContain('target="_blank"')
    expect(body).toContain('rel="noopener noreferrer"')
  })

  it('drops active content, tracking and navigation outside explicit links', async () => {
    const body = await inboundMailHtml(original(`
      <head><base href="https://bad.test"><meta http-equiv="refresh" content="0;url=https://bad.test"></head>
      <style>@import "https://bad.test";</style><script>alert(1)</script>
      <iframe src="https://bad.test"></iframe><form><input name="secret"></form>
      <img src="https://bad.test" srcset="https://bad.test" onerror="alert(1)" alt="Company">
      <div style="background:url(https://bad.test);position:fixed;color:red" onclick="alert(1)">Read</div>
      <a href="jav&#x09;ascript:alert(1)">one</a><a href="//bad.test">two</a>
      <a href="/api/test">three</a><a href="data:text/html,test">four</a>
      <a href="mailto:hello@example.org" ping="https://bad.test" target="_top">Contact</a>`))
    expect(body).toContain('mailto:hello@example.org')
    expect(body).toContain('Company')
    expect(body).toContain('color:red')
    expect(body).not.toMatch(/bad\.test|alert|fixed|onclick|onerror|ping=|_top|\/api|data:|<\/?(?:script|style|form|input|base|meta|iframe)/iu)
  })

  it('renders only raster images referenced by Content-ID, without exposing other attachments', async () => {
    const html = await inboundMailHtml(new TextEncoder().encode([
      'MIME-Version: 1.0', 'Content-Type: multipart/related; boundary=test', '',
      '--test', 'Content-Type: text/html', '', '<img src="cid:logo"><img src="cid:fake" alt="Fallback">',
      '--test', 'Content-Type: image/png', 'Content-ID: <logo>', 'Content-Transfer-Encoding: base64', '',
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7foAAAAASUVORK5CYII=',
      '--test', 'Content-Type: image/png', 'Content-ID: <fake>', '', '<svg onload="alert(1)"></svg>', '--test--',
    ].join('\r\n')))
    expect(html).toContain('src="data:image/png;base64,iVBOR')
    expect(html).toContain('Fallback')
    expect(html).not.toMatch(/cid:|svg|alert/u)
  })

  it('keeps the text view for plain messages and empty HTML alternatives', async () => {
    expect(await inboundMailHtml(new TextEncoder().encode('Content-Type: text/plain\r\n\r\nHello'))).toBeNull()
    expect(await inboundMailHtml(original('<script>console.log(1)</script>'))).toBeNull()
    expect(await inboundMailHtml(original('<table><tr><td> </td></tr></table>'))).toBeNull()
    expect(await inboundMailHtml(original('<p>&lt;button&gt;</p>'))).toBe('<p>&lt;button&gt;</p>')
  })
})
