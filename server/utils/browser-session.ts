import { z } from 'zod'
import { browserProfileId, browserUrl, browserViewport, cloudBrowserRegion, cloudBrowserSurface, cloudBrowserViewerDomain, defaultBrowserProfile, type BrowserSession } from '../../shared/browser'
import type { BrowserControl } from '../../shared/browser-control'
import { browserControlWaiting, chromiumEndpoint, controlBrowserPage, openPlaywrightPage, type BrowserControlResult } from './browser-control'
import { readServerSetting, sha256Hex, writeServerSetting } from '../../shared/server-settings'
import type { ZugoidEnv } from '../../workers/env'
import { browserProfilePrefix } from './browser-account'
import { lizardApiBase } from './factory-lizard'
import { fail } from './cf'

const profileId = browserProfileId.default(defaultBrowserProfile.id)
const view = { profileId, viewport: browserViewport.optional(), viewId: z.uuid().optional() }
export const browserSessionInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('open'), ...view, url: browserUrl.optional() }).strict(),
  z.object({ action: z.literal('view'), ...view }).strict(),
  z.object({ action: z.literal('pause'), profileId }).strict(),
  z.object({ action: z.literal('resize'), profileId, viewport: browserViewport, viewId: z.uuid() }).strict(),
])

const resizeLease = z.object({ viewId: z.uuid(), seenAt: z.number(), viewport: browserViewport })
const leaseMs = 60_000
const sandboxId = z.string().regex(/^[a-z\d_-]+$/iu)
const sandboxState = z.object({ status: z.string() })
const unavailableSandboxStates = ['stopped', 'deleted', 'expired', 'failed']
const browserSetup = `export DISPLAY=:1
pkill -x tint2 || true
${chromiumEndpoint}
if ! chromium_endpoint; then
  # Close a Chromium from an older Zugoid release cleanly so it restores its tabs.
  for window in $(xdotool search --onlyvisible --class ZugoidBrowser); do
    wmctrl -ic "$(printf '0x%x' "$window")" || true
  done
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    xdotool search --onlyvisible --class ZugoidBrowser >/dev/null || break
    sleep 0.25
  done
  rm -f /workspace/chromium-profile/DevToolsActivePort
  nohup chromium --no-sandbox --no-first-run --password-store=basic --class=ZugoidBrowser \\
    --user-data-dir=/workspace/chromium-profile --start-maximized --restore-last-session \\
    --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 "\${1:-about:blank}" \\
    </dev/null >/tmp/zugoid-browser.log 2>&1 &
  deadline=$(($(date +%s) + 12))
  until chromium_endpoint; do
    test "$(date +%s)" -lt "$deadline" || exit 1
    sleep 0.25
  done
elif [ -n "$1" ]; then
  nohup chromium --no-sandbox --class=ZugoidBrowser --user-data-dir=/workspace/chromium-profile "$1" \\
    </dev/null >/tmp/zugoid-browser-open.log 2>&1 &
fi
window=$(timeout 5 xdotool search --sync --onlyvisible --class ZugoidBrowser | tail -1)
test -n "$window"
xdotool windowactivate "$window"
`

// Lizard starts a fixed Xvfb screen. Change the browser window and the VNC
// framebuffer together, without stopping either Chromium or its display server.
const resizeBrowser = `export DISPLAY=:1
width=$1 height=$2
set -- $(xdotool getdisplaygeometry)
test "$#" -eq 2
screen_width=$1 screen_height=$2
if [ "$width" -gt "$screen_width" ] || [ "$height" -gt "$screen_height" ]; then
  if [ $((width * screen_height)) -gt $((height * screen_width)) ]; then
    height=$((height * screen_width / width))
    width=$screen_width
  else
    width=$((width * screen_height / height))
    height=$screen_height
  fi
fi
window=$(xdotool search --onlyvisible --class ZugoidBrowser | tail -1)
test -n "$window"
wmctrl -i -r "$window" -b remove,maximized_vert,maximized_horz
wmctrl -i -r "$window" -e "0,0,0,$width,$height"
timeout 5 x11vnc -sync -R "clip:$width"x"$height"+0+0
`

export async function requireBrowserProfile(env: Pick<ZugoidEnv, 'DB'>, userId: string, profileId: string) {
  if (profileId !== defaultBrowserProfile.id && !await readServerSetting(env.DB, browserProfilePrefix(userId) + profileId)) {
    fail(404, 'not_found', 'Browser profile not found')
  }
}

