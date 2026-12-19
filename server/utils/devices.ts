import { DEVICE_TOOLS, type ComputerUseInput, type DeviceDTO } from '../../shared/devices'
import { newId, nowIso } from '../../shared/ids'
import { sha256Hex } from '../../shared/server-settings'
import type { AuthorizationContext } from '../../shared/authorization'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'
import type { H3Event } from 'h3'
import { getHeader } from 'h3'

const PAIR_PREFIX = 'zgpair_'
const TOKEN_PREFIX = 'zgdev_'
const PAIR_TTL_MS = 10 * 60 * 1000
const COMMAND_TTL_MS = 30 * 1000
const RESULT_MAX = 200_000

type DeviceRow = {
  id: string
  name: string
  platform: string
  ownerUserId: string
  enabled: number
  lastSeen: string | null
  createdAt: string
}

function randomKey(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return `${prefix}${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}`
}

function toDTO(row: DeviceRow): DeviceDTO {
  return { id: row.id, name: row.name, platform: row.platform, enabled: Boolean(row.enabled), lastSeen: row.lastSeen, createdAt: row.createdAt }
}

/** Create a one-use pairing code for a device of this Member. */
export async function createDevicePairing(env: ZugoidEnv, userId: string, name: string) {
  const now = Date.now()
  await env.DB.prepare('DELETE FROM device_pairings WHERE expires_at <= ?').bind(new Date(now).toISOString()).run()
  const code = randomKey(PAIR_PREFIX)
  const expiresAt = new Date(now + PAIR_TTL_MS).toISOString()
  await env.DB.prepare('INSERT INTO device_pairings(token_hash, name, created_by, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(code), name.trim().slice(0, 80) || 'This Mac', userId, expiresAt).run()
  return { code, expiresAt }
}

/** Redeem a one-use pairing code; returns the device's only copy of its token. */
export async function pairDevice(env: ZugoidEnv, code: string, platform = 'macos', name?: string) {
  if (!code.startsWith(PAIR_PREFIX) || code.length > 80) fail(403, 'device_pairing_invalid', 'Pairing code is invalid or expired')
  const pairing = await env.DB.prepare('DELETE FROM device_pairings WHERE token_hash = ? AND expires_at > ? RETURNING name, created_by AS createdBy')
    .bind(await sha256Hex(code), nowIso()).first<{ name: string; createdBy: string }>()
  if (!pairing) fail(403, 'device_pairing_invalid', 'Pairing code is invalid or expired')
  const id = newId()
  const token = randomKey(TOKEN_PREFIX)
  const createdAt = nowIso()
  await env.DB.prepare(`INSERT INTO devices(id, name, platform, token_hash, owner_user_id, enabled, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)`)
    .bind(id, (name?.trim() || pairing.name).slice(0, 80), platform.slice(0, 24) || 'macos', await sha256Hex(token), pairing.createdBy, createdAt).run()
  return { deviceId: id, token, name: name?.trim() || pairing.name, platform }
}

export async function listDevices(env: ZugoidEnv, userId: string): Promise<DeviceDTO[]> {
  const rows = await env.DB.prepare(`SELECT id, name, platform, owner_user_id AS ownerUserId, enabled, last_seen AS lastSeen, created_at AS createdAt
    FROM devices WHERE owner_user_id = ? ORDER BY created_at DESC`).bind(userId).all<DeviceRow>()
  return (rows.results ?? []).map(toDTO)
}

export async function revokeDevice(env: ZugoidEnv, userId: string, deviceId: string) {
  const now = nowIso()
  const device = await env.DB.prepare('UPDATE devices SET enabled = 0 WHERE id = ? AND owner_user_id = ? RETURNING id').bind(deviceId, userId).first<{ id: string }>()
  if (!device) fail(404, 'not_found', 'Device not found')
  await env.DB.prepare(`UPDATE device_commands SET status = 'failed', error = 'The device was unpaired', completed_at = ? WHERE device_id = ? AND status IN ('queued', 'running')`).bind(now, deviceId).run()
  await env.DB.prepare("UPDATE devices SET last_seen = NULL WHERE id = ?").bind(deviceId).run()
}

/** The enabled device that owns a bearer token, or undefined when the header is not one. */
export async function deviceFromBearer(env: ZugoidEnv, event: H3Event): Promise<DeviceRow | undefined> {
  const header = getHeader(event, 'authorization') ?? ''
  const match = header.match(/^Bearer (zgdev_[0-9a-f]{64})$/u)
  if (!match) return undefined
  const row = await env.DB.prepare(`SELECT id, name, platform, owner_user_id AS ownerUserId, enabled, last_seen AS lastSeen, created_at AS createdAt
    FROM devices WHERE token_hash = ? AND enabled = 1`).bind(await sha256Hex(match[1]!)).first<DeviceRow>()
  if (!row) fail(401, 'device_unauthorized', 'This device is not paired to this Server')
  return row
}

export async function touchDevice(env: ZugoidEnv, deviceId: string) {
  await env.DB.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').bind(nowIso(), deviceId).run()
}

/** Claim the oldest queued command for a device. One device connection runs one command at a time. */
export async function claimDeviceCommand(env: ZugoidEnv, deviceId: string) {
  const now = nowIso()
  await env.DB.prepare(`UPDATE device_commands SET status = 'failed', error = 'The command expired before the device ran it', completed_at = ? WHERE device_id = ? AND status IN ('queued', 'running') AND expires_at <= ?`)
    .bind(now, deviceId, now).run()
  const row = await env.DB.prepare(`SELECT id FROM device_commands WHERE device_id = ? AND status = 'queued' AND expires_at > ? ORDER BY created_at LIMIT 1`)
    .bind(deviceId, now).first<{ id: string }>()
  if (!row) return null
  const claimed = await env.DB.prepare(`UPDATE device_commands SET status = 'running', claimed_at = ? WHERE id = ? AND status = 'queued' RETURNING id, tool, args_json AS argsJson`)
    .bind(now, row.id).first<{ id: string; tool: string; argsJson: string }>()
  if (!claimed) return null
  let args: Record<string, unknown> = {}
  try { args = JSON.parse(claimed.argsJson) as Record<string, unknown> }
  catch { /* Stored arguments are ours; an empty object is safe. */ }
  return { id: claimed.id, tool: claimed.tool, args }
}

export async function finishDeviceCommand(env: ZugoidEnv, deviceId: string, commandId: string, ok: boolean, result: unknown, error?: string) {
  let resultJson: string | null = null
  if (ok) {
    const text = JSON.stringify(result ?? null)
    if (text.length > RESULT_MAX) fail(413, 'device_result_too_large', 'The device result is too large')
    resultJson = text
  }
  const updated = await env.DB.prepare(`UPDATE device_commands SET status = ?, result_json = ?, error = ?, completed_at = ?
    WHERE id = ? AND device_id = ? AND status = 'running' RETURNING id`)
    .bind(ok ? 'done' : 'failed', resultJson, ok ? null : (error || 'The device could not complete the command').slice(0, 2000), nowIso(), commandId, deviceId).first<{ id: string }>()
  if (!updated) fail(409, 'device_command_gone', 'This command is no longer waiting for that device')
}

/**
 * Run one computer_use call on a paired computer of the initiating Member. Chooses the named device
 * or their most recently seen enabled one, queues the tool call and waits for the device's result.
 */
export async function runComputerUse(env: ZugoidEnv, authorization: AuthorizationContext, input: ComputerUseInput) {
  if (!DEVICE_TOOLS.includes(input.tool)) fail(400, 'device_tool_invalid', 'That device tool is not allowed')
  const owner = authorization.delegation?.by ?? (authorization.principal.kind === 'human' ? authorization.principal.id : null)
  if (!owner) fail(403, 'device_owner', 'A paired computer works only for the person who started the Run')
  const device = input.deviceId
    ? await env.DB.prepare(`SELECT id, name, platform, owner_user_id AS ownerUserId, enabled, last_seen AS lastSeen, created_at AS createdAt FROM devices WHERE id = ? AND owner_user_id = ? AND enabled = 1`).bind(input.deviceId, owner).first<DeviceRow>()
    : await env.DB.prepare(`SELECT id, name, platform, owner_user_id AS ownerUserId, enabled, last_seen AS lastSeen, created_at AS createdAt FROM devices WHERE owner_user_id = ? AND enabled = 1 ORDER BY last_seen DESC, created_at DESC LIMIT 1`).bind(owner).first<DeviceRow>()
  if (!device) fail(409, 'device_unavailable', 'No paired computer is available. Pair this Mac in Zugoid for Mac first.')
  const id = newId()
  const now = Date.now()
  await env.DB.prepare(`INSERT INTO device_commands(id, device_id, tool, args_json, status, created_by, created_at, expires_at)
    VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)`)
    .bind(id, device.id, input.tool, JSON.stringify(input.args ?? {}), owner, new Date(now).toISOString(), new Date(now + COMMAND_TTL_MS).toISOString()).run()
  // Poll the command row until the device answers, like a short long-poll. A Mac polls about twice a second.
  for (let attempt = 0; attempt < 100; attempt++) {
    const row = await env.DB.prepare('SELECT status, result_json AS resultJson, error FROM device_commands WHERE id = ?').bind(id)
      .first<{ status: string; resultJson: string | null; error: string | null }>()
    if (row?.status === 'done') {
      let result: unknown = null
      try { result = row.resultJson ? JSON.parse(row.resultJson) : null }
      catch { result = row.resultJson }
      return { device: { id: device.id, name: device.name, platform: device.platform }, tool: input.tool, result }
    }
    if (row?.status === 'failed') fail(502, 'device_command_failed', row.error || 'The device could not complete the command')
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  await env.DB.prepare(`UPDATE device_commands SET status = 'failed', error = 'The device did not answer in time', completed_at = ? WHERE id = ? AND status IN ('queued', 'running')`)
    .bind(nowIso(), id).run()
  fail(504, 'device_timeout', 'The paired computer did not answer in time. Check that Zugoid for Mac is running and connected.')
}
