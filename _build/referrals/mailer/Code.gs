// Sends the referral board's email alerts from this Google account. It can send mail but cannot read any.
const API = 'https://sdezvgwldlojltmbawil.supabase.co/functions/v1/referrals'

// Run once by hand. Logs the client ID to store in referrals.settings.mail_client_id.
function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t))
  ScriptApp.newTrigger('sendPending').timeBased().everyMinutes(5).create()
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(ScriptApp.getIdentityToken().split('.')[1])).getDataAsString())
  console.log('client id: ' + claims.aud + ' account: ' + claims.email)
}

function sendPending() {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(1000)) return
  try {
    const limit = Math.min(MailApp.getRemainingDailyQuota(), 25)
    if (limit < 1) return
    const sent = []
    try {
      for (const m of call({ limit }).mail) {
        MailApp.sendEmail({ to: m.to, subject: m.subject, htmlBody: m.html, name: "Joben's referral board" })
        sent.push(m.id)
      }
    } finally {
      if (sent.length) call({ sent })
    }
  } finally {
    lock.releaseLock()
  }
}

function call(input) {
  const res = UrlFetchApp.fetch(API, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify(Object.assign({ action: 'mailer', token: ScriptApp.getIdentityToken() }, input)),
  })
  if (res.getResponseCode() !== 200) throw new Error('Referral board answered ' + res.getResponseCode() + ': ' + res.getContentText())
  return JSON.parse(res.getContentText())
}
