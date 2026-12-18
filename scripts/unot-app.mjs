// A developer-side adapter. Only the four game sources and title cross into Unot dev.
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { packageSchema, releaseSchema } from '../shared/app-package.ts'

export async function sendMatch(pkg, call, base) {
  const match = pkg.unot
  if (!match) throw new Error('This package does not contain a multiplayer game')
  await call('game_sdk', { section: 'multiplayer' })
  let result
  if (base) {
    const old = await call('read_draft', { id: base.id })
    if (old.format !== 'multiplayer' || old.version !== base.version) throw new Error('Read the latest multiplayer draft before saving')
    const files = Object.fromEntries(Object.entries(match.files).filter(([key, text]) => old.files[key] !== text))
    result = Object.keys(files).length || old.title !== match.title
      ? await call('save_draft', { id: base.id, baseVersion: base.version, files, title: match.title }) : old
  } else {
    result = await call('create_draft', match)
  }
  const { id, version, playUrl, expiresAt } = result
  if (result.format !== 'multiplayer' || !releaseSchema.shape.playUrl.unwrap().safeParse(playUrl).success ||
    !playUrl.includes('#' + id + '.' + version + '.')) throw new Error('Invalid or expired multiplayer invitation')
  const saved = await call('read_draft', { id, version })
  if (saved.version !== version || saved.title !== match.title || Object.entries(match.files).some(([key, text]) => saved.files[key] !== text))
    throw new Error('Unot did not save the supplied sources')
  return { id, version, playUrl, expiresAt, digest: createHash('sha256').update(JSON.stringify(pkg)).digest('hex') }
}

if (import.meta.main) {
  const [path, id, version] = process.argv.slice(2)
  const token = process.env.UNOT_DEV_TOKEN
  if (!token || !path || Boolean(id) !== Boolean(version)) throw new Error('Set UNOT_DEV_TOKEN and supply package.zugoid.json [draftId baseVersion]')
  const pkg = packageSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  const client = new Client({ name: 'zugoid-apps', version: '2' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('https://dev.unot.app/mcp/games'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
    }))
    const receipt = await sendMatch(pkg, async (name, args) => {
      const result = await client.callTool({ name, arguments: args })
      if (result.isError || !result.structuredContent) throw new Error('Unot failed to complete ' + name)
      return result.structuredContent
    }, id && { id, version: Number(version) })
    console.log(JSON.stringify(receipt))
  } finally { await client.close() }
}
