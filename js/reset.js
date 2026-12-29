(function () {
  'use strict';
  const { db, say, busy, explain } = window.App;
  const form = document.getElementById('reset-form');
  const notice = document.getElementById('notice');

  db.auth.getSession().then(function (r) {
    if (r.data.session) { form.hidden = false; return; }
    say(notice, 'This link has expired or was already used. Ask for a new one on the log in page.', 'error');
  });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    const button = form.querySelector('button[type=submit]');
    busy(button, true, 'Saving');
    const { error } = await db.auth.updateUser({ password: form.password.value });
    busy(button, false);
    if (error) { say(notice, explain(error), 'error'); return; }
    window.location.replace('account.html');
  });
})();
