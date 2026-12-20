import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
async function fingerprint(files) {
  const hash = createHash('sha256')
  for (const file of files) {
    const bytes = await readFile(resolve(root, file))
    hash.update(JSON.stringify([file, bytes.length])).update(bytes)
  }
  return hash.digest('hex')
}

// The installer capabilities and the snapshot writer's scheduling are not
// persistent formats. Keep the published ID for this reviewed layout so even
// an unmodified 0.3.34 updater recognizes it. Unknown layouts still fail closed.
async function storageContract() {
  const layout = await fingerprint([
    'workers/local-snapshot-store.ts',
    'shared/snapshot-store.ts',
    'workers/data-do.ts',
    'workers/data-sqlite.ts',
    'shared/data-store.ts',
    'shared/file-storage.ts',
    'shared/app-package.ts',
    'server/utils/app-releases.ts',
    'packages/deployment-core/src/deploy.ts',
    'packages/deployment-core/src/storage.ts',
    'packages/deployment-core/src/worker-settings.ts',
  ])
  if (layout === '9c56e9f550fbbc9eb919be5c071c5aa2e29ac1db84c8d73dab6d25342dcd623e')
    return '0a8d76ac830230906ff77aa4d5383f2070edb3cdf2f810c58efbef943228658d'
  return layout
}

// Both provider manifests carry the same contract. Include new persistent
// formats here before shipping them. Bump version for incompatible semantics.
export async function updateStorage() {
  const dir = 'drizzle/server-migrations'
  const migrations = (await readdir(resolve(root, dir))).filter(file => file.endsWith('.sql')).sort()
  if (!migrations.length) throw new Error('Missing Server migrations')
  return {
    version: 1,
    core: await fingerprint([...migrations.map(file => dir + '/' + file), 'server/utils/db.ts', 'packages/deployment-core/src/migrations.ts']),
    storage: await storageContract(),
    vps: await fingerprint(['wrangler.celld.json', 'scripts/build-workerd.mjs', 'scripts/workerd-worker.mjs', 'self-host/Dockerfile', 'self-host/docker-compose.workerd.yml', 'self-host/workerd-entrypoint.sh']),
  }
}
