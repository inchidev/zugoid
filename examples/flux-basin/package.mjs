import { readFile, writeFile } from 'node:fs/promises'
export async function gamePackage() {
  const files = {}
  for (const path of ['client/main.ts', 'client/style.css', 'server.ts', 'shared.ts']) {
    files[path] = await readFile(new URL(path, import.meta.url), 'utf8')
  }
  return {
    format: 'zugoid-app-v2', id: 'flux-basin', version: '1.0.0', resources: [],
    unot: { format: 'multiplayer', title: 'Flux Basin', files },
  }
}
if (import.meta.main) await writeFile(process.argv[2] ?? 'flux-basin.zugoid.json', JSON.stringify(await gamePackage()))
