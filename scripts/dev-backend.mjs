import { resolve } from 'node:path'
import { buildNuxt, loadNuxt, useNitro } from 'nuxt/kit'
import { build, prepare } from 'nitropack'
import { createWatchHeadersPlugin } from './watch-headers.mjs'
import { createBackendPublisher } from './publish-backend.mjs'

// Generate Nuxt's server imports and templates without building the Client.
// The production preset/entry stays the same; only Rollup's watch loop is enabled.
const root = resolve(import.meta.dirname, '..')
const directory = resolve(root, process.env.ZUGOID_DEV_DIR ?? '.deployment/dev')
const output = resolve(directory, 'backend-build')
const published = resolve(directory, 'backend')
const publish = createBackendPublisher(output, published)
const nuxt = await loadNuxt({
  cwd: root,
  dev: false,
  dotenv: false,
  overrides: {
    _prepare: true,
    // Rollup retains the large agent graph between edits. Server source maps
    // make error recovery spend most of its time collecting mapping objects.
    sourcemap: { server: false },
    buildDir: resolve(directory, 'nuxt-backend'),
    nitro: {
      output: { dir: output, serverDir: resolve(output, 'server'), publicDir: resolve(output, 'public') },
      logLevel: 2,
      minify: false,
      sourceMap: false,
    },
    hooks: {
      'nitro:config'(config) {
        // Vite serves the Client. Omitting Nuxt's HTML renderer also avoids
        // depending on a production client manifest during backend development.
        config.handlers = config.handlers.filter(handler => handler.handler !== '#internal/nuxt/renderer')
      },
    },
  },
})
await buildNuxt(nuxt)
const nitro = nuxt.runWithContext(() => useNitro())
nitro.hooks.hook('compiled', async () => {
  // The launcher reads an immutable snapshot, so another Rollup build cannot change
  // chunks halfway through a deploy. The marker is published last.
  await publish()
  console.log('zugoid: backend compiled')
})
await prepare(nitro)
const headersPlugin = await createWatchHeadersPlugin(nitro.options.output.publicDir)
nitro.hooks.hook('rollup:before', (_, config) => {
  config.plugins.unshift(headersPlugin)
})
nitro.options.dev = true
await build(nitro)

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    setTimeout(() => process.exit(0), 2500).unref()
    await nuxt.close()
    process.exit(0)
  })
}
