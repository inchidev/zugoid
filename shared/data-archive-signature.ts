/** Every part is bound to one export and position. Never execute SQL from an uploaded archive. */
const utf8 = new TextEncoder()
export function archiveKey(secret: string) {
  return crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function message(archive: string, part: number, payload: string) {
  return utf8.encode(JSON.stringify(['zugoid/data-backup/v1', archive, part, payload]))
}

export async function signPart(key: CryptoKey, archive: string, part: number, payload: string) {
  const signature = await crypto.subtle.sign('HMAC', key, message(archive, part, payload))
  return { payload, mac: btoa(String.fromCharCode(...new Uint8Array(signature))) }
}

export function verifyPart(key: CryptoKey, archive: string, part: number, value: { payload: string; mac: string }) {
  if (!/^[A-Za-z0-9+/]{43}=$/u.test(value.mac)) return false
  const bytes = Uint8Array.from(atob(value.mac), c => c.charCodeAt(0))
  return crypto.subtle.verify('HMAC', key, bytes, message(archive, part, value.payload))
}
