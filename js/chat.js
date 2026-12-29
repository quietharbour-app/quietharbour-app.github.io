// The client's chat page.
(function () {
  'use strict';
  const { db, when } = window.App;
  const status = document.getElementById('status');
  const thread = window.Thread('client');
  let info = null;
  let offset = 0;  // difference between the server clock and this device
  let checking = false;

  function show(text, open) {
    if (status.textContent !== text) status.textContent = text;
    status.className = 'status' + (open ? ' open' : '');
  }

  async function check() {
    if (checking) return;
    checking = true;
    const { data, error } = await db.rpc('my_chat_status');
    checking = false;
    if (error) { if (!info) show('The chat could not be loaded. Check your internet and reload the page.'); return; }
    if (!data.length) { window.location.replace('account.html'); return; }  // blocked or deleted
    info = data[0];
    offset = new Date(info.server_now) - Date.now();
    tick();
  }

  function tick() {
    if (!info) return;
    const now = Date.now() + offset;
    const t = function (k) { return info[k] ? +new Date(info[k]) : null; };
    if (info.is_open) {
      if (t('closes_at') && now >= t('closes_at')) { info.is_open = false; thread.allowWriting(false); check(); return; }
      if (t('starts_at') && now >= t('opens_at')) {
        const left = Math.ceil((t('ends_at') - now) / 60000);
        if (now < t('starts_at')) show('Your chat is open. Your session starts at ' + when.time(info.starts_at) + '.', true);
        else if (left > 0) show('Your session is on. ' + left + (left === 1 ? ' minute' : ' minutes') + ' left.', true);
        else show('Your session time is over. You can write until ' + when.time(info.closes_at) + '.', true);
      } else show('Your chat is open.', true);
      thread.allowWriting(true, 'Write a message');
      return;
    }
    thread.allowWriting(false, 'Closed for now');
    if (t('opens_at')) {
      if (now >= t('opens_at')) { check(); return; }
      show('Your next session is on ' + when.day(info.starts_at) + ' at ' + when.time(info.starts_at)
        + '. You can write from ' + when.time(info.opens_at) + '.');
    } else {
      show('You can write here during a booked session. Book a time in your account.');
    }
  }

  async function start() {
    const { data: { session } } = await db.auth.getSession();
    if (!session) { window.location.replace('login.html?next=chat'); return; }
    const admin = await db.rpc('am_i_admin');
    if (admin.data) { window.location.replace('chats.html'); return; }
    thread.allowWriting(false);
    thread.onClosed(check);
    await check();
    if (!info) return;
    document.getElementById('chat').hidden = false;
    await thread.open(session.user.id, 'No messages yet.');
    thread.listen('client_id=eq.' + session.user.id);
    setInterval(tick, 5000);
    setInterval(check, 60000);  // notices a cancelled or new booking
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  }
  start();
})();
