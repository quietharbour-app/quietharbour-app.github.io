// =====================================================================
// EMAILS: runs in Google Apps Script, inside the separate Gmail account.
// There are no secrets in this file. The secret token is created by
// setup() and stays in this script's own Properties.
//
// First time: choose "setup" at the top and click Run.
// =====================================================================

const SITE_NAME = 'Quiet Harbour';
const SITE_URL = 'https://quietharbour-app.github.io/';
const ADVISOR_TIMEZONE = 'Asia/Kolkata';
const SUPABASE_URL = 'https://gvstoqmdbnyfondwzbgy.supabase.co';
const SUPABASE_KEY = 'sb_publishable_Ibs8TDIl3ESwMCBMfE5-hg_AB4915sE';  // public key

// Run once. Safe to run again: it keeps the same token.
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN')) {
    props.setProperty('TOKEN', Utilities.getUuid() + Utilities.getUuid());
  }
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendWaitingEmails') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendWaitingEmails').timeBased().everyMinutes(5).create();
  console.log('CONNECTION CODE (safe to share): ' + fingerprint(props.getProperty('TOKEN')));
}

// Runs by itself every 5 minutes. You can also run it by hand to test.
function sendWaitingEmails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const emails = ask('email_claim', {});
    const sent = [];
    emails.forEach(function (e) {
      if (!e.recipient) { sent.push(e.id); return; }  // account was deleted
      try {
        const m = write(e);
        MailApp.sendEmail({ to: e.recipient, subject: m.subject, body: m.lines.join('\n\n'), name: SITE_NAME });
        sent.push(e.id);
      } catch (err) {
        console.error('Email ' + e.id + ' was not sent and will be tried again: ' + err.message);
      }
    });
    if (sent.length) ask('email_done', { p_ids: sent });
    console.log('Connected. Emails sent: ' + sent.length);
  } finally {
    lock.releaseLock();
  }
}

// The text of each email. Subjects and text stay neutral on purpose.
function write(e) {
  const forAdvisor = e.kind.indexOf('advisor') === 0;
  const zone = forAdvisor ? ADVISOR_TIMEZONE : e.timezone;
  const start = new Date(e.starts_at);
  const day = Utilities.formatDate(start, zone, 'EEEE, d MMMM yyyy');
  const time = Utilities.formatDate(start, zone, 'h:mm a') + ' to '
    + Utilities.formatDate(new Date(e.ends_at), zone, 'h:mm a')
    + ' (' + Utilities.formatDate(start, zone, 'zzzz') + ')';
  const when = 'Date: ' + day + '\nTime: ' + time;
  const hello = 'Hello ' + e.nickname + ',';

  switch (e.kind) {
    case 'client_confirmed':
      return { subject: 'Your appointment is confirmed', lines: [hello, 'Your appointment is confirmed.', when,
        'At that time, open your chat here:\n' + SITE_URL + 'chat.html',
        'To cancel, log in to your account any time before the start:\n' + SITE_URL + 'account.html', SITE_NAME] };
    case 'client_reminder':
      return { subject: 'Your appointment starts soon', lines: [hello, 'Your appointment starts in about 10 minutes.', when,
        'Open your chat here:\n' + SITE_URL + 'chat.html', SITE_NAME] };
    case 'client_cancelled':
      return { subject: 'Your appointment was cancelled', lines: [hello,
        'This appointment was cancelled and will not take place.', when,
        'It does not count towards your free sessions. You can choose another time here:\n' + SITE_URL + 'account.html', SITE_NAME] };
    case 'advisor_booked':
      return { subject: 'New booking: ' + day, lines: [e.nickname + ' booked a session.', when,
        'Your schedule:\n' + SITE_URL + 'admin.html'] };
    case 'advisor_cancelled':
      return { subject: 'Booking cancelled: ' + day, lines: [e.nickname + ' cancelled a session.', when,
        'This time is open for booking again. Your schedule:\n' + SITE_URL + 'admin.html'] };
  }
  throw new Error('Unknown email type: ' + e.kind);
}

function ask(name, data) {
  data.p_token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!data.p_token) throw new Error('Run setup first.');
  const answer = UrlFetchApp.fetch(SUPABASE_URL + '/rest/v1/rpc/' + name, {
    method: 'post', contentType: 'application/json', headers: { apikey: SUPABASE_KEY },
    payload: JSON.stringify(data), muteHttpExceptions: true
  });
  const text = answer.getContentText();
  if (answer.getResponseCode() >= 300) {
    if (text.indexOf('Not connected') >= 0) throw new Error('The connection code is not added to the database yet.');
    throw new Error('Supabase answered ' + answer.getResponseCode() + ': ' + text);
  }
  return text ? JSON.parse(text) : null;
}

function fingerprint(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
