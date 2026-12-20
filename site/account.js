/* Inlogpagina en account-paneel. Zolang je niet bent ingelogd, staat de inlogpagina ervoor
   en is de app verborgen. Inloggen gaat met e-mail en wachtwoord. */

(function () {
  const body = document.body;
  const toggle = document.getElementById('accountToggle');
  const panel = document.getElementById('panel-account');
  const statusEl = document.getElementById('accStatus');
  const retryBtn = document.getElementById('accRetry');
  const logoutBtn = document.getElementById('accLogout');
  const wipeBtn = document.getElementById('accWipe');
  const messageEl = document.getElementById('accMessage');
  const migrateBox = document.getElementById('accMigrate');
  const migrateText = document.getElementById('accMigrateText');
  const migrateBtn = document.getElementById('accMigrateBtn');
  const migrateSkip = document.getElementById('accMigrateSkip');

  const landing = document.getElementById('landing');
  const landingText = document.getElementById('landingText');
  const loginForm = document.getElementById('loginForm');
  const loginEmail = document.getElementById('loginEmail');
  const loginPassword = document.getElementById('loginPassword');
  const forgotBtn = document.getElementById('forgotBtn');
  const newPassForm = document.getElementById('newPassForm');
  const newPassword = document.getElementById('newPassword');
  const landingMessage = document.getElementById('landingMessage');

  const store = window.OmniStore;

  function openPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }

  toggle.addEventListener('click', () => openPanel(panel.hidden));

  const plural = (n, one, more) => `${n} ${n === 1 ? one : more}`;

  // Toont de inlogpagina zolang je niet bent ingelogd (of een nieuw wachtwoord moet kiezen)
  function gate(st) {
    const locked = store.cloudConfigured() && (st.recovery || st.mode === 'local' || st.mode === 'expired');
    body.classList.toggle('gated', locked);
    landing.hidden = !locked;
    loginForm.hidden = !!st.recovery;
    newPassForm.hidden = !st.recovery;
    if (st.recovery) landingText.textContent = 'Kies een nieuw wachtwoord voor je account.';
    else if (st.mode === 'expired') landingText.textContent = 'Je sessie is verlopen. Log opnieuw in.';
    else landingText.textContent = 'Log in om Omniplayer te gebruiken.';
  }

  function render() {
    const st = store.status();
    const configured = store.cloudConfigured();
    const waiting = st.pending ? ` ${plural(st.pending, 'wijziging wacht', 'wijzigingen wachten')} om online te worden gezet.` : '';

    if (st.mode === 'online') {
      statusEl.textContent = `Ingelogd als ${st.user.email}. Je fragmenten, categorieën en startpunten worden online bewaard en zijn op elke computer beschikbaar.`;
      toggle.textContent = 'Account ✓';
    } else if (st.mode === 'offline') {
      statusEl.textContent = `Ingelogd als ${st.user.email}, maar de online opslag is nu niet bereikbaar. Je werkt met de kopie op deze computer.${waiting} Dat gebeurt vanzelf zodra de verbinding terug is.`;
      toggle.textContent = 'Account (offline)';
    } else if (st.mode === 'expired') {
      statusEl.textContent = `Je sessie als ${st.user.email} is verlopen. Log opnieuw in.${waiting}`;
      toggle.textContent = 'Account (log in)';
    } else if (configured) {
      statusEl.textContent = 'Niet ingelogd. Log in om Omniplayer te gebruiken.';
      toggle.textContent = 'Account';
    } else {
      statusEl.textContent = 'Alles wordt bewaard in deze browser, ook na herladen. Online opslag (voor andere computers) is nog niet ingesteld.';
      toggle.textContent = 'Account';
    }

    retryBtn.hidden = st.mode !== 'offline';
    logoutBtn.hidden = st.mode === 'local';
    gate(st);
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

  /* ---------- Inlogpagina ---------- */

  // Oogje naast het wachtwoord: laat het wachtwoord zien of verbergen
  document.querySelectorAll('.pw-toggle').forEach((btn) => {
    btn.dataset.on = btn.innerHTML;
    // Doorgestreept oog: het wachtwoord staat nu zichtbaar, klik om te verbergen
    btn.dataset.off = btn.innerHTML.replace('</svg>', '<line x1="3" y1="3" x2="21" y2="21" stroke="currentColor" stroke-width="2"/></svg>');
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.for);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-pressed', String(show));
      btn.setAttribute('aria-label', show ? 'Verberg wachtwoord' : 'Toon wachtwoord');
      btn.innerHTML = show ? btn.dataset.off : btn.dataset.on;
    });
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    landingMessage.textContent = 'Inloggen...';
    try {
      await store.signInWithPassword(loginEmail.value.trim(), loginPassword.value);
    } catch (err) {
      landingMessage.textContent = err.message;
      loginPassword.value = '';
    }
  });

  forgotBtn.addEventListener('click', async () => {
    const email = loginEmail.value.trim();
    if (!email) {
      landingMessage.textContent = 'Vul eerst je e-mailadres in.';
      return;
    }
    try {
      await store.resetPassword(email);
      landingMessage.textContent = `Als dit adres bij een account hoort, is er een mail gestuurd naar ${email}.`;
    } catch (err) {
      landingMessage.textContent = err.message;
    }
  });

  newPassForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    landingMessage.textContent = 'Opslaan...';
    try {
      await store.setNewPassword(newPassword.value);
    } catch (err) {
      landingMessage.textContent = err.message;
    }
  });

  /* ---------- Account-paneel ---------- */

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

  wipeBtn.addEventListener('click', async () => {
    const ok = window.confirm(
      'WEET JE HET ZEKER?\n\n' +
      'Alle categorieën, fragmenten en Spotify-knoppen worden verwijderd, ook de online kopie. ' +
      'Startpunten verdwijnen ook. Dit kan niet ongedaan worden gemaakt.'
    );
    if (!ok) return;
    messageEl.textContent = 'Alles wissen...';
    try {
      await store.wipeAll();
      window.location.reload();
    } catch (err) {
      messageEl.textContent = `Wissen mislukt: ${err.message}. Probeer het opnieuw.`;
    }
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
    if (msg) {
      messageEl.textContent = msg;
      landingMessage.textContent = msg;
    }
    const summary = await renderMigration();
    const mode = store.status().mode;
    if (msg || summary || mode === 'offline') openPanel(true);
  });
})();
