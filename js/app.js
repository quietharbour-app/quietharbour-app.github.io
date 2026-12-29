// Shared by every page: site name, quick exit, login state, small helpers.
(function () {
  'use strict';
  const site = window.SITE;

  // ---------- Quick exit ----------
  // Hides the page, logs out in this tab, then replaces this page so the
  // Back button does not return to it.
  function quickExit(event) {
    if (event) event.preventDefault();
    document.documentElement.style.display = 'none';
    try { sessionStorage.clear(); } catch (e) { /* storage blocked */ }
    window.location.replace(site.exitUrl);
  }
  document.querySelectorAll('[data-exit]').forEach(function (el) {
    el.href = site.exitUrl;
    el.addEventListener('click', quickExit);
  });
  let lastEscape = 0;
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (Date.now() - lastEscape < 800) quickExit();
    lastEscape = Date.now();
  });

  // ---------- Site name, contact, helplines ----------
  document.title = site.name;  // the browser tab never says what the site is about
  document.querySelectorAll('[data-site-name]').forEach(function (el) {
    el.textContent = site.name;
  });
  document.querySelectorAll('[data-contact]').forEach(function (el) {
    el.textContent = site.contactEmail || 'the contact address that will be added before launch';
  });
  document.querySelectorAll('[data-helplines]').forEach(function (el) {
    if (!site.helplines.length) return;
    const list = document.createElement('ul');
    site.helplines.forEach(function (h) {
      const item = document.createElement('li');
      item.textContent = h.name + ': ' + h.number + (h.note ? ' (' + h.note + ')' : '');
      list.appendChild(item);
    });
    el.appendChild(list);
    el.hidden = false;
  });

  // ---------- Supabase ----------
  // The login is kept only in this tab. Closing the tab logs the person out,
  // which is safer on a shared phone or computer.
  let tabStorage;
  try { sessionStorage.setItem('t', '1'); sessionStorage.removeItem('t'); tabStorage = sessionStorage; }
  catch (e) { tabStorage = undefined; }
  const db = window.supabase.createClient(site.supabaseUrl, site.supabaseKey, {
    auth: { storage: tabStorage, persistSession: !!tabStorage }
  });

  // ---------- Helpers ----------
  function pageUrl(file) { return new URL(file, window.location.href).href; }

  function say(el, text, kind) {
    el.textContent = text || '';
    el.className = 'notice' + (kind ? ' ' + kind : '');
    el.hidden = !text;
  }

  function busy(button, on, label) {
    if (on) { button.dataset.label = button.textContent; button.textContent = label; }
    else if (button.dataset.label) { button.textContent = button.dataset.label; }
    button.disabled = on;
  }

  function explain(error) {
    const code = (error && error.code) || '';
    const text = (error && error.message) || '';
    if (code === 'P0001') return text;  // messages written in our own database
    if (code === 'invalid_credentials') return 'The email or password is not right. Check both and try again.';
    if (code === 'email_not_confirmed') return 'Confirm your email first. Open the link we sent you, then log in.';
    if (code === 'user_already_exists') return 'This email already has an account. Log in instead.';
    if (code === 'weak_password') return 'Choose a stronger password with at least 8 characters.';
    if (code === 'same_password') return 'Choose a password that is different from the old one.';
    if (code === 'email_address_invalid') return 'Check the email address. It does not look complete.';
    if (code === 'email_address_not_authorized') return 'The site cannot send email to this address yet.';
    if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
      return 'Too many tries in a short time. Wait a few minutes, then try again.';
    }
    if (/database error/i.test(text)) return 'An account could not be created with these details.';
    if (/fetch|network/i.test(text)) return 'No connection to the site. Check your internet and try again.';
    return 'That did not work. Try again in a moment.';
  }

  // ---------- Dates, always in the time zone of this device ----------
  const lang = 'en-IN';
  const when = {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    key: function (d) {  // 2026-12-31, for grouping by day
      d = new Date(d);
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    },
    day: function (d) { return new Date(d).toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' }); },
    shortDay: function (d) { return new Date(d).toLocaleDateString(lang, { weekday: 'short', day: 'numeric', month: 'short' }); },
    time: function (d) { return new Date(d).toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit', hour12: true }); },
    range: function (a, b) { return when.time(a) + ' to ' + when.time(b); },
    zoneName: function () {
      const part = new Intl.DateTimeFormat(lang, { timeZoneName: 'long' }).formatToParts(new Date())
        .find(function (p) { return p.type === 'timeZoneName'; });
      return part ? part.value : when.zone;
    }
  };

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // "Show password" buttons
  document.querySelectorAll('[data-show-password]').forEach(function (button) {
    const input = document.getElementById(button.dataset.showPassword);
    button.addEventListener('click', function () {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.textContent = show ? 'Hide' : 'Show';
      button.setAttribute('aria-pressed', String(show));
    });
  });

  // Header link: "Log in" or "My account"
  db.auth.getSession().then(function (r) {
    if (!r.data.session) return;
    document.querySelectorAll('[data-login-link]').forEach(function (el) {
      el.textContent = 'My account';
      el.href = 'account.html';
    });
  });

  window.App = { db: db, site: site, pageUrl: pageUrl, say: say, busy: busy, explain: explain, when: when, make: make };
})();
