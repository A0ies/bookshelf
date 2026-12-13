// Setup screen in the reader's web portal (Settings page).
// Saves the GitHub token on the SD card in this plugin's config.json.
CrossPoint.registerPlugin((container, api) => {
  const h = document.createElement('h2');
  h.textContent = 'Notion reading sync';
  const p = document.createElement('p');
  p.textContent = 'Paste the GitHub token that may only start the bookshelf workflow. ' +
    'Reading sessions are sent when you leave a book or the reader goes to sleep.';
  const repo = document.createElement('input');
  repo.value = 'A0ies/bookshelf';
  repo.style.width = '100%';
  const token = document.createElement('input');
  token.type = 'password';
  token.placeholder = 'github_pat_…';
  token.style.width = '100%';
  const save = document.createElement('button');
  save.textContent = 'Save';
  const test = document.createElement('button');
  test.textContent = 'Test connection';
  const out = document.createElement('p');

  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  save.onclick = async () => {
    if (!token.value.trim()) { out.textContent = 'Paste a token first.'; return; }
    const cfg = JSON.stringify({ repo: repo.value.trim(), github_token: token.value.trim() });
    try {
      await api.writeFile(api.dir + '/config.json', b64(cfg));
      token.value = '';
      out.textContent = 'Saved. Reading sessions will now go to Notion.';
    } catch (e) { out.textContent = 'Could not save: ' + e.message; }
  };
  test.onclick = async () => {
    if (!token.value.trim()) { out.textContent = 'Paste the token to test it (it is not saved by testing).'; return; }
    try {
      const r = await api.relay('POST', 'https://api.github.com/repos/' + repo.value.trim() + '/dispatches', {
        Authorization: 'Bearer ' + token.value.trim(),
        Accept: 'application/vnd.github+json',
        'User-Agent': 'crossink-notion-reading',
        'Content-Type': 'application/json'
      }, JSON.stringify({ event_type: 'crossink-ping' }));
      out.textContent = r.status === 204 ? 'Works: GitHub accepted the token.' : 'GitHub answered ' + r.status + '.';
    } catch (e) { out.textContent = 'No connection: ' + e.message; }
  };
  const label = (t, el) => { const l = document.createElement('label'); l.textContent = t; l.style.display = 'block'; l.style.marginTop = '8px'; l.append(el); return l; };
  container.replaceChildren(h, p, label('Repository', repo), label('GitHub token', token), save, document.createTextNode(' '), test, out);
});
