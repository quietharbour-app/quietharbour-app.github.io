// The advisor's chats page. The database refuses everyone else.
(function () {
  'use strict';
  const { db, say, when, make } = window.App;
  const $ = function (id) { return document.getElementById(id); };
  const thread = window.Thread('advisor');
  let people = [];
  let current = null;
  let timer = null;

  function sessionNow(c) { return c.next_session_at && new Date(c.next_session_at) <= Date.now(); }

  function describe(c) {
    if (c.deleted_at) return 'Account deleted';
    if (c.blocked_at) return 'Blocked';
    if (sessionNow(c)) return 'Session happening now';
    if (c.next_session_at) return 'Next: ' + when.shortDay(c.next_session_at) + ', ' + when.time(c.next_session_at);
    if (c.last_session_at) return 'Last: ' + when.shortDay(c.last_session_at);
    return 'No sessions yet';
  }

  function rank(c) {
    if (sessionNow(c)) return 0;
    if (c.unread_messages) return 1;
    if (c.next_session_at) return 2;
    return c.deleted_at ? 4 : 3;
  }

  function draw() {
    people.sort(function (a, b) {
      return rank(a) - rank(b)
        || (rank(a) === 2 ? new Date(a.next_session_at) - new Date(b.next_session_at) : 0)
        || new Date(b.last_session_at || b.created_at) - new Date(a.last_session_at || a.created_at);
    });
    $('people').replaceChildren.apply($('people'), people.map(function (c) {
      const li = make('li');
      const button = make('button', 'person');
      button.type = 'button';
      if (c.id === current) button.setAttribute('aria-current', 'true');
      button.append(make('strong', '', c.nickname));
      if (c.unread_messages && c.id !== current) button.append(make('span', 'count', c.unread_messages + ' new'));
      button.append(make('small', '', describe(c)));
      button.addEventListener('click', function () { openChat(c.id); });
      li.append(button);
      return li;
    }));
    $('no-people').hidden = people.length > 0;
    const c = people.find(function (p) { return p.id === current; });
    if (c) {
      $('who').textContent = c.nickname;
      $('who-link').href = 'clients.html#' + c.id;
      $('who-info').textContent = (c.email ? c.email + '. ' : '') + describe(c) + '.';
      thread.allowWriting(!c.deleted_at, c.deleted_at ? 'This account was deleted' : 'Write a message');
    }
  }

  async function load() {
    const { data, error } = await db.rpc('admin_clients');
    if (error) { say($('page-notice'), 'Your chats could not be loaded. Check your internet and reload the page.', 'error'); return false; }
    say($('page-notice'), '');
    people = data;
    draw();
    return true;
  }
  function loadSoon() { clearTimeout(timer); timer = setTimeout(load, 700); }

  async function openChat(id) {
    if (id !== current) thread.clearDraft();
    current = id;
    $('desk').classList.add('reading');
    $('chat').hidden = false;
    $('pick').hidden = true;
    draw();
    await thread.open(id, 'No messages yet.');
    loadSoon();
  }

  $('back').addEventListener('click', function () {
    current = null;
    thread.clear();
    $('desk').classList.remove('reading');
    $('chat').hidden = true;
    $('pick').hidden = false;
    draw();
  });

  $('logout').addEventListener('click', async function () {
    await db.auth.signOut({ scope: 'local' });
    window.location.replace('index.html');
  });

  async function start() {
    const { data: { session } } = await db.auth.getSession();
    if (!session) { window.location.replace('login.html'); return; }
    const admin = await db.rpc('am_i_admin');
    if (!admin.error && !admin.data) { window.location.replace('account.html'); return; }
    const ok = await load();
    $('loading').hidden = true;
    if (!ok) return;
    $('desk').hidden = false;
    const wanted = location.hash.slice(1);  // opened from the client's page
    if (people.some(function (c) { return c.id === wanted; })) openChat(wanted);
    thread.listen(null, loadSoon);
    setInterval(function () { if (!document.hidden) load(); }, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
  }
  start();
})();
