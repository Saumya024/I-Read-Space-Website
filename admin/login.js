const $ = (s) => document.querySelector(s);
const apiUrl = (route) => '/api/admin?route=' + encodeURIComponent(route);

async function post(route, body) {
  const res = await fetch(apiUrl(route), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error || res.statusText);
  return data;
}

(async () => {
  const state = await (await fetch(apiUrl('auth'))).json().catch(() => ({}));
  if (state.user) return location.replace('./');
  if (state.setUp === false) {
    $('#error').textContent = state.mode === 'live'
      ? 'The admin login is not set up on Vercel yet (ADMIN_USER, ADMIN_PASS_HASH, SESSION_SECRET).'
      : 'No admin login is set. Run: node seo-admin/set-login.mjs admin <password>';
    $('#error').hidden = false;
  }
  $('#username').focus();
})();

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#error');
  err.hidden = true;
  try {
    await post('login', { username: $('#username').value.trim(), password: $('#password').value });
    location.replace('./');
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    $('#password').select();
  }
});
