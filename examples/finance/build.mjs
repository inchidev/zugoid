import { readFile, writeFile } from 'node:fs/promises'

const [html, worker] = await Promise.all([
  readFile(new URL('./index.html', import.meta.url), 'utf8'),
  readFile(new URL('./worker.mjs', import.meta.url), 'utf8'),
])
await writeFile(new URL('./factory-build.json', import.meta.url), JSON.stringify({ format: 'web-v1', html, worker }))
