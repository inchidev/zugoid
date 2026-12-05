import { z } from 'zod'
import type { BrowserControl } from '../../shared/browser-control'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'

const capture = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  jpeg: z.string().max(210_000).regex(/^[a-zA-Z0-9+/]+={0,2}$/u),
})
const frameResult = z.object({
  frame: z.object({ id: z.uuid(), width: capture.shape.width, height: capture.shape.height }),
  jpeg: capture.shape.jpeg,
})
const waiting = { status: 'waiting', message: 'Open a website in the selected Browser profile first.' } as const
const stale = { status: 'observe', message: 'Playwright could not finish that action. Observe the page before trying again.' } as const

// The endpoint belongs to the Chromium instance inside this Lizard sandbox.
// Playwright owns the browser session and element references.
export const chromiumEndpoint = `chromium_endpoint() {
  port=$(head -n 1 /workspace/chromium-profile/DevToolsActivePort 2>/dev/null) || return 1
  case "$port" in ''|*[!0-9]*) return 1 ;; esac
  endpoint="http://127.0.0.1:$port"
  curl -fsS --max-time 2 "$endpoint/json/version" >/dev/null
}`

const playwright = `set -eu
${chromiumEndpoint}
chromium_endpoint || exit 20
session="zugoid-$1"
shift
umask 077
mkdir -p /tmp/zugoid-playwright
cd /tmp/zugoid-playwright
trap 'rm -f .playwright-cli/page-*.yml scene.jpg' EXIT
# Opening a tab needs only its own CDP connection and the main document response.
if [ "$1" = tab-new ]; then
  timeout 24 node -e '
    const { realpathSync } = require("node:fs");
    const { createRequire } = require("node:module");
    const [cli, endpoint, url] = process.argv.slice(1);
    const { chromium } = createRequire(realpathSync(cli))("playwright");

    async function open() {
      const browser = await chromium.connectOverCDP(endpoint, { timeout: 8000, noDefaults: true });
      let tab;
      try {
        tab = await browser.contexts()[0].newPage();
        await tab.goto(url, { waitUntil: "commit", timeout: 12000 });
        await tab.bringToFront();
      } catch (error) {
        await tab?.close().catch(() => {});
        throw error;
      } finally {
        await browser.close();
      }
      process.stdout.write(JSON.stringify({ opened: true }));
    }

    open().catch(error => {
      console.error(error.name);
      process.exitCode = 1;
    });
  ' "$(command -v playwright-cli)" "$endpoint" "$2"
  exit
fi
export NO_UPDATE_NOTIFIER=1
pw() { playwright-cli -s="$session" "$@"; }
if ! playwright-cli list --json | node -e '
  const input = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  process.exit(input.browsers.some(browser => browser.name === process.argv[1] && browser.status === "open" && browser.attached) ? 0 : 1)
' "$session"; then
  pw attach --cdp="$endpoint" --idle-timeout=180000 --json >/dev/null
fi
# An attached CLI session can start on the first tab even while Chromium shows another.
# Never run a click or fill with a reference from a different tab.
tab=$(pw --raw run-code 'async page => {
  const tabs = page.context().pages();
  const states = await Promise.all(tabs.map(tab => tab.evaluate(() => ({
    visible: document.visibilityState === "visible", focused: document.hasFocus(),
  })).catch(() => ({ visible: false, focused: false }))));
  const visible = states.flatMap((state, index) => state.visible ? [index] : []);
  const focused = visible.filter(index => states[index].focused);
  const active = focused.length === 1 ? focused[0] : visible.length === 1 ? visible[0] : -2;
  return tabs[active] === page ? -1 : active;
}') || exit 21
case "$tab" in
  -1) ;;
  ''|*[!0-9]*) exit 22 ;;
  *)
    pw tab-select "$tab" >/dev/null || exit 21
    case "$1" in click|fill) exit 21 ;; esac
    ;;
esac
protocol=$(pw --raw eval 'window.location.protocol') || exit 21
case "$protocol" in '"http:"'|'"https:"'|http:|https:) ;; *) exit 22 ;; esac
case "$1" in
  snapshot) ;;
  click|fill|mousewheel|reload) pw "$@" >/dev/null || exit 21 ;;
  screenshot)
    pw screenshot --type=jpeg --filename=scene.jpg >/dev/null || exit 21
    python3 -c 'import base64, io, json; from PIL import Image; image=Image.open("scene.jpg"); image.thumbnail((1440,1440)); buffer=io.BytesIO(); image.save(buffer,"JPEG",quality=45); print(json.dumps(dict(width=image.width,height=image.height,jpeg=base64.b64encode(buffer.getvalue()).decode())))'
    exit ;;
esac
pw snapshot --depth=16 --json
`

