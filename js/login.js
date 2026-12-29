(function () {
  'use strict';
  const { db, pageUrl, say, busy, explain } = window.App;
  const loginForm = document.getElementById('login-form');
  const forgotForm = document.getElementById('forgot-form');
  const notice = document.getElementById('notice');
  // Only our own chat page is allowed here, never an address from a link.
  const next = new URLSearchParams(location.search).get('next') === 'chat' ? 'chat.html' : 'account.html';
  db.auth.getSession().then(function (r) { if (r.data.session) window.location.replace(next); });

  if (new URLSearchParams(location.search).has('deleted')) {
    say(notice, 'Your account is deleted. Your chats will be removed in 7 days.', 'good');
  }

  loginForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    say(notice, '');
    const button = loginForm.querySelector('button[type=submit]');
    busy(button, true, 'Logging in');
    const { error } = await db.auth.signInWithPassword({
      email: loginForm.email.value.trim(),
      password: loginForm.password.value
    });
    if (error) { busy(button, false); say(notice, explain(error), 'error'); return; }
    window.location.replace(next);
  });

  function swap(toForgot) {
    loginForm.hidden = toForgot;
    forgotForm.hidden = !toForgot;
    document.getElementById('title').textContent = toForgot ? 'Reset your password' : 'Log in';
    say(notice, '');
    (toForgot ? forgotForm.email : loginForm.email).focus();
  }
  document.getElementById('show-forgot').addEventListener('click', function () { swap(true); });
  document.getElementById('show-login').addEventListener('click', function () { swap(false); });

  forgotForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const button = forgotForm.querySelector('button[type=submit]');
    busy(button, true, 'Sending');
    const { error } = await db.auth.resetPasswordForEmail(forgotForm.email.value.trim(), {
      redirectTo: pageUrl('reset.html')
    });
    busy(button, false);
    if (error) { say(notice, explain(error), 'error'); return; }
    say(notice, 'If this email has an account, a reset link is on its way.', 'good');
  });
})();
