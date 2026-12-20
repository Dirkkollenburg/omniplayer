/* Account-paneel: laat zien waar je gegevens staan, regelt het inloggen voor online opslag
   en biedt aan om gegevens uit deze browser online te zetten. */

(function () {
  const toggle = document.getElementById('accountToggle');
  const panel = document.getElementById('panel-account');
  const statusEl = document.getElementById('accStatus');
  const form = document.getElementById('accEmailForm');
  const emailEl = document.getElementById('accEmail');
  const googleBtn = document.getElementById('accGoogle');
  const retryBtn = document.getElementById('accRetry');
  const logoutBtn = document.getElementById('accLogout');
  const messageEl = document.getElementById('accMessage');
  const migrateBox = document.getElementById('accMigrate');
  const migrateText = document.getElementById('accMigrateText');
  const migrateBtn = document.getElementById('accMigrateBtn');
  const migrateSkip = document.getElementById('accMigrateSkip');

  const store = window.OmniStore;

  function openPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }

  toggle.addEventListener('click', () => openPanel(panel.hidden));

  const plural = (n, one, more) => `${n} ${n === 1 ? one : more}`;

  function render() {
    const st = store.status();
    const configured = store.cloudConfigured();
    const methods = store.loginMethods;
    const waiting = st.pending ? ` ${plural(st.pending, 'wijziging wacht', 'wijzigingen wachten')} om online te worden gezet.` : '';

    if (st.mode === 'online') {
      statusEl.textContent = `Ingelogd als ${st.user.email}. Je fragmenten, categorieën en startpunten worden online bewaard en zijn op elke computer beschikbaar.`;
      toggle.textContent = 'Account ✓';
    } else if (st.mode === 'offline') {
      statusEl.textContent = `Ingelogd als ${st.user.email}, maar de online opslag is nu niet bereikbaar. Je werkt met de kopie op deze computer.${waiting} Dat gebeurt vanzelf zodra de verbinding terug is.`;
      toggle.textContent = 'Account (offline)';
    } else if (st.mode === 'expired') {
      statusEl.textContent = `Je sessie als ${st.user.email} is verlopen. Log opnieuw in.${waiting} Je werkt zolang met de kopie op deze computer.`;
      toggle.textContent = 'Account (log in)';
    } else if (configured) {
      statusEl.textContent = 'Niet ingelogd. Alles wordt nu alleen in deze browser bewaard. Log in om je gegevens online te bewaren.';
      toggle.textContent = 'Account';
    } else {
      statusEl.textContent = 'Alles wordt bewaard in deze browser, ook na herladen. Online opslag (voor andere computers) is nog niet ingesteld.';
      toggle.textContent = 'Account';
    }

    const canLogin = configured && (st.mode === 'local' || st.mode === 'expired');
    form.hidden = !canLogin || !methods.includes('email');
    googleBtn.hidden = !canLogin || !methods.includes('google');
    retryBtn.hidden = st.mode !== 'offline';
    logoutBtn.hidden = st.mode === 'local';
    if (st.mode === 'expired' && st.user && !emailEl.value) emailEl.value = st.user.email;
  }

  async function renderMigration() {
    let summary = null;
    try {
      summary = await store.localSummary();
    } catch (err) {
      console.error('[Omniplayer] lokale gegevens tellen mislukt:', err);
    }
    migrateBox.hidden = !summary;
    if (summary) {
      migrateText.textContent =
        `In deze browser staan nog ${plural(summary.clips, 'fragment', 'fragmenten')} ` +
        `(in ${plural(summary.categories, 'categorie', 'categorieën')}) die niet online staan. ` +
        'Wil je ze overzetten naar je account? Categorieën met dezelfde naam worden samengevoegd. ' +
        'De kopie in deze browser blijft bewaard.';
    }
    return summary;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = emailEl.value.trim();
    if (!email) return;
    messageEl.textContent = 'Inloglink versturen...';
    try {
      await store.signInWithEmail(email);
      messageEl.textContent = `Er is een inloglink gestuurd naar ${email}. Open de link op deze computer.`;
    } catch (err) {
      messageEl.textContent = `Versturen mislukt: ${err.message}`;
    }
  });

  googleBtn.addEventListener('click', () => store.signInWithGoogle());

  retryBtn.addEventListener('click', async () => {
    messageEl.textContent = 'Opnieuw verbinden...';
    await store.retryNow();
    const st = store.status();
    messageEl.textContent = st.mode === 'online'
      ? 'Verbonden. Alles staat weer online.'
      : `Nog steeds niet bereikbaar${st.error ? `: ${st.error}` : '.'}`;
  });

  logoutBtn.addEventListener('click', () => {
    const st = store.status();
    if (st.pending) {
      const ok = window.confirm(
        `Er ${st.pending === 1 ? 'wacht nog 1 wijziging' : `wachten nog ${st.pending} wijzigingen`} om online te worden gezet. ` +
        'Als je nu uitlogt, gaan die verloren. Toch uitloggen?'
      );
      if (!ok) return;
    }
    messageEl.textContent = 'Uitloggen...';
    store.signOut();
  });

  migrateBtn.addEventListener('click', async () => {
    migrateBtn.disabled = true;
    migrateSkip.disabled = true;
    messageEl.textContent = 'Overzetten...';
    try {
      const result = await store.migrateLocal((done, total) => {
        messageEl.textContent = `Overzetten... ${done} van ${total}`;
      });
      if (result.failed.length) {
        messageEl.textContent =
          `${plural(result.failed.length, 'onderdeel is', 'onderdelen zijn')} niet overgezet (${result.failed.slice(0, 3).join('; ')}). ` +
          'Probeer het later opnieuw; wat al online staat, wordt overgeslagen.';
        migrateBtn.disabled = false;
        migrateSkip.disabled = false;
      } else {
        messageEl.textContent = 'Klaar. De pagina wordt opnieuw geladen.';
        setTimeout(() => window.location.reload(), 800);
      }
    } catch (err) {
      messageEl.textContent = `Overzetten mislukt: ${err.message}`;
      migrateBtn.disabled = false;
      migrateSkip.disabled = false;
    }
  });

  migrateSkip.addEventListener('click', () => {
    store.skipMigration();
    migrateBox.hidden = true;
    messageEl.textContent = 'De gegevens in deze browser blijven alleen hier staan.';
  });

  window.addEventListener('omnistore-status', render);

  store.ready.finally(async () => {
    render();
    const msg = store.loginMessage();
    if (msg) messageEl.textContent = msg;
    const summary = await renderMigration();
    const mode = store.status().mode;
    if (msg || summary || mode === 'offline' || mode === 'expired') openPanel(true);
  });
})();
