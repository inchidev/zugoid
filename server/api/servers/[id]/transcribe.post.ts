import { isSpeechChunk, SPEECH_CHUNK_BYTES } from '../../../../shared/audio'
import { hasPermission, Permission } from '../../../../shared/permissions'
import { creationSpaceId } from '../../../../shared/spaces'
import { requireHumanMember } from '../../../utils/guards'
import { cf, fail } from '../../../utils/cf'
import { requireRate } from '../../../utils/message-service'
import { requireVoiceQuota } from '../../../utils/space-quota'
import { transcribeRecordingVoice } from '../../../utils/task-recordings'
import { aiFunctionConfig } from '../../../utils/ai-functions'

// Shared by a person's chat draft, received audio and Desktop dictation. No message or file is created.
export default defineEventHandler(async event => {
  const actor = await requireHumanMember(event, getRouterParam(event, 'id')!)
  const space = creationSpaceId(actor.authorization)
  const flags = actor.authorization.principal.permissions
  if (!space || !(hasPermission(flags, Permission.sendMessages) || hasPermission(flags, Permission.useAgents))) {
    fail(403, 'forbidden', 'Choose a Space where you can send messages or use agents.')
  }
  const { env } = cf(event)
  const audio = await readRawBody(event, false)
  if (!audio || audio.byteLength > SPEECH_CHUNK_BYTES || !isSpeechChunk(audio)) fail(400, 'bad_audio', 'Send up to one minute of 16 kHz mono PCM WAV.')
  const { model } = await aiFunctionConfig(env, 'audio.transcribe')
  if (!model && !env.AI) fail(409, 'voice_unset', 'Set up Voice transcription in Models → Defaults.')
  await requireRate(env, { key: 'user:' + actor.user.id + ':speech', limit: 60, windowMs: 60_000 }, 'Too many voice requests. Try again in a minute.')
  await requireVoiceQuota(env, space)
  setHeader(event, 'Cache-Control', 'private, no-store')
  const segments = await transcribeRecordingVoice(env, actor.user.id, audio, 0, model ? 'configured' : 'auto')
  return { text: segments.map(segment => segment.text).join(' ').trim() }
})
