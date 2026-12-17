import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { sha256, validateDeploymentBundle, writeReleaseManifest } from './release-artifacts.mjs'
import { updateStorage } from './update-storage.mjs'
import { validateFactoryImage } from './factory-image-layers.mjs'

if (process.env.GITHUB_ACTIONS !== 'true' || !process.env.RELEASE_PR) throw new Error('Only the release-PR workflow can finalize release artifacts')
const directory = resolve('.installer/release')
const json = async name => JSON.parse(await readFile(resolve(directory, name), 'utf8'))
const bundle = await json('zugoid-deployment.json')
validateDeploymentBundle(bundle, process.env.RELEASE_VERSION)
const installer = await json('zugoid-cloudflare-manifest.json')
if (JSON.stringify(installer.updateStorage) !== JSON.stringify(await updateStorage())) throw new Error('Installer storage contract mismatch')
if (installer.version !== process.env.RELEASE_VERSION) throw new Error('Installer version mismatch')
for (const [key, name] of [['worker', 'zugoid-worker.mjs'], ['assets', 'zugoid-assets.json']]) {
  const bytes = await readFile(resolve(directory, name))
  if (bytes.length !== installer[key].size || sha256(bytes) !== installer[key].sha256
    || installer[key].url !== `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/${process.env.RELEASE_TAG}/${name}`) throw new Error('Installer asset mismatch')
}
if (JSON.stringify((await json('zugoid-assets.json')).migrations) !== JSON.stringify(bundle.migrations.server)) throw new Error('Installer migrations differ from the deployment bundle')
const vps = await readFile(resolve(directory, 'install.sh'))
if (!vps.equals(await readFile(resolve(directory, 'zugoid')))) throw new Error('VPS installer and CLI differ')
const runtimeSha = sha256(await readFile(resolve(directory, 'zugoid-runtime-linux-amd64.tar.gz')))
if (!vps.includes(Buffer.from(`runtime_sha='${runtimeSha}'`)) || !vps.includes(Buffer.from(`pinned_commit='${process.env.RELEASE_COMMIT}'`))) throw new Error('VPS installer provenance mismatch')
validateFactoryImage(directory)
await writeReleaseManifest(resolve('.installer/release'), { version: process.env.RELEASE_VERSION, commit: process.env.RELEASE_COMMIT, releasePr: Number(process.env.RELEASE_PR) })
console.log('Verified complete Server / Docs release bundle')
