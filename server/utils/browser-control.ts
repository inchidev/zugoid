import { z } from 'zod'
import type { BrowserControl } from '../../shared/browser-control'
import { readServerSetting, writeServerSetting } from '../../shared/server-settings'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'

const frameLifetimeMs = 60_000
const geometry = z.object({
  window: z.string().regex(/^\d+$/u),
  title: z.string().max(1024),
  left: z.number().int(),
  top: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})
const savedFrame = z.object({
  runId: z.string(), frameId: z.uuid(), capturedAt: z.number(), geometry,
})
const capture = z.object({
  geometry,
  jpeg: z.string().max(210_000).regex(/^[a-zA-Z0-9+/]+={0,2}$/u),
})
const frameResult = z.object({
  frame: z.object({ id: z.uuid(), width: z.number().int(), height: z.number().int() }),
  jpeg: capture.shape.jpeg,
})
const staleFrame = { status: 'observe', message: 'The Browser changed or the screenshot expired. Observe it again before acting.' } as const
const waiting = { status: 'waiting', message: 'Open a website in the selected Browser profile first.' } as const

export type BrowserControlResult = typeof staleFrame | typeof waiting | z.infer<typeof frameResult>

// Capture and act in the foreground Chromium window on the sandbox's private X11 display.
// The program is fixed. Every variable argument is data passed after -c, never source code.
const controlScript = String.raw`
import base64
import io
import json
import os
import re
import subprocess
import sys
import time
from PIL import ImageGrab

os.environ["DISPLAY"] = ":1"
operation = json.loads(sys.argv[1])
expected = json.loads(sys.argv[2])

def output(*args):
    return subprocess.check_output(args, text=True, timeout=3).strip()

def input_event(*args):
    subprocess.run(("xdotool",) + args, check=True, timeout=3)

def browser_geometry():
    window = output("xdotool", "getactivewindow")
    browsers = output("xdotool", "search", "--onlyvisible", "--class", "ZugoidBrowser").splitlines()
    if window not in browsers:
        raise ValueError("Chromium is not in the foreground")
    info = output("xwininfo", "-id", window)
    dimensions = []
    for label in ("Absolute upper-left X", "Absolute upper-left Y", "Width", "Height"):
        dimensions.append(int(re.search(r"^\s*" + label + r":\s*(-?\d+)", info, re.M)[1]))
    title = output("xdotool", "getwindowname", window)[:512]
    return dict(zip(("window", "title", "left", "top", "width", "height"), [window, title] + dimensions))

def snapshot():
    geometry = browser_geometry()
    root = ImageGrab.grab(xdisplay=":1")
    left, top = max(0, geometry["left"]), max(0, geometry["top"])
    right = min(root.width, geometry["left"] + geometry["width"])
    bottom = min(root.height, geometry["top"] + geometry["height"])
    if left >= right or top >= bottom:
        raise ValueError("Chromium is not visible")
    geometry.update(left=left, top=top, width=right-left, height=bottom-top)
    if output("xdotool", "getactivewindow") != geometry["window"]:
        raise ValueError("The foreground window changed")
    return geometry, root.crop((left, top, right, bottom))

def perform(geometry, operation):
    action = operation["action"]
    if action in ("click", "scroll"):
        x, y = operation["x"], operation["y"]
        if not 0 <= x < geometry["width"] or not 0 <= y < geometry["height"]:
            sys.exit(21)
        input_event("mousemove", str(geometry["left"] + x), str(geometry["top"] + y))
    if output("xdotool", "getactivewindow") != geometry["window"]:
        sys.exit(22)
    if action == "click":
        input_event("click", "--clearmodifiers", "1")
    elif action == "scroll":
        button = {"up":"4", "down":"5", "left":"6", "right":"7"}[operation["direction"]]
        input_event("click", "--clearmodifiers", "--repeat", str(operation["steps"]), button)
    elif action == "type":
        clipboard = subprocess.Popen(("xclip", "-selection", "clipboard", "-in", "-quiet"),
                                     stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL)
        try:
            clipboard.stdin.write(operation["text"].encode())
            clipboard.stdin.close()
            time.sleep(0.15)
            if output("xdotool", "getactivewindow") != geometry["window"]:
                sys.exit(22)
            if operation.get("replace"):
                input_event("key", "--clearmodifiers", "Control_L+a")
            input_event("key", "--clearmodifiers", "Control_L+v")
            time.sleep(0.30)
        finally:
            if clipboard.poll() is None:
                clipboard.terminate()
            clipboard.wait(timeout=3)
    elif action == "reload":
        input_event("key", "--clearmodifiers", "Control_L+r")
    time.sleep(0.30)

try:
    geometry, picture = snapshot()
    if operation["action"] != "observe":
        if geometry != expected:
            sys.exit(22)
        perform(geometry, operation)
        geometry, picture = snapshot()
except (subprocess.SubprocessError, ValueError):
    sys.exit(22)

for quality in (68, 45, 25):
    encoded = io.BytesIO()
    picture.convert("RGB").save(encoded, "JPEG", quality=quality, optimize=True)
    if encoded.tell() <= 155000:
        break
else:
    sys.exit(23)

print(json.dumps({"geometry": geometry, "jpeg": base64.b64encode(encoded.getvalue()).decode()}))
`

export async function controlBrowserWindow(
  env: Pick<ZugoidEnv, 'DB'>,
  key: string,
  runId: string,
  operation: BrowserControl,
  exec: (cmd: string[]) => Promise<unknown>,
): Promise<BrowserControlResult> {
  let expected: z.output<typeof geometry> | null = null
  if (operation.action !== 'observe') {
    const raw = await readServerSetting(env.DB, key)
    const frame = savedFrame.safeParse(raw ? JSON.parse(raw) : null).data
    if (!frame || frame.runId !== runId || frame.frameId !== operation.frameId || frame.capturedAt + frameLifetimeMs < Date.now()) return staleFrame
    expected = frame.geometry
    // A failed or interrupted input may already have reached the page.
    await env.DB.prepare('DELETE FROM server_settings WHERE key=?').bind(key).run()
  }
  if (operation.action === 'type' && operation.text.includes('\0')) fail(400, 'browser_text', 'Text cannot contain null characters')
  const result = z.object({ exitCode: z.number(), stdout: z.string().optional() }).parse(await exec([
    'python3', '-c', controlScript, JSON.stringify(operation), JSON.stringify(expected),
  ]))
  if (result.exitCode === 21 || result.exitCode === 22) return staleFrame
  if (result.exitCode !== 0 || !result.stdout || result.stdout.length > 215_000) fail(502, 'browser_control', 'Could not capture Chromium')
  const image = capture.parse(JSON.parse(result.stdout))
  const frameId = crypto.randomUUID()
  await writeServerSetting(env.DB, key, JSON.stringify({ runId, frameId, capturedAt: Date.now(), geometry: image.geometry }))
  return { frame: { id: frameId, width: image.geometry.width, height: image.geometry.height }, jpeg: image.jpeg }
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
