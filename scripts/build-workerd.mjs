import { readdir, readFile, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '..')

export async function buildWorkerd(output, configPath, config) {
  const directory = dirname(configPath)
  const migrationsPath = resolve(root, 'drizzle/server-migrations')
  const names = (await readdir(migrationsPath)).filter(name => name.endsWith('.sql')).sort()
  const migrations = await Promise.all(names.map(async name => ({
    name,
    statements: (await readFile(resolve(migrationsPath, name), 'utf8'))
      .split('--> statement-breakpoint').map(sql => sql.replace(/^\s*--[^\n]*\n/gm, '').trim()).filter(Boolean),
  })))
  const main = resolve(directory, 'worker.mjs')
  await build({
    stdin: { resolveDir: resolve(output, 'server'), contents: `
      import worker from './index.mjs';
      import { standaloneWorker } from ${JSON.stringify(resolve(root, 'scripts/workerd-worker.mjs'))};
      export * from './index.mjs';
      export default standaloneWorker(worker, ${JSON.stringify(migrations)});
    ` },
    outfile: main, bundle: true, format: 'esm', platform: 'neutral',
    external: [...builtinModules, 'node:*', 'cloudflare:*'],
  })
  const readyConfig = {
    ...config,
    main: relative(directory, main),
    assets: { ...config.assets, directory: relative(directory, resolve(output, 'public')) },
    no_bundle: true,
    migrations: [{ tag: 'standalone', new_sqlite_classes: config.durable_objects.bindings.map(binding => binding.class_name) }],
  }
  delete readyConfig.$schema
  await writeFile(configPath, JSON.stringify(readyConfig), { mode: 0o600 })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [output, configPath] = process.argv.slice(2)
  const config = JSON.parse(await readFile(resolve(root, 'wrangler.celld.json'), 'utf8'))
  config.name = 'zugoid-vps'
  config.vars.ZUGOID_RUNTIME = 'workerd'
  await buildWorkerd(resolve(output), resolve(configPath), config)
}
