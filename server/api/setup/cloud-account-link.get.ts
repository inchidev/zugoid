import { readAppBranding } from '../../../shared/app-branding'
import { escapeHtml } from '../../../shared/markdown'
import { getServerId } from '../../../shared/server-id'
import { currentUser } from '../../utils/auth'
import { cf, fail } from '../../utils/cf'
import { accountLinkConfirmationPath, accountLinkInput, requireAccountLinkSite } from '../../utils/cloud-account-link'
import { requireHumanMember } from '../../utils/guards'
import { publicServerAppearance } from '../../utils/server-appearance'
import { parseBody } from '../../utils/validate'

// This document is served from /api/ so even an older service worker sends the navigation to the Server.
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const { challenge, site } = parseBody(accountLinkInput, getQuery(event))
  requireAccountLinkSite(env, site)
  setHeaders(event, {
    'Cache-Control': 'no-store',
    'Content-Type': 'text/html; charset=utf-8',
    // Chromium also applies form-action to the POST's redirect back to /create.
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${site}/create; frame-ancestors 'none'; base-uri 'none'`,
    // Keep a same-origin form's Origin header without sending the challenge in Referer.
    'Referrer-Policy': 'strict-origin',
  })
  const user = await currentUser(event)
  if (user) {
    const member = await requireHumanMember(event, await getServerId(env.DB))
    if (!member.isOwner) fail(403, 'forbidden', 'Only the Owner can link this Server to a Zugoid account')
  }

  const origin = getRequestURL(event).origin
  const server = await publicServerAppearance(env.DB, origin, readAppBranding(env).appName)
  const title = `Link ${escapeHtml(server.name)}`
  const retry = `${accountLinkConfirmationPath}?${new URLSearchParams({ challenge, site })}`
  const actions = user
    ? `<form method="post" action="${accountLinkConfirmationPath}">
        <input type="hidden" name="challenge" value="${escapeHtml(challenge)}">
        <input type="hidden" name="site" value="${escapeHtml(site)}">
        <button type="submit">Confirm as Owner</button>
        <a href="/">Cancel</a>
      </form>`
    : `<p>Sign in as the Server Owner, then return here to continue.</p>
      <nav aria-label="Sign-in actions">
        <a href="/login" target="_blank" rel="noopener noreferrer">Sign in to this Server</a>
        <a href="${escapeHtml(retry)}">Check sign-in</a>
      </nav>`

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <style>
    :root { color-scheme: light dark; font: 1rem/1.55 system-ui, sans-serif; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: Canvas; color: CanvasText; }
    main { width: min(28rem, calc(100% - 3rem)); }
    h1 { font-size: 1.65rem; line-height: 1.2; overflow-wrap: anywhere; }
    form, nav { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; margin-top: 1.5rem; }
    button, a { font: inherit; border: 1px solid GrayText; border-radius: .5rem; padding: .5rem .85rem; color: inherit; }
    button { background: CanvasText; color: Canvas; cursor: pointer; }
  </style>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>Add this Server to the account you used on ${escapeHtml(new URL(site).hostname)} for subscriptions and releases.
      Your local Account, messages and files stay on this Server.</p>
    ${actions}
  </main>
</body>
</html>`
})
