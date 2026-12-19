/* Account-paneel: laat zien waar je gegevens staan en regelt het inloggen voor online opslag. */

(function () {
  const toggle = document.getElementById('accountToggle');
  const panel = document.getElementById('panel-account');
  const statusEl = document.getElementById('accStatus');
  const form = document.getElementById('accEmailForm');
  const emailEl = document.getElementById('accEmail');
  const googleBtn = document.getElementById('accGoogle');
  const logoutBtn = document.getElementById('accLogout');
  const messageEl = document.getElementById('accMessage');

  const store = window.OmniStore;

  function openPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }

  toggle.addEventListener('click', () => openPanel(panel.hidden));

  function render() {
    const user = store.user();
    const configured = store.cloudConfigured();
    const methods = store.loginMethods;

    if (user) {
      statusEl.textContent = `Ingelogd als ${user.email}. Je fragmenten, categorieën en startpunten worden online bewaard en zijn op elke computer beschikbaar.`;
      toggle.textContent = 'Account ✓';
    } else if (configured) {
      statusEl.textContent = 'Niet ingelogd. Alles wordt nu alleen in deze browser bewaard. Log in om je gegevens online te bewaren.';
      toggle.textContent = 'Account';
    } else {
      statusEl.textContent = 'Alles wordt bewaard in deze browser, ook na herladen. Online opslag (voor andere computers) is nog niet ingesteld.';
      toggle.textContent = 'Account';
    }

    form.hidden = !configured || !!user || !methods.includes('email');
    googleBtn.hidden = !configured || !!user || !methods.includes('google');
    logoutBtn.hidden = !user;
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

  logoutBtn.addEventListener('click', () => {
    messageEl.textContent = 'Uitloggen...';
    store.signOut();
  });

  store.ready.finally(() => {
    render();
    const msg = store.loginMessage();
    if (msg) {
      messageEl.textContent = msg;
      openPanel(true);
    }
  });
})();
