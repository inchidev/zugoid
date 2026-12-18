import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'

/** A real signed HTTP delivery exercises parsing, storage, deduplication and permanent rejection. */
export async function testInboundMail({ runtimes, origins, signingSecret, api }) {
  const db = await runtimes.alpha.getD1Database('DB')
  const mailbox = crypto.randomUUID(), domain = crypto.randomUUID()
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO users(id,display_name,status,role_id,joined_at) VALUES('mail-external','Email','removed',NULL,NULL)"),
    db.prepare("INSERT INTO channels(id,name,type,visibility) VALUES(?,'QA inbound mail','text','private')").bind(mailbox),
    db.prepare("INSERT INTO email_domains(id,zone_id,domain,app_hostname) VALUES(?,'fixture','inbound.example.test','localhost')").bind(domain),
    db.prepare("INSERT INTO email_mailboxes(channel_id,domain_id,local_part,display_name) VALUES(?,?,'support','QA inbound')").bind(mailbox, domain),
  ])
  const from = 'sender@example.test', to = 'support@inbound.example.test'
  const deliver = async (raw, authenticated = true) => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', signingSecret).update(`${timestamp}.${from}.${to}.`).update(raw).digest('hex')
    return runtimes.alpha.dispatchFetch(origins.alpha + '/api/email/inbound', { method: 'POST', headers: {
      'Content-Type': 'message/rfc822', 'x-zugoid-email-timestamp': timestamp, 'x-zugoid-email-from': from, 'x-zugoid-email-to': to,
      'x-zugoid-email-signature': authenticated ? signature : '0'.repeat(64),
    }, body: raw })
  }
  const raw = ['From: Sender <sender@example.test>', 'To: support@inbound.example.test', 'Message-ID: <qa-inbound@example.test>',
    'Subject: =?UTF-8?B?UXVhbGl0eSDwn5iA?=', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="qa"', '',
    '--qa', 'Content-Type: multipart/alternative; boundary="alt"', '',
    '--alt', 'Content-Type: text/plain; charset=UTF-8', '', 'Signed inbound smoke. Click here',
    '--alt', 'Content-Type: text/html; charset=UTF-8', '', '<p>Signed inbound smoke. Click <a href="https://example.test/review">here</a></p><img src="https://tracker.test/pixel">',
    '--alt--', '--qa', 'Content-Type: text/plain',
    'Content-Disposition: attachment; filename="evidence.txt"', 'Content-Transfer-Encoding: base64', '', Buffer.from('private evidence').toString('base64'), '--qa--'].join('\r\n')
  assert.equal((await deliver(raw, false)).status, 401)
  assert.equal((await deliver(raw)).status, 202)
  assert.equal((await deliver(raw)).status, 202)
  const stored = await db.prepare('SELECT subject FROM email_threads WHERE mailbox_channel_id=?').bind(mailbox).all()
  assert.equal(stored.results.length, 1); assert.equal(stored.results[0].subject, 'Quality 😀')
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM email_messages WHERE mailbox_channel_id=?').bind(mailbox).first()).n, 1)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM attachments a JOIN email_messages em ON em.message_id=a.message_id WHERE em.mailbox_channel_id=?').bind(mailbox).first()).n, 1)
  const message = await db.prepare('SELECT thread_channel_id, message_id FROM email_messages WHERE mailbox_channel_id=?').bind(mailbox).first()
  const threadPath = '/api/mail/threads/' + message.thread_channel_id
  const path = threadPath + '/messages/' + message.message_id + '/html'
  await db.prepare("INSERT OR IGNORE INTO channel_members(channel_id,user_id,joined_at) SELECT ?, owner_id, datetime('now') FROM server").bind(mailbox).run()
  await api('alpha', path, { expected: 404 })
  await db.prepare("INSERT INTO grants(id, member_id, permissions, mailbox_id, created_at) SELECT ?, owner_id, ?, ?, datetime('now') FROM server").bind(crypto.randomUUID(), 1 << 29, mailbox).run()
  const detail = (await api('alpha', threadPath)).payload.messages[0]
  assert.equal(detail.email.hasOriginal, true)
  assert.equal(detail.content, 'Signed inbound smoke. Click here')
  assert.ok(!JSON.stringify(detail).includes('/mail/raw/'))
  const formatted = await api('alpha', path)
  assert.match(formatted.payload.html, /href="https:\/\/example.test\/review"/)
  assert.doesNotMatch(formatted.payload.html, /tracker|private evidence/)
  assert.match(formatted.response.headers.get('cache-control'), /no-store/)
  await api('alpha', threadPath + '/messages/' + crypto.randomUUID() + '/html', { expected: 404 })
  const history = (await api('alpha', threadPath + '/history')).payload
  assert.deepEqual(history.messages.map(m => m.id), [message.message_id])
  const read = messageId => ({ method: 'POST', body: { messageId, generation: 0 } })
  await api('alpha', threadPath + '/read', { ...read(crypto.randomUUID()), expected: 404 })
  await db.prepare('DELETE FROM channel_reads WHERE channel_id=?').bind(message.thread_channel_id).run()
  await api('alpha', threadPath + '/read', read(message.message_id))
  assert.equal((await db.prepare('SELECT last_read_message_id AS id FROM channel_reads WHERE channel_id=? AND user_id=(SELECT owner_id FROM server)').bind(message.thread_channel_id).first()).id, message.message_id)
  const oversized = 'From: sender@example.test\r\nTo: support@inbound.example.test\r\nSubject: ' + 'a'.repeat(2 * 1024 * 1024 + 1) + '\r\n\r\nBody'
  const refusal = await deliver(oversized)
  assert.equal(refusal.status, 422)
  assert.match(await refusal.text(), /parser limits/)
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM email_messages WHERE mailbox_channel_id=?').bind(mailbox).first()).n, 1)
  console.log('PASS: real signed inbound RFC822 HTTP, encoded subject, multipart attachment, deduplicated storage and permanent parser-limit refusal')
}
