import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The app bundles only the device-local Server list and the native bridge.
// Each Server's Client is loaded from that Server, so it always matches its
// Server's version.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const webDir = resolve(root, 'www')

rmSync(webDir, { recursive: true, force: true })
mkdirSync(webDir, { recursive: true })

const options = {
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'safari15',
  minify: true,
}

await build({ ...options, entryPoints: [resolve(root, 'src/shell.ts')], outfile: resolve(webDir, 'shell.js') })
await build({ ...options, entryPoints: [resolve(root, 'src/native-bridge.ts')], outfile: resolve(webDir, 'native-bridge.js') })
await build({ ...options, entryPoints: [resolve(root, 'src/rail.ts')], outfile: resolve(webDir, 'rail.js') })
await build({ ...options, entryPoints: [resolve(root, 'src/mark.ts')], outfile: resolve(webDir, 'mark.js'), alias: { '~~': resolve(root, '../..') } })
for (const file of ['index.html', 'shell.css', 'mark.html', 'mark.css', 'rail.html', 'rail.css']) cpSync(resolve(root, '../../packages/native-shell', file), resolve(webDir, file))

console.log(`Built desktop shell at ${webDir}`)

// Tauri bundles the Share menu extension but can't build it, so it is compiled here.
if (process.platform === 'darwin') {
  const extension = resolve(root, 'share-extension')
  const appex = resolve(extension, 'build/ZugoidShare.appex')
  rmSync(resolve(extension, 'build'), { recursive: true, force: true })
  mkdirSync(resolve(appex, 'Contents/MacOS'), { recursive: true })
  cpSync(resolve(extension, 'Info.plist'), resolve(appex, 'Contents/Info.plist'))
  const run = (command, ...args) => execFileSync(command, args, { stdio: 'inherit' })
  const slices = ['arm64', 'x86_64'].map((arch) => {
    const output = resolve(extension, `build/ZugoidShare-${arch}`)
    run('xcrun', '--sdk', 'macosx', 'swiftc', '-O', '-parse-as-library', '-module-name', 'ZugoidShare', '-target', `${arch}-apple-macos12`, '-Xlinker', '-e', '-Xlinker', '_NSExtensionMain', '-framework', 'Cocoa', '-framework', 'UniformTypeIdentifiers', resolve(extension, 'ShareViewController.swift'), '-o', output)
    return output
  })
  run('lipo', '-create', ...slices, '-output', resolve(appex, 'Contents/MacOS/ZugoidShare'))
  run('codesign', '--force', '--sign', process.env.APPLE_SIGNING_IDENTITY || '-', '--options', 'runtime', '--entitlements', resolve(extension, 'ZugoidShare.entitlements'), appex)

  console.log(`Built Share extension at ${appex}`)

  // The Portal host is a Swift helper shipped inside Zugoid.app: it captures the shared window and
  // sends the guest's input. Built once here and copied next to the dev binary; tauri bundles it in
  // release (src-tauri/tauri.conf.json).
  const portalHost = resolve(root, 'portal-host')
  run('swift', 'build', '-c', 'release', '--package-path', portalHost)
  const hostBinary = resolve(portalHost, '.build/release/zugoid-portal-host')
  const debugDir = resolve(root, 'src-tauri/target/debug')
  mkdirSync(debugDir, { recursive: true })
  cpSync(hostBinary, resolve(debugDir, 'zugoid-portal-host'))
  console.log(`Built Portal host at ${hostBinary}`)

  // cua-driver is the embedded computer-use engine for paired computers (MIT). Bring the binary
  // into the app bundle and beside the dev binary; set CUA_DRIVER_BIN to override its source.
  // The signed CuaDriver.app stays a whole bundle: copying its bare binary loses the signature.
  const driverCandidates = [
    process.env.CUA_DRIVER_APP,
    '/Applications/CuaDriver.app',
    resolve(process.env.HOME || '', 'Applications/CuaDriver.app'),
  ].filter(Boolean)
  const driverSource = driverCandidates.find(candidate => existsSync(resolve(candidate, 'Contents/MacOS/cua-driver')))
  const staging = resolve(root, '.staging')
  if (driverSource) {
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    const targetApp = resolve(staging, 'CuaDriver.app')
    cpSync(driverSource, targetApp, { recursive: true })
    rmSync(resolve(debugDir, 'CuaDriver.app'), { recursive: true, force: true })
    rmSync(resolve(debugDir, 'cua-driver'), { force: true })
    cpSync(driverSource, resolve(debugDir, 'CuaDriver.app'), { recursive: true })
    console.log(`Bundled CuaDriver.app from ${driverSource}`)
  }
  else {
    console.warn('CuaDriver.app was not found; install Cua Driver or set CUA_DRIVER_APP to bundle computer use.')
  }
}
