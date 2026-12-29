(function () {
  'use strict';
  const { db, say, busy, explain, when, make } = window.App;
  const $ = function (id) { return document.getElementById(id); };
  const notice = $('notice');

  async function logOut(where) {
    await db.auth.signOut({ scope: 'local' });
    window.location.replace(where || 'index.html');
  }

  function showOnly(id) {
    $('loading').hidden = true;
    $(id).hidden = false;
    $('logout').hidden = false;
  }

  async function start() {
    const { data: { session } } = await db.auth.getSession();
    if (!session) { window.location.replace('login.html'); return; }

    const admin = await db.rpc('am_i_admin');
    if (admin.error) {
      $('loading').hidden = true;
      $('logout').hidden = false;
      say(notice, 'Your account could not be loaded. Check your internet and reload the page.', 'error');
      return;
    }
    if (admin.data) { window.location.replace('admin.html'); return; }

    const [client, sessions] = await Promise.all([
      db.from('clients').select('nickname, improvement_consent, blocked_at').eq('id', session.user.id).maybeSingle(),
      db.rpc('my_sessions')
    ]);
    if (client.error || sessions.error) {
      $('loading').hidden = true;
      $('logout').hidden = false;
      say(notice, 'Your account could not be loaded. Check your internet and reload the page.', 'error');
      return;
    }
    if (!client.data) { showOnly('incomplete'); return; }

    if (client.data.blocked_at) {
      $('booking-area').hidden = true;
      say(notice, 'This account is closed for booking and chat. You can still delete it below.', 'error');
    } else {
      showBalance(sessions.data[0]);
      await refresh();
    }
    $('hello').textContent = 'Hello, ' + client.data.nickname;
    $('improve').checked = client.data.improvement_consent;
    showOnly('client');
  }

  // ---------- Sessions and booking ----------
  let remaining = 0;
  let slots = [];
  let chosenDay = '';
  let chosenSlot = null;
  let toCancel = null;

  function showBalance(s) {
    remaining = s.remaining;
    $('remaining').textContent = s.remaining;
    $('total').textContent = s.total;
    $('meter').max = s.total;
    $('meter').value = s.remaining;
  }

  async function refresh() {
    const [balance, free, mine] = await Promise.all([
      db.rpc('my_sessions'),
      db.rpc('available_slots'),
      db.from('bookings').select('id, starts_at, ends_at, attended_at').eq('status', 'confirmed').order('starts_at')
    ]);
    if (balance.error || free.error || mine.error) {
      say(notice, 'Your sessions could not be loaded. Check your internet and reload the page.', 'error');
      return;
    }
    if (balance.data[0]) showBalance(balance.data[0]);
    slots = free.data;
    drawSessions(mine.data);
    drawPicker();
    const gone = await db.rpc('my_deletion_date');
    const date = !gone.error && typeof gone.data === 'string' ? gone.data : null;
    $('removal').hidden = !date;
    if (date) {
      $('removal').textContent = 'Your chat will be removed on ' + when.day(date)
        + ' unless you book another session before then.';
    }
  }

  function sessionRow(b) {
    const li = make('li');
    const text = make('div');
    text.append(make('strong', '', when.day(b.starts_at)), make('span', '', when.range(b.starts_at, b.ends_at)));
    li.append(text);
    return li;
  }

  function drawSessions(all) {
    const now = Date.now();
    const upcoming = all.filter(function (b) { return new Date(b.ends_at) > now; });
    const past = all.filter(function (b) { return new Date(b.ends_at) <= now; }).reverse();
    $('upcoming').replaceChildren.apply($('upcoming'), upcoming.map(function (b) {
      const li = sessionRow(b);
      if (new Date(b.starts_at) > now) {
        const button = make('button', 'button plain', 'Cancel session');
        button.type = 'button';
        button.setAttribute('aria-label', 'Cancel session on ' + when.day(b.starts_at) + ' at ' + when.time(b.starts_at));
        button.addEventListener('click', function () {
          toCancel = b;
          $('cancel-text').textContent = when.day(b.starts_at) + ', ' + when.range(b.starts_at, b.ends_at)
            + '. You get this free session back.';
          $('cancel-dialog').showModal();
        });
        li.append(button);
      } else {
        li.append(make('span', 'tag', 'Happening now'));
      }
      return li;
    }));
    $('no-upcoming').hidden = upcoming.length > 0;
    $('past').replaceChildren.apply($('past'), past.map(function (b) {
      const li = sessionRow(b);
      li.append(make('span', 'tag', b.attended_at ? 'Completed' : 'Missed, not counted'));
      return li;
    }));
    $('past-area').hidden = past.length === 0;
  }

  function chip(label, pressed, onClick) {
    const button = make('button', 'chip', label);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(pressed));
    button.addEventListener('click', onClick);
    return button;
  }

  function drawPicker() {
    const canBook = remaining > 0 && slots.length > 0;
    $('picker').hidden = !canBook;
    $('book-info').textContent =
      remaining <= 0 ? 'You have used all your free sessions. Cancel an upcoming session if you want to change the time.'
      : !slots.length ? 'There are no free times right now. New times are added often, so check again soon.'
      : 'Times are shown for your device: ' + when.zoneName() + '.';
    if (!canBook) { chosenSlot = null; return; }

    const days = [];
    slots.forEach(function (s) { const k = when.key(s.starts_at); if (days.indexOf(k) < 0) days.push(k); });
    if (days.indexOf(chosenDay) < 0) chosenDay = days[0];
    if (chosenSlot && !slots.some(function (s) { return s.id === chosenSlot.id; })) chosenSlot = null;

    const daySlots = slots.filter(function (s) { return when.key(s.starts_at) === chosenDay; });
    $('days').replaceChildren.apply($('days'), days.map(function (k) {
      const first = slots.find(function (s) { return when.key(s.starts_at) === k; });
      return chip(when.shortDay(first.starts_at), k === chosenDay, function () {
        chosenDay = k; chosenSlot = null; drawPicker(); focusPressed('days');
      });
    }));
    $('times').replaceChildren.apply($('times'), daySlots.map(function (s) {
      return chip(when.time(s.starts_at), !!chosenSlot && s.id === chosenSlot.id, function () {
        chosenSlot = s; drawPicker(); focusPressed('times');
      });
    }));
    $('confirm').hidden = !chosenSlot;
    if (chosenSlot) {
      $('chosen').textContent = when.day(chosenSlot.starts_at) + ', ' + when.range(chosenSlot.starts_at, chosenSlot.ends_at);
    }
  }

  function focusPressed(id) {
    const el = $(id).querySelector('[aria-pressed=true]');
    if (el) el.focus();
  }

  $('book').addEventListener('click', async function () {
    if (!chosenSlot) return;
    const slot = chosenSlot;
    busy(this, true, 'Booking');
    const { error } = await db.rpc('book_slot', { p_slot_id: slot.id, p_timezone: when.zone });
    busy(this, false);
    chosenSlot = null;
    await refresh();
    if (error) say(notice, explain(error), 'error');
    else say(notice, 'Session booked for ' + when.day(slot.starts_at) + ' at ' + when.time(slot.starts_at) + '. A confirmation email will arrive in a few minutes.', 'good');
    notice.scrollIntoView({ block: 'center' });
  });

  $('cancel-keep').addEventListener('click', function () { $('cancel-dialog').close(); });
  $('cancel-confirm').addEventListener('click', async function () {
    busy(this, true, 'Cancelling');
    const { error } = await db.rpc('cancel_booking', { p_booking_id: toCancel.id });
    busy(this, false);
    $('cancel-dialog').close();
    await refresh();
    if (error) say(notice, explain(error), 'error');
    else say(notice, 'Session cancelled. You have the free session back.', 'good');
    notice.scrollIntoView({ block: 'center' });
  });

  // Show fresh times when she comes back to this tab.
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !$('client').hidden && !$('booking-area').hidden) refresh();
  });

  $('logout').addEventListener('click', function () { logOut(); });

  $('improve').addEventListener('change', async function () {
    const box = this;
    box.disabled = true;
    const { error } = await db.rpc('set_improvement_consent', { p_value: box.checked });
    box.disabled = false;
    if (error) {
      box.checked = !box.checked;
      $('improve-status').textContent = 'Not saved. Try again.';
      return;
    }
    $('improve-status').textContent = 'Saved';
  });

  const dialog = $('delete-dialog');
  $('delete-open').addEventListener('click', function () { dialog.showModal(); });
  $('delete-cancel').addEventListener('click', function () { dialog.close(); });
  $('delete-confirm').addEventListener('click', async function () {
    busy(this, true, 'Deleting');
    const { error } = await db.rpc('delete_my_account');
    if (error) {
      busy(this, false);
      dialog.close();
      say(notice, 'Your account was not deleted. Try again in a moment.', 'error');
      return;
    }
    await logOut('login.html?deleted');
  });

  start();
})();
