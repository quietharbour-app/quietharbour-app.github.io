// The message list and the writing box. Used by the client's chat page and
// by the advisor's chats page.
(function () {
  'use strict';
  const { db, site, say, busy, when, make } = window.App;
  const PAGE = 50;
  const FIELDS = 'id, client_id, sender, body, created_at';

  // me: 'client' or 'advisor'
  window.Thread = function (me) {
    const box = document.getElementById('thread');
    const older = document.getElementById('older');
    const form = document.getElementById('composer');
    const input = document.getElementById('message');
    const send = form.querySelector('button');
    const notice = document.getElementById('notice');
    let clientId = null;
    let messages = new Map();
    let emptyText = '';
    let closedHandler = null;

    function sorted() { return Array.from(messages.values()).sort(function (a, b) { return a.id - b.id; }); }
    function atBottom() { return box.scrollHeight - box.scrollTop - box.clientHeight < 80; }
    function toBottom() { box.scrollTop = box.scrollHeight; }

    function draw() {
      const list = sorted();
      const out = [];
      let lastDay = '';
      list.forEach(function (m) {
        const k = when.key(m.created_at);
        if (k !== lastDay) { out.push(make('p', 'date', when.day(m.created_at))); lastDay = k; }
        const mine = m.sender === me;
        const bubble = make('div', 'bubble' + (mine ? ' mine' : ''));
        // textContent: whatever someone types is shown as plain text, never run as code.
        bubble.append(make('span', 'sr', mine ? 'You: ' : (me === 'client' ? 'Advisor: ' : 'Client: ')),
          make('span', '', m.body), make('time', '', when.time(m.created_at)));
        out.push(bubble);
      });
      if (!list.length) out.push(make('p', 'empty', emptyText));
      box.replaceChildren.apply(box, out);
    }

    function markRead() {
      if (document.hidden || !clientId) return;
      const unread = Array.from(messages.values()).some(function (m) { return m.sender !== me && !m.seen; });
      if (!unread) return;
      messages.forEach(function (m) { m.seen = true; });
      db.rpc('mark_messages_read', { p_client_id: clientId }).then(function () {});
    }

    function add(rows, keepPlace) {
      const fresh = rows.filter(function (m) { return m.client_id === clientId && !messages.has(m.id); });
      if (!fresh.length) return;
      const stick = !keepPlace && (atBottom() || fresh.some(function (m) { return m.sender === me; }));
      const before = box.scrollHeight - box.scrollTop;
      fresh.forEach(function (m) { messages.set(m.id, m); });
      draw();
      if (stick) toBottom();
      else if (keepPlace) box.scrollTop = box.scrollHeight - before;
      markRead();
      if (document.hidden && fresh.some(function (m) { return m.sender !== me; })) document.title = '(1) ' + site.name;
    }

    function query() {
      return db.from('messages').select(FIELDS).eq('client_id', clientId).order('id', { ascending: false }).limit(PAGE);
    }

    // Opens one chat. Returns false if it could not be loaded.
    async function open(id, empty) {
      clientId = id;
      emptyText = empty;
      messages = new Map();
      older.hidden = true;
      say(notice, '');
      box.replaceChildren(make('p', 'empty', 'Loading messages'));
      const { data, error } = await query();
      if (id !== clientId) return true;  // another chat was opened meanwhile
      if (error) {
        box.replaceChildren(make('p', 'empty', 'Messages could not be loaded.'));
        return false;
      }
      data.forEach(function (m) { messages.set(m.id, m); });
      older.hidden = data.length < PAGE;
      draw();
      toBottom();
      markRead();
      return true;
    }

    // Fetches anything missed, for example after the phone was asleep.
    async function catchUp() {
      if (!clientId) return;
      const id = clientId;
      const { data, error } = await query();
      if (!error && id === clientId) add(data);
    }

    older.addEventListener('click', async function () {
      const first = sorted()[0];
      if (!first) return;
      busy(older, true, 'Loading');
      const { data, error } = await query().lt('id', first.id);
      busy(older, false);
      if (error) { say(notice, 'Earlier messages could not be loaded. Try again.', 'error'); return; }
      older.hidden = data.length < PAGE;
      add(data, true);
    });

    let sending = false;
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      const body = input.value.trim();
      if (!body || sending || !clientId) return;
      const id = clientId;
      sending = true;
      busy(send, true, 'Sending');
      say(notice, '');
      const { data, error } = await db.from('messages')
        .insert({ client_id: id, sender: me, body: body }).select(FIELDS).single();
      sending = false;
      busy(send, false);
      if (error) {
        // The text stays in the box so nothing is lost.
        if (error.code === '42501') {
          say(notice, me === 'client' ? 'Your message was not sent because the chat is closed now.'
            : 'Your message was not sent. This account may have been deleted.', 'error');
          if (closedHandler) closedHandler();
        } else {
          say(notice, 'Your message was not sent. Check your internet and press Send again.', 'error');
        }
        return;
      }
      if (id === clientId) { input.value = ''; fit(); add([data]); input.focus(); }
    });

    function fit() {
      input.style.height = '';
      if (input.value) input.style.height = Math.min(input.scrollHeight + 2, 176) + 'px';
    }
    input.addEventListener('input', fit);
    // On a computer, Enter sends and Shift+Enter starts a new line.
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) {
        e.preventDefault();
        form.requestSubmit();
      }
    });

    function allowWriting(yes, hint) {
      input.disabled = !yes;
      if (!sending) send.disabled = !yes;
      input.placeholder = hint || '';
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      document.title = site.name;
      catchUp();
      markRead();
    });
    // Safety net in case the live connection drops.
    setInterval(function () { if (!document.hidden) catchUp(); }, 20000);

    // Live messages. The database only sends what this login may read.
    function listen(filter, onMessage) {
      const rule = { event: 'INSERT', schema: 'public', table: 'messages' };
      if (filter) rule.filter = filter;
      db.channel('chat-' + me).on('postgres_changes', rule, function (p) {
        add([p.new]);
        if (onMessage) onMessage(p.new);
      }).subscribe(function (state) { if (state === 'SUBSCRIBED') catchUp(); });
    }

    return {
      open: open, listen: listen, allowWriting: allowWriting,
      clear: function () { clientId = null; },
      clearDraft: function () { input.value = ''; fit(); },
      onClosed: function (fn) { closedHandler = fn; }
    };
  };
})();
