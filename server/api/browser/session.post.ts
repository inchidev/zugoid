import { z } from 'zod'
import { browserProfileId, browserUrl, cloudBrowserRegion, cloudBrowserViewerDomain, defaultBrowserProfile } from '../../../shared/browser'
import { readServerSetting, sha256Hex, writeServerSetting } from '../../../shared/server-settings'
import { browserProfilePrefix, requireBrowserAccount } from '../../utils/browser-account'
import { fail } from '../../utils/cf'
import { parseBody } from '../../utils/validate'

const viewport = z.object({ width: z.number().int().min(640).max(2560), height: z.number().int().min(480).max(1600) }).strict()
const profileId = browserProfileId.default(defaultBrowserProfile.id)
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), profileId, url: browserUrl.optional(), viewport: viewport.optional() }).strict(),
  z.object({ action: z.literal('pause'), profileId }).strict(),
])
const sandboxId = z.string().regex(/^[a-z\d_-]+$/iu)
const sandboxState = z.object({ status: z.string() })
const browserSetup = [
  'export DISPLAY=:1',
  'pkill -x tint2 || true',
  'window=$(xdotool search --onlyvisible --class ZugoidBrowser | tail -1)',
  'if [ -z "$window" ] || [ -n "$1" ]; then',
  '  nohup chromium --no-sandbox --no-first-run --password-store=basic --class=ZugoidBrowser --user-data-dir=/workspace/chromium-profile --start-maximized "${1:-about:blank}" </dev/null >/tmp/zugoid-browser.log 2>&1 &',
  '  for attempt in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do',
  '    window=$(xdotool search --onlyvisible --class ZugoidBrowser | tail -1)',
  '    [ -z "$window" ] || break',
  '    sleep 0.2',
  '  done',
  'fi',
  'test -n "$window"',
  'wmctrl -i -r "$window" -b add,maximized_vert,maximized_horz',
  'xdotool windowactivate --sync "$window"',
].join('\n')

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { env, serverId, member } = await requireBrowserAccount(event)
  const body = parseBody(input, await readBody(event))
  const personal = body.profileId === defaultBrowserProfile.id
  if (!personal && !await readServerSetting(env.DB, browserProfilePrefix(member.user.id) + body.profileId)) {
    fail(404, 'not_found', 'Browser profile not found')
  }
  const project = env.FACTORY_LIZARD_PROJECT, apiKey = env.FACTORY_LIZARD_KEY
  if (!project || !apiKey) fail(409, 'lizard_missing', 'Ask the Server Owner to connect Lizard in Server settings → Integrations')

  async function lizard(method: 'GET' | 'POST', path: string, body?: object) {
    const response = await fetch('https://lizard.build/api' + path, {
      method,
      redirect: 'manual',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(35_000),
    })
    if (response.status === 404 && method === 'GET' && path.startsWith('/sandboxes/')) return null
    if (!response.ok) fail(502, 'lizard_error', 'Lizard refused the browser operation (' + response.status + ')')
    return response.json() as Promise<unknown>
  }

  // Keep the existing volume for Personal. Named profiles each get their own volume.
  const accountKey = `${serverId}/${project}/${member.user.id}`
  const profile = (await sha256Hex(personal ? accountKey : `${accountKey}/${body.profileId}`)).slice(0, 28)
  const volumeName = 'zugoid-browser-' + profile
  const storageKey = 'browser.profile.' + profile
  const lockKey = storageKey + '.lock'
  const now = new Date()
  const reservation = await env.DB.prepare(
    'INSERT INTO server_settings (key, value, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at WHERE server_settings.updated_at < ?',
  ).bind(lockKey, '', now.toISOString(), new Date(now.getTime() - 180_000).toISOString()).run()
  if (!reservation.meta.changes) fail(409, 'browser_busy', 'A browser operation is already running')
  try {
    let id = sandboxId.safeParse(await readServerSetting(env.DB, storageKey)).data
    const sandbox = id ? sandboxState.safeParse(await lizard('GET', '/sandboxes/' + encodeURIComponent(id))).data : undefined
    if (body.action === 'pause') {
      if (id && sandbox?.status === 'running') await lizard('POST', '/sandboxes/' + encodeURIComponent(id) + '/pause', {})
      return { state: 'paused' }
    }

    if (!id || !sandbox || ['stopped', 'deleted', 'expired', 'failed'].includes(sandbox.status)) {
      const path = '/projects/' + encodeURIComponent(project)
      const volumes = z.array(z.object({ name: z.string() })).parse(await lizard('GET', path + '/volumes'))
      if (!volumes.some(volume => volume.name === volumeName)) {
        const limits = z.object({ minSizeGb: z.number().int().positive() }).parse(await lizard('GET', path + '/volume-limits'))
        await lizard('POST', path + '/volumes', { name: volumeName, sizeGb: limits.minSizeGb, region: cloudBrowserRegion })
      }
      const created = z.object({ sandboxId }).parse(await lizard('POST', '/sandboxes', {
        template: 'desktop', size: 'small', projectId: project, region: cloudBrowserRegion, volumeName,
        timeoutMs: 60 * 60 * 1000, metadata: { purpose: 'zugoid-browser' },
      }))
      id = created.sandboxId
      await writeServerSetting(env.DB, storageKey, id)
    } else if (sandbox.status === 'paused') {
      await lizard('POST', '/sandboxes/' + encodeURIComponent(id) + '/resume', {})
    }
    const path = '/sandboxes/' + encodeURIComponent(id)
    const desktop = z.object({ url: z.url() }).parse(await lizard('POST', path + '/desktop', body.viewport ?? { width: 1440, height: 900 }))
    const viewer = new URL(desktop.url)
    if (viewer.protocol !== 'https:' || !viewer.hostname.endsWith('.' + cloudBrowserViewerDomain) || viewer.username || viewer.password || viewer.port) {
      fail(502, 'lizard_viewer', 'Lizard did not return an HTTPS viewer')
    }
    const setup = z.object({ exitCode: z.number() }).parse(await lizard('POST', path + '/exec', {
      cmd: ['sh', '-ec', browserSetup, 'zugoid-browser', body.url ?? ''], timeoutMs: 15_000,
    }))
    if (setup.exitCode !== 0) fail(502, 'lizard_chromium', 'Chromium did not open')
    viewer.searchParams.set('vnc', 'true')
    return { state: 'running', viewer: viewer.href }
  } finally {
    await env.DB.prepare('DELETE FROM server_settings WHERE key = ? AND updated_at = ?').bind(lockKey, now.toISOString()).run()
  }
})
