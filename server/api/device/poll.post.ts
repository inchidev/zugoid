import { cf, fail } from '../../utils/cf'
import { claimDeviceCommand, deviceFromBearer, touchDevice } from '../../utils/devices'

/** A paired computer asks for its next computer_use command. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const device = await deviceFromBearer(env, event)
  if (!device) fail(401, 'device_unauthorized', 'Send a paired device token')
  await touchDevice(env, device.id)
  const command = await claimDeviceCommand(env, device.id)
  setHeader(event, 'Cache-Control', 'no-store')
  return { command }
})
