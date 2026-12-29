// The advisor's client list, client details, summaries and blocking.
// The database refuses everyone else.
(function () {
  'use strict';
  const { db, say, busy, explain, when, make } = window.App;
  const $ = function (id) { return document.getElementById(id); };
  const notice = $('notice');
  let clients = [];
  let client = null;
  let dirty = false;  // a summary has unsaved text
  let ready = false;

  function date(d) { return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' }); }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  async function load() {
    const { data, error } = await db.rpc('admin_clients');
    if (error) { say(notice, 'Clients could not be loaded. Check your internet and reload the page.', 'error'); return false; }
    clients = data;
    return true;
  }

  // ---------- List ----------
  function drawList() {
    const word = $('search').value.trim().toLowerCase();
    const found = clients.filter(function (c) {
      return !word || c.nickname.toLowerCase().includes(word) || (c.email || '').toLowerCase().includes(word);
    });
    $('clients').replaceChildren.apply($('clients'), found.map(function (c) {
      const li = make('li');
      const text = make('div');
      const name = make('strong');
      const link = make('a', '', c.nickname);
      link.href = '#' + c.id;
      name.append(link);
      text.append(name, make('span', '', (c.email ? c.email + '. ' : '') + plural(c.sessions_used, 'session') + ' used.'));
      li.append(text);
      if (c.deleted_at) li.append(make('span', 'tag', 'Deleted'));
      else if (c.blocked_at) li.append(make('span', 'tag', 'Blocked'));
      return li;
    }));
    $('no-clients').hidden = found.length > 0;
  }
  $('search').addEventListener('input', drawList);

  // ---------- One client ----------
  async function showDetail(id) {
    const [person, sessions, limit, removal] = await Promise.all([
      db.from('clients').select('confirmed_18_at, agreed_terms_at, terms_version').eq('id', id).maybeSingle(),
      db.from('bookings').select('id, starts_at, ends_at, status, cancelled_by, attended_at, summaries(main_topic, discussed, next_step, updated_at)')
        .eq('client_id', id).order('starts_at', { ascending: false }),
      db.from('settings').select('free_session_limit').single(),
      db.rpc('admin_deletion_dates')
    ]);
    if (location.hash.slice(1) !== id) return;
    if (person.error || sessions.error || limit.error || !person.data) {
      say(notice, 'This client could not be loaded. Reload the page and try again.', 'error');
      return;
    }
    const c = client;
    dirty = false;
    $('name').textContent = c.nickname;
    $('to-chat').href = 'chats.html#' + c.id;
    const rows = [
      ['Email', c.email || 'Removed'],
      ['Free sessions left', Math.max(limit.data.free_session_limit - c.sessions_used, 0) + ' of ' + limit.data.free_session_limit],
      ['Joined', date(c.created_at)],
      ['Confirmed 18 or older', date(person.data.confirmed_18_at)],
      ['Agreed to terms', date(person.data.agreed_terms_at)],
      ['Chats may improve the service', c.improvement_consent ? 'Yes' : 'No']
    ];
    if (c.blocked_at) rows.push(['Blocked', date(c.blocked_at)]);
    if (c.deleted_at) rows.push(['Account deleted', date(c.deleted_at)]);
    const gone = !removal.error && Array.isArray(removal.data)
      && removal.data.find(function (r) { return r.client_id === id; });
    if (gone) rows.push([c.deleted_at ? 'Everything is removed on' : 'Chats and summaries are removed on', date(gone.remove_at)]);
    $('data').replaceChildren.apply($('data'), rows.map(function (r) {
      const d = make('div');
      d.append(make('dt', '', r[0]), make('dd', '', r[1]));
      return d;
    }));
    $('sessions').replaceChildren.apply($('sessions'), sessions.data.map(sessionCard));
    $('no-sessions').hidden = sessions.data.length > 0;
    drawBlock();
    $('list').hidden = true;
    $('detail').hidden = false;
  }

  function sessionCard(b) {
    const now = Date.now();
    const started = new Date(b.starts_at) <= now;
    const ended = new Date(b.ends_at) <= now;
    const label = b.status === 'cancelled' ? (b.cancelled_by === 'advisor' ? 'Cancelled by you' : 'Cancelled by client')
      : !started ? 'Upcoming' : !ended ? 'Happening now' : b.attended_at ? 'Completed' : 'Missed';
    const li = make('li');
    const top = make('div', 'card-top');
    top.append(make('strong', '', date(b.starts_at) + ', ' + when.range(b.starts_at, b.ends_at)), make('span', 'tag', label));
    li.append(top);
    if (b.status === 'confirmed' && started) {
      const area = make('div');
      li.append(area);
      const found = Array.isArray(b.summaries) ? b.summaries[0] : b.summaries;
      if (found) showSummary(area, b, found);
      else offerSummary(area, b);
    }
    return li;
  }

  function action(label, onClick) {
    const button = make('button', 'button plain', label);
    button.type = 'button';
    button.addEventListener('click', onClick);
    return button;
  }

  function offerSummary(area, b) {
    area.replaceChildren(action('Write summary', function () { editSummary(area, b, null); }));
    area.firstChild.style.marginTop = '.9rem';
  }

  function showSummary(area, b, s) {
    const dl = make('dl', 'summary');
    [['Main topic', s.main_topic], ['What we discussed', s.discussed], ['Next step', s.next_step]].forEach(function (r) {
      if (r[1]) dl.append(make('dt', '', r[0]), make('dd', '', r[1]));
    });
    area.replaceChildren(dl, action('Edit summary', function () { editSummary(area, b, s); }));
  }

  function editSummary(area, b, old) {
    const form = make('form');
    function field(name, label, rows, max, required) {
      const box = make('div', 'field');
      const id = name + '-' + b.id;
      const l = make('label', '', label);
      l.htmlFor = id;
      const input = make(rows ? 'textarea' : 'input');
      if (rows) input.rows = rows;
      input.id = id;
      input.maxLength = max;
      input.required = required;
      input.autocomplete = 'off';
      input.value = old ? old[name] : '';
      input.addEventListener('input', function () { dirty = true; });
      box.append(l, input);
      form.append(box);
      return input;
    }
    const topic = field('main_topic', 'Main topic', 0, 200, false);
    const discussed = field('discussed', 'What we discussed', 6, 20000, true);
    const next = field('next_step', 'Next step', 3, 4000, false);
    const message = make('p', 'notice');
    message.hidden = true;
    message.setAttribute('role', 'status');
    const choices = make('div', 'choices');
    const save = make('button', 'button', 'Save summary');
    save.type = 'submit';
    choices.append(save, action('Discard changes', function () {
      dirty = false;
      if (old) showSummary(area, b, old); else offerSummary(area, b);
    }));
    form.append(message, choices);
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      const values = { main_topic: topic.value.trim(), discussed: discussed.value.trim(), next_step: next.value.trim() };
      if (!values.discussed) { say(message, 'Write something under What we discussed.', 'error'); discussed.focus(); return; }
      busy(save, true, 'Saving');
      const result = old
        ? await db.from('summaries').update(values).eq('booking_id', b.id).select('booking_id')
        : await db.from('summaries').insert(Object.assign({ booking_id: b.id, client_id: client.id }, values));
      busy(save, false);
      if (result.error || (old && !result.data.length)) {
        const twice = result.error && result.error.code === '23505';
        say(message, twice ? 'This session already has a summary. Copy your text, then reload the page.'
          : 'The summary was not saved. Your text is still here. Check your internet and save again.', 'error');
        return;
      }
      dirty = false;
      showSummary(area, b, values);
    });
    area.replaceChildren(form);
    topic.focus();
  }

  // ---------- Blocking ----------
  function drawBlock() {
    const c = client;
    $('block-area').hidden = !!c.deleted_at;
    $('block-title').textContent = c.blocked_at ? 'Unblock this client' : 'Block this client';
    $('block-text').textContent = c.blocked_at
      ? 'She cannot book, chat or sign up again with this email.'
      : 'Use this for abuse. She can no longer book or chat, and her upcoming sessions are cancelled.';
    $('block-open').textContent = c.blocked_at ? 'Unblock client' : 'Block client';
  }
  $('block-open').addEventListener('click', function () {
    const blocked = !!client.blocked_at;
    $('block-question').textContent = (blocked ? 'Unblock ' : 'Block ') + client.nickname + '?';
    $('block-explain').textContent = blocked
      ? 'She can book and chat again. Sessions that were cancelled do not come back.'
      : 'Upcoming sessions are cancelled now. Her chats and your summaries stay here, and you can unblock her later.';
    $('block-confirm').textContent = blocked ? 'Unblock client' : 'Block client';
    $('block-confirm').className = 'button' + (blocked ? '' : ' danger');
    $('block-dialog').showModal();
  });
  $('block-cancel').addEventListener('click', function () { $('block-dialog').close(); });
  $('block-confirm').addEventListener('click', async function () {
    if (dirty && !window.confirm('A summary is not saved. Continue and lose it?')) return;
    const block = !client.blocked_at;
    const name = client.nickname;
    busy(this, true, block ? 'Blocking' : 'Unblocking');
    const { error } = await db.rpc('admin_set_blocked', { p_client_id: client.id, p_blocked: block });
    busy(this, false);
    $('block-dialog').close();
    if (error) { say(notice, explain(error), 'error'); }
    else {
      dirty = false;
      if (await load()) await route();
      say(notice, name + (block ? ' is blocked.' : ' is unblocked.'), 'good');
    }
    notice.scrollIntoView({ block: 'center' });
  });

  // ---------- Which view: clients.html is the list, clients.html#id is one client ----------
  async function route() {
    if (!ready) return;
    const id = location.hash.slice(1);
    say(notice, '');
    client = clients.find(function (c) { return c.id === id; }) || null;
    if (client) { await showDetail(id); return; }
    if (id) say(notice, 'This client was not found.', 'error');
    $('detail').hidden = true;
    $('list').hidden = false;
    drawList();
  }

  let goingBack = false;
  window.addEventListener('hashchange', async function (e) {
    if (goingBack) { goingBack = false; return; }
    if (dirty && !window.confirm('A summary is not saved. Leave and lose it?')) {
      goingBack = true;
      location.replace(e.oldURL);
      return;
    }
    dirty = false;
    await load();
    await route();
    window.scrollTo(0, 0);
    if (client) $('name').focus({ preventScroll: true });
  });
  // Quick exit clears the login first, so it never waits for this question.
  window.addEventListener('beforeunload', function (e) {
    if (dirty && document.documentElement.style.display !== 'none') e.preventDefault();
  });

  $('logout').addEventListener('click', async function () {
    if (dirty && !window.confirm('A summary is not saved. Log out and lose it?')) return;
    dirty = false;
    await db.auth.signOut({ scope: 'local' });
    window.location.replace('index.html');
  });

  async function start() {
    const { data: { session } } = await db.auth.getSession();
    if (!session) { window.location.replace('login.html'); return; }
    const admin = await db.rpc('am_i_admin');
    if (!admin.error && !admin.data) { window.location.replace('account.html'); return; }
    ready = await load();
    $('loading').hidden = true;
    await route();
  }
  start();
})();