type SnapshotNode = {
  role?: string
  ref?: string
  name?: string
  text?: string
  disabled?: boolean
  checked?: boolean | 'mixed'
  children?: SnapshotNode[]
}
const actionable = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio',
  'switch', 'tab', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'treeitem', 'slider'])

function pageSnapshot(result: unknown) {
  const { snapshot } = z.object({ snapshot: z.array(z.looseObject({})) }).parse(result)
  const headings: string[] = []
  const text: string[] = []
  const elements: Omit<SnapshotNode, 'text' | 'children'>[] = []
  function visit(nodes: SnapshotNode[]) {
    for (const node of nodes) {
      const name = typeof node.name === 'string' ? node.name.slice(0, 200) : undefined
      if (node.role === 'heading' && name && headings.length < 30) headings.push(name)
      if (node.role === 'paragraph' && typeof node.text === 'string' && text.length < 20) text.push(node.text.slice(0, 300))
      if (node.role && actionable.has(node.role) && node.ref && /^e\d{1,12}$/u.test(node.ref) && elements.length < 120) {
        elements.push({ role: node.role, ref: node.ref, name,
          ...(node.disabled ? { disabled: true } : {}),
          ...(node.checked !== undefined ? { checked: node.checked } : {}) })
      }
      if (Array.isArray(node.children)) visit(node.children)
    }
  }
  visit(snapshot)
  return { page: { headings, text, elements } }
}

export type BrowserControlResult = typeof waiting | typeof stale | ReturnType<typeof pageSnapshot> | z.infer<typeof frameResult>

function browserCommand(operation: BrowserControl) {
  switch (operation.action) {
    case 'observe': return ['snapshot']
    case 'click': return ['click', operation.element!]
    case 'fill': return ['fill', '--', operation.element!, operation.text!]
    case 'scroll': {
      const delta = (operation.steps ?? 3) * 100
      const x = operation.direction === 'right' ? delta : operation.direction === 'left' ? -delta : 0
      const y = operation.direction === 'down' ? delta : operation.direction === 'up' ? -delta : 0
      return ['mousewheel', '--', String(x), String(y)]
    }
    default: return [operation.action]
  }
}

type Exec = (cmd: string[]) => Promise<unknown>
async function runPlaywright(runId: string, args: string[], exec: Exec, startChromium: () => Promise<void>) {
  const command = ['npm', 'exec', '--yes', '--package=@playwright/cli@0.1.25', '--',
    'sh', '-ec', playwright, 'zugoid-playwright', runId, ...args]
  const schema = z.object({ exitCode: z.number(), stdout: z.string().optional() })
  let result = schema.parse(await exec(command))
  if (result.exitCode === 20) {
    // Profiles still running from the previous release gain CDP on their next browser action.
    await startChromium()
    result = schema.parse(await exec(command))
  }
  return result
}

export async function controlBrowserPage(runId: string, operation: BrowserControl, exec: Exec, startChromium: () => Promise<void>): Promise<BrowserControlResult> {
  const result = await runPlaywright(runId, browserCommand(operation), exec, startChromium)
  if (result.exitCode === 22) return waiting
  if (result.exitCode === 21) return stale
  if (result.exitCode !== 0 || !result.stdout) fail(502, 'browser_control', 'Playwright could not read the selected Browser profile')
  const decoded: unknown = JSON.parse(result.stdout)
  if (operation.action !== 'screenshot') return pageSnapshot(decoded)
  const { width, height, jpeg } = capture.parse(decoded)
  return { frame: { id: crypto.randomUUID(), width, height }, jpeg }
}

export async function openPlaywrightPage(runId: string, url: string, exec: Exec, startChromium: () => Promise<void>) {
  const result = await runPlaywright(runId, ['tab-new', url], exec, startChromium)
  if (result.exitCode !== 0 || !z.object({ opened: z.literal(true) }).safeParse(JSON.parse(result.stdout ?? 'null')).success) {
    fail(502, 'browser_open', 'Playwright could not open the website')
  }
}

export const browserControlWaiting = waiting

export function browserToolReceipt(value: unknown) {
  return value && typeof value === 'object' && 'frame' in value ? { frame: value.frame } : value
}

export async function loadBrowserFrame(env: Pick<ZugoidEnv, 'DB'>, runId: string, id: string) {
  const row = await env.DB.prepare(`SELECT result_json AS result FROM agent_run_tools
    WHERE run_id=? AND name='control_browser' AND status='completed' AND json_extract(result_json, '$.frame.id')=?
    LIMIT 1`).bind(runId, id).first<{ result: string }>()
  return row ? frameResult.safeParse(JSON.parse(row.result)).data : undefined
}
