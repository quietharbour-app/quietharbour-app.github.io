(function () {
  'use strict';
  const { db, site, pageUrl, say, busy, explain } = window.App;
  const form = document.getElementById('signup-form');
  const notice = document.getElementById('notice');
  const button = form.querySelector('button[type=submit]');

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    say(notice, '');
    const nickname = form.nickname.value.trim();
    if (nickname.length < 2) {
      say(notice, 'Choose a nickname with at least 2 characters.', 'error');
      form.nickname.focus();
      return;
    }
    busy(button, true, 'Creating account');
    const { data, error } = await db.auth.signUp({
      email: form.email.value.trim(),
      password: form.password.value,
      options: {
        emailRedirectTo: pageUrl('account.html'),
        data: {
          nickname: nickname,
          confirmed_18: form.age.checked,
          agreed_terms: form.terms.checked,
          agreed_advisor_access: form.access.checked,
          improvement_consent: form.improve.checked,
          terms_version: site.termsVersion
        }
      }
    });
    busy(button, false);
    if (error) { say(notice, explain(error), 'error'); return; }
    if (data.session) { window.location.replace('account.html'); return; }
    form.hidden = true;
    say(notice, 'Check your email. Open the link we sent you to finish creating your account.', 'good');
    notice.focus();
  });
})();