type SessionAction = z.output<typeof browserSessionInput> | { action: 'open'; profileId: string; url: string; runId: string; viewport?: never; viewId?: never }
type ControlAction = { action: 'control'; profileId: string; runId: string; operation: BrowserControl }

export function browserSession(env: ZugoidEnv, serverId: string, userId: string, body: SessionAction, signal?: AbortSignal): Promise<BrowserSession>
export function browserSession(env: ZugoidEnv, serverId: string, userId: string, body: ControlAction, signal?: AbortSignal): Promise<BrowserControlResult>
export async function browserSession(
  env: ZugoidEnv, serverId: string, userId: string, body: SessionAction | ControlAction, signal?: AbortSignal,
): Promise<BrowserSession | BrowserControlResult> {
  const personal = body.profileId === defaultBrowserProfile.id
  await requireBrowserProfile(env, userId, body.profileId)
  const project = env.FACTORY_LIZARD_PROJECT, apiKey = env.FACTORY_LIZARD_KEY
  if (!project || !apiKey) fail(409, 'lizard_missing', 'Ask the Server Owner to connect Lizard in Server settings → Integrations')

  async function lizard(method: 'GET' | 'POST', path: string, body?: object, timeoutMs = 35_000) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await fetch(lizardApiBase(env) + path, {
      method,
      redirect: 'manual',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.status === 404 && method === 'GET' && path.startsWith('/sandboxes/')) return null
    if (!response.ok) fail(502, 'lizard_error', 'Lizard refused the browser operation (' + response.status + ')')
    return response.json() as Promise<unknown>
  }

  // Keep the existing volume for Personal. Named profiles each get their own volume.
  const accountKey = `${serverId}/${project}/${userId}`
  const profile = (await sha256Hex(personal ? accountKey : `${accountKey}/${body.profileId}`)).slice(0, 28)
  const volumeName = 'zugoid-browser-' + profile
  const storageKey = 'browser.profile.' + profile
  const lockKey = storageKey + '.lock'
  const leaseKey = storageKey + '.viewport-owner'
  const readyKey = storageKey + '.ready'
  const frameKey = storageKey + '.frame'
  if (body.action === 'view' && !await readServerSetting(env.DB, readyKey)) return { state: 'waiting' }
  async function startSandbox(path: string, status?: string) {
    const deadline = Date.now() + 12_000
    let requestedResume = false
    while (Date.now() < deadline) {
      if (status === 'running') return
      if (status && unavailableSandboxStates.includes(status)) break
      if (status === 'paused' && !requestedResume) {
        await lizard('POST', path + '/resume', {}, Math.max(1, deadline - Date.now()))
        requestedResume = true
      } else if (status) {
        await new Promise(resolve => setTimeout(resolve, 400))
      }
      status = sandboxState.safeParse(await lizard('GET', path, undefined, Math.max(1, deadline - Date.now()))).data?.status
      if (!status) break
    }
    fail(502, 'lizard_start', 'The cloud browser did not finish starting')
  }

  async function startBrowser(path: string, url?: string) {
    const setup = z.object({ exitCode: z.number() }).parse(await lizard('POST', path + '/exec', {
      cmd: ['sh', '-ec', browserSetup, 'zugoid-browser', url ?? ''], timeoutMs: 22_000,
    }))
    if (setup.exitCode !== 0) fail(502, 'lizard_chromium', 'Chromium did not open')
  }

  async function applyViewport(path: string, viewport: z.infer<typeof browserViewport>) {
    const result = z.object({ exitCode: z.number() }).parse(await lizard('POST', path + '/exec', {
      cmd: ['sh', '-ec', resizeBrowser, 'zugoid-browser', String(viewport.width), String(viewport.height)],
      timeoutMs: 10_000,
    }))
    if (result.exitCode !== 0) fail(502, 'lizard_viewport', 'Chromium could not fit the browser panel')
  }

  const reserve = env.DB.prepare(
    'INSERT INTO server_settings (key, value, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at WHERE server_settings.updated_at < ?',
  )
  // The side panel can be checking the same browser just as the Agent needs it.
  const reserveBy = Date.now() + ('runId' in body ? 8_000 : 0)
  let now: Date
  for (;;) {
    signal?.throwIfAborted()
    now = new Date()
    const reservation = await reserve.bind(lockKey, '', now.toISOString(), new Date(now.getTime() - 180_000).toISOString()).run()
    if (reservation.meta.changes) break
    if (Date.now() >= reserveBy) fail(409, 'browser_busy', 'A browser operation is already running')
    await new Promise(resolve => setTimeout(resolve, 400))
  }
  try {
    let id = sandboxId.safeParse(await readServerSetting(env.DB, storageKey)).data
    const lease = resizeLease.safeParse(JSON.parse(await readServerSetting(env.DB, leaseKey) ?? 'null')).data
    if (body.action === 'resize') {
      // A second view of the same screen (including one opened inside Chromium)
      // must not resize the window being displayed by the first view.
      if (!id || (lease && lease.viewId !== body.viewId && lease.seenAt + leaseMs >= now.getTime())) return { resized: false }
      const changed = lease?.viewport.width !== body.viewport.width || lease.viewport.height !== body.viewport.height
      if (changed) {
        const path = '/sandboxes/' + encodeURIComponent(id)
        const sandbox = sandboxState.safeParse(await lizard('GET', path)).data
        if (sandbox?.status !== 'running') return { resized: false }
        await applyViewport(path, body.viewport)
      }
      await writeServerSetting(env.DB, leaseKey, JSON.stringify({ viewId: body.viewId, viewport: body.viewport, seenAt: now.getTime() }))
      return { resized: changed }
    }

    const sandbox = id ? sandboxState.safeParse(await lizard('GET', '/sandboxes/' + encodeURIComponent(id))).data : undefined
    if (body.action === 'control') {
      if (!id || sandbox?.status !== 'running' || await readServerSetting(env.DB, readyKey) !== id) return browserControlWaiting
      const path = '/sandboxes/' + encodeURIComponent(id)
      return await controlBrowserPage(body.runId, body.operation,
        cmd => lizard('POST', path + '/exec', { cmd, timeoutMs: 30_000 }), () => startBrowser(path))
    }
    if (body.action === 'pause') {
      if (id && sandbox?.status === 'running') await lizard('POST', '/sandboxes/' + encodeURIComponent(id) + '/pause', {})
      await env.DB.prepare('DELETE FROM server_settings WHERE key IN (?, ?, ?)').bind(leaseKey, readyKey, frameKey).run()
      return { state: 'paused' }
    }

    if (body.action === 'view' && (!id || sandbox?.status !== 'running' || await readServerSetting(env.DB, readyKey) !== id)) return { state: 'waiting' }

    let sandboxStatus = sandbox?.status
    if (!id || !sandboxStatus || unavailableSandboxStates.includes(sandboxStatus)) {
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
      sandboxStatus = undefined
    }
    const path = '/sandboxes/' + encodeURIComponent(id)
    await startSandbox(path, sandboxStatus)
    const desktop = z.object({ url: z.url() }).parse(await lizard('POST', path + '/desktop', cloudBrowserSurface))
    const viewer = new URL(desktop.url)
    if (viewer.protocol !== 'https:' || !viewer.hostname.endsWith('.' + cloudBrowserViewerDomain) || viewer.username || viewer.password || viewer.port) {
      fail(502, 'lizard_viewer', 'Lizard did not return an HTTPS viewer')
    }
    if (body.action === 'open') {
      await env.DB.prepare('DELETE FROM server_settings WHERE key = ?').bind(frameKey).run()
      if ('runId' in body) {
        await startBrowser(path)
        await openPlaywrightPage(body.runId, body.url,
          cmd => lizard('POST', path + '/exec', { cmd, timeoutMs: 30_000 }), () => startBrowser(path))
      } else await startBrowser(path, body.url)
    }
    const leaseAvailable = !lease || lease.viewId === body.viewId || lease.seenAt + leaseMs < now.getTime()
    if ((body.action === 'open' || body.viewId) && (sandbox?.status !== 'running' || leaseAvailable)) {
      const viewport = body.viewport ?? { width: 1440, height: 900 }
      await applyViewport(path, viewport)
      if (body.viewId) await writeServerSetting(env.DB, leaseKey, JSON.stringify({ viewId: body.viewId, viewport, seenAt: now.getTime() }))
    }
    if (body.action === 'open') {
      // A newly booted display can replace an older viewer's lease. The next viewer claims it.
      if (!body.viewId && sandbox?.status !== 'running') await env.DB.prepare('DELETE FROM server_settings WHERE key = ?').bind(leaseKey).run()
      await writeServerSetting(env.DB, readyKey, id)
    }
    viewer.searchParams.set('vnc', 'true')
    return { state: 'running', viewer: viewer.href }
  } finally {
    await env.DB.prepare('DELETE FROM server_settings WHERE key = ? AND updated_at = ?').bind(lockKey, now.toISOString()).run()
  }
}
