/* Spotify-fragmenten: zoeken, inloggen en een fragment afspelen met de Spotify Web Playback SDK.
   Vereist Spotify Premium. Het Client ID mag in de frontend staan; geheimen horen hier niet. */

// Vul hier het Client ID van je Spotify developer app in.
const SPOTIFY_CLIENT_ID = '5e32b018d37d4a038e3db48067014ec9';

const REDIRECT_URI = window.location.origin + window.location.pathname;
const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-modify-playback-state',
  'user-read-playback-state',
].join(' ');
const fadeMs = () => (autoFade ? 400 : 0); // fade in en uit; autoFade is de schakelaar in app.js
const BASE_VOLUME = 0.8;
const lengthSelect = () => Number(document.getElementById('spLength').value) || 30;
const remainingListeners = [];
let clipTimer = null;      // interval dat de resterende tijd bijwerkt
let clipEndAt = 0;         // klokmoment (ms) waarop het fragment eindigt
let clipTrackId = null;
let clipSeq = 0;           // telt op bij elke start of stop; een oudere actie herkent zo dat hij verlopen is
let startingSeq = 0;       // het fragment dat nu aan het starten is (0 = geen)
let onClipEnd = null;      // aangeroepen als het lopende fragment is uitgespeeld, niet bij zelf stoppen
let fadeSeq = 0;           // idem voor fades: een nieuwe fade breekt de vorige af
let volumeNow = BASE_VOLUME;
const TOKEN_KEY = 'omniplayer-spotify-token';
const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';

const spToggle = document.getElementById('spotifyToggle');
const spPanel = document.getElementById('panel-spotify');
const spLogin = document.getElementById('spLogin');
const spStatus = document.getElementById('spStatus');
const spSearch = document.getElementById('spSearch');
const spResults = document.getElementById('spResults');
const spSelected = document.getElementById('spSelected');
const spCover = document.getElementById('spCover');
const spTitle = document.getElementById('spTitle');
const spArtists = document.getElementById('spArtists');
const spStart = document.getElementById('spStart');
const spStartLabel = document.getElementById('spStartLabel');
const spPlay = document.getElementById('spPlay');
const spStop = document.getElementById('spStop');
const spAddPad = document.getElementById('spAddPad');

let player = null;
let deviceId = null;
let connecting = null;     // loopt er al een verbindingspoging, dan wacht iedereen op dezelfde
let onReady = null;        // aangeroepen zodra de speler (weer) verbonden is
let sdkReady = false;
let selected = null;
let stopTimer = null;
let searchTimer = null;
// Startpunten per liedje (in seconden). Worden geladen en bewaard via OmniStore (storage.js).
let startPoints = {};
let playingId = null; // id van het liedje dat nu speelt
const playingListeners = [];

function setPlaying(id) {
  playingId = id;
  playingListeners.forEach((fn) => fn(id));
}
OmniStore.ready.then((data) => { startPoints = data.startPoints || {}; }).catch(() => {});

/* ---------- Hulpfuncties ---------- */

function setStatus(text) {
  spStatus.textContent = text;
}

function isConfigured() {
  return SPOTIFY_CLIENT_ID && !SPOTIFY_CLIENT_ID.startsWith('PLAATS');
}

function fmt(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function isLoggedIn() {
  return !!localStorage.getItem(TOKEN_KEY);
}

function updateLoginUI() {
  spLogin.hidden = isLoggedIn();
  if (!isConfigured()) {
    setStatus('Vul eerst je Client ID in in spotify.js.');
  } else if (!isLoggedIn()) {
    setStatus('Log in met je Spotify Premium-account om te beginnen.');
  } else if (!deviceId) {
    setStatus('Verbinden met Spotify...');
  }
}

/* ---------- Inloggen (PKCE, zonder geheim) ---------- */

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function sha256(text) {
  const data = new TextEncoder().encode(text);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

async function login() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(64)));
  sessionStorage.setItem('omniplayer-pkce', verifier);
  const challenge = base64url(await sha256(verifier));
  const params = new URLSearchParams({
    client_id: SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  window.location.href = `${AUTH_URL}?${params}`;
}

function saveToken(data, fallbackRefresh) {
  localStorage.setItem(
    TOKEN_KEY,
    JSON.stringify({
      accessToken: data.access_token,
      refreshToken: data.refresh_token || fallbackRefresh,
      expiresAt: Date.now() + data.expires_in * 1000 - 60000,
    })
  );
}

async function exchangeCode(code) {
  const verifier = sessionStorage.getItem('omniplayer-pkce');
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error(`Inloggen mislukt (${res.status})`);
  saveToken(await res.json(), null);
  sessionStorage.removeItem('omniplayer-pkce');
}

function readSavedToken() {
  try { return JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null'); } catch (e) { return null; }
}

// Vernieuwen gebeurt één keer tegelijk, ook over tabbladen heen (Web Locks).
// Spotify geeft bij vernieuwen een nieuw refresh-token; twee tegelijk kan je uitloggen.
let refreshing = null;

async function getToken() {
  const saved = readSavedToken();
  if (!saved) throw new Error('Log eerst in bij Spotify.');
  if (Date.now() < saved.expiresAt) return saved.accessToken;
  if (!refreshing) {
    refreshing = (navigator.locks ? navigator.locks.request('omniplayer-spotify-vernieuwen', refreshToken) : refreshToken())
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function refreshToken() {
  // Opnieuw lezen binnen het slot: misschien heeft een ander tabblad het net vernieuwd
  const saved = readSavedToken();
  if (!saved) throw new Error('Log eerst in bij Spotify.');
  if (Date.now() < saved.expiresAt) return saved.accessToken;

  let res;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: SPOTIFY_CLIENT_ID,
        grant_type: 'refresh_token',
        refresh_token: saved.refreshToken,
      }),
    });
  } catch (err) {
    // Geen verbinding: ingelogd blijven, later opnieuw proberen
    throw new Error('Spotify is niet bereikbaar. Controleer je internetverbinding.');
  }
  if (!res.ok) {
    if (res.status >= 500 || res.status === 429) throw new Error('Spotify is even niet bereikbaar. Probeer het zo opnieuw.');
    const now = readSavedToken();
    if (now && now.refreshToken !== saved.refreshToken) return now.accessToken; // ander tabblad was eerder
    localStorage.removeItem(TOKEN_KEY);
    updateLoginUI();
    throw new Error('Je Spotify-sessie is verlopen. Log opnieuw in.');
  }
  const data = await res.json();
  saveToken(data, saved.refreshToken);
  return data.access_token;
}

async function spotifyApi(path, options = {}) {
  const token = await getToken();
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) {
    const err = new Error(`Spotify-fout (${res.status})`);
    err.status = res.status;
    throw err;
  }
  // Bij pauzeren en afspelen komt soms geen JSON terug (of niets). Dat is geen fout: lees eerst de tekst.
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    return null;
  }
}

/* ---------- Spotify-speler in de browser ---------- */

function ensurePlayer() {
  if (!sdkReady || player || !isLoggedIn() || !isConfigured()) return;

  player = new Spotify.Player({
    name: 'Omniplayer',
    getOAuthToken: (cb) => {
      getToken().then(cb).catch(() => cb(''));
    },
    volume: BASE_VOLUME,
  });

  player.addListener('ready', ({ device_id }) => {
    deviceId = device_id;
    if (onReady) onReady();
    setStatus('Verbonden. Zoek een liedje om te beginnen.');
  });
  player.addListener('not_ready', ({ device_id }) => {
    if (device_id !== deviceId) return; // late melding over een eerdere verbinding
    deviceId = null;
    setStatus('Speler is offline. Probeer het opnieuw.');
  });
  // Is het liedje eerder afgelopen dan de gekozen lengte? Dan het fragment inkorten.
  player.addListener('player_state_changed', (st) => {
    if (!st || st.paused || !playingId || st.track_window?.current_track?.id !== playingId) return;
    const leftMs = st.duration - st.position;
    if (leftMs > 0 && clipEndAt > Date.now() + leftMs) scheduleEnd(playingId, leftMs);
  });
  ['initialization_error', 'authentication_error', 'account_error', 'playback_error'].forEach(
    (event) => {
      player.addListener(event, ({ message }) => {
        console.error(`[Omniplayer] Spotify-speler ${event}:`, message);
        setStatus(`${message} (${event})`);
      });
    }
  );

  connectPlayer().catch((err) => console.error('[Omniplayer] Spotify-speler:', err.message));
}

// Verbindt de speler en wacht tot hij klaar is. Loopt er al een poging, dan geldt die.
function connectPlayer() {
  if (!connecting) {
    connecting = new Promise((resolve, reject) => {
      const fail = () => reject(new Error('Geen verbinding met Spotify. Probeer het opnieuw of herlaad de pagina.'));
      const timer = setTimeout(fail, 10000);
      onReady = () => { clearTimeout(timer); resolve(); };
      player.connect().then((ok) => { if (!ok) fail(); }, fail);
    }).finally(() => { onReady = null; connecting = null; });
  }
  return connecting;
}

// Spotify kan de speler vergeten als de pagina lang openstaat of de computer heeft geslapen. Het apparaat-id
// geeft dan een 404. Opnieuw verbinden levert een geldig id op.
function reconnectPlayer() {
  if (!connecting) {
    setStatus('Verbinding met Spotify herstellen...');
    deviceId = null;
    player.disconnect();
  }
  return connectPlayer();
}

window.onSpotifyWebPlaybackSDKReady = () => {
  sdkReady = true;
  ensurePlayer();
};

/* ---------- Zoeken ---------- */

function renderResults(tracks) {
  spResults.innerHTML = '';
  tracks.forEach((track) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'sp-result';

    const img = document.createElement('img');
    img.alt = '';
    img.src = track.album.images?.[2]?.url || track.album.images?.[0]?.url || '';

    const text = document.createElement('span');
    const title = document.createElement('span');
    title.className = 'r-title';
    title.textContent = track.name;
    const artist = document.createElement('span');
    artist.className = 'r-artist';
    artist.textContent = track.artists.map((a) => a.name).join(', ');
    text.append(title, artist);

    btn.append(img, text);
    btn.addEventListener('click', () => selectTrack(track));
    li.appendChild(btn);
    spResults.appendChild(li);
  });
  spResults.hidden = tracks.length === 0;
  spSearch.setAttribute('aria-expanded', String(tracks.length > 0));
}

spSearch.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = spSearch.value.trim();
  if (q.length < 2) {
    spResults.hidden = true;
    return;
  }
  searchTimer = setTimeout(async () => {
    try {
      const data = await spotifyApi(
        `/search?type=track&limit=8&q=${encodeURIComponent(q)}`
      );
      renderResults(data.tracks.items);
    } catch (err) {
      setStatus(err.message);
    }
  }, 300);
});

/* ---------- Liedje kiezen en startpunt ---------- */

function startFor(track, maxStart) {
  const saved = startPoints[track.id];
  if (saved != null) return Math.min(saved, maxStart);
  // Standaard: 30% van het liedje, meestal al voorbij de intro
  return Math.min(Math.round((track.duration_ms / 1000) * 0.3), maxStart);
}

function updateStartLabel() {
  const start = Number(spStart.value);
  spStartLabel.textContent = `Start op ${fmt(start)}, speelt tot ${fmt(start + lengthSelect())}. Het startpunt wordt onthouden.`;
}

function selectTrack(track) {
  selected = track;
  const maxStart = Math.max(0, Math.floor(track.duration_ms / 1000) - lengthSelect());

  spCover.src = track.album.images?.[1]?.url || track.album.images?.[0]?.url || '';
  spTitle.textContent = track.name;
  spArtists.textContent = track.artists.map((a) => a.name).join(', ');
  spStart.max = maxStart;
  spStart.value = startFor(track, maxStart);
  updateStartLabel();

  spSelected.hidden = false;
  spResults.hidden = true;
  spSearch.value = '';
}

spStart.addEventListener('input', updateStartLabel);
document.getElementById('spLength').addEventListener('change', () => {
  if (selected) selectTrack(selected);
});
spStart.addEventListener('change', () => {
  if (!selected) return;
  const trackId = selected.id;
  const sec = Number(spStart.value);
  startPoints[trackId] = sec;
  OmniStore.setStartPoint(trackId, sec).catch((err) => {
    console.error('[Omniplayer] startpunt niet opgeslagen:', err);
    setStatus(`Startpunt niet opgeslagen: ${err.message}`);
  });
});

/* ---------- Afspelen en stoppen ---------- */

function setVolumeNow(v) {
  fadeSeq++;
  volumeNow = v;
  if (player) player.setVolume(v).catch(() => {});
}

// Volume geleidelijk van het huidige niveau naar `to`, in stappen van 50 ms
function fadeTo(to, ms) {
  if (!player) return Promise.resolve();
  const seq = ++fadeSeq;
  const from = volumeNow;
  const steps = Math.max(1, Math.round(ms / 50));
  return new Promise((resolve) => {
    let i = 0;
    const tick = () => {
      if (seq !== fadeSeq) return resolve(); // afgebroken door een nieuwere fade
      i++;
      volumeNow = from + (to - from) * (i / steps);
      player.setVolume(volumeNow).catch(() => {});
      if (i >= steps) resolve();
      else setTimeout(tick, ms / steps);
    };
    tick();
  });
}

// Meldt elke kwartseconde hoeveel seconden het fragment nog duurt
function startCountdown(trackId, lengthMs) {
  clearInterval(clipTimer);
  clipTrackId = trackId;
  clipEndAt = Date.now() + lengthMs;
  const emit = () => {
    const left = Math.max(0, clipEndAt - Date.now()) / 1000;
    remainingListeners.forEach((fn) => fn(clipTrackId, left));
  };
  emit();
  clipTimer = setInterval(emit, 250);
}

function stopCountdown() {
  clearInterval(clipTimer);
  clipTimer = null;
  const id = clipTrackId;
  clipTrackId = null;
  if (id) remainingListeners.forEach((fn) => fn(id, null)); // null = geen aftelling meer
}

// Vlak voor het einde faden en daarna stoppen; de aftelling loopt gelijk mee
function scheduleEnd(trackId, lengthMs) {
  clearTimeout(stopTimer);
  stopTimer = setTimeout(finishClip, Math.max(0, lengthMs - fadeMs()));
  startCountdown(trackId, lengthMs);
}

// Het fragment is uitgespeeld (niet door de gebruiker gestopt): stoppen en dat daarna melden
async function finishClip() {
  const done = onClipEnd;
  await stopClip({ fade: true, finished: true });
  // Is er intussen gestopt of iets anders gestart, dan is onClipEnd gewist of vervangen
  if (!done || onClipEnd !== done) return;
  onClipEnd = null;
  done();
}

async function pausePlayer() {
  if (!deviceId) return;
  try {
    await spotifyApi(`/me/player/pause?device_id=${deviceId}`, { method: 'PUT' });
  } catch (err) {
    // Spotify kent de speler niet meer: dan rechtstreeks in de browser pauzeren
    if (err.status === 404) return player.pause().catch(() => {});
    setStatus(err.message);
  }
}

async function playClip(track, startMs, lengthSec = lengthSelect(), onEnd = null) {
  ensurePlayer();
  if (!player) throw new Error('Speler is nog niet geladen. Wacht even of herlaad de pagina.');
  // Alleen één geluid tegelijk: de losse fragmenten zakken eerst weg
  if (window.stopLocalClips) window.stopLocalClips();
  const seq = ++clipSeq;
  startingSeq = seq;
  onClipEnd = null;
  // Gestopt terwijl het starten nog liep: alsnog pauzeren, behalve als een nieuwer fragment het overneemt
  const cancelled = async () => {
    if (seq === clipSeq) return false;
    if (startingSeq === seq) {
      startingSeq = 0;
      await pausePlayer();
    }
    return true;
  };

  try {
    // Speelt er al een Spotify-fragment? Dat eerst laten wegzakken.
    if (playingId) {
      clearTimeout(stopTimer);
      setPlaying(null);
      stopCountdown();
      if (autoFade) await fadeTo(0, fadeMs());
      if (await cancelled()) return;
    }
    // Kent Spotify de speler niet (meer), dan één keer opnieuw verbinden. Een net verbonden speler
    // is soms pas na even bekend, dus daarna nog een paar pogingen.
    let reconnected = false;
    for (let retries = 3; ; retries--) {
      if (!deviceId) {
        await reconnectPlayer();
        reconnected = true;
        if (await cancelled()) return;
      }
      try {
        // Zet de speler op dit apparaat, zonder meteen te starten. Staat Spotify nergens open, dan kan dit
        // een 404 geven omdat er niets over te zetten is. Afspelen met een apparaat-id kan dan nog wel lukken.
        await spotifyApi('/me/player', {
          method: 'PUT',
          body: JSON.stringify({ device_ids: [deviceId], play: false }),
        }).catch((err) => { if (err.status !== 404) throw err; });
        if (await cancelled()) return;
        setVolumeNow(autoFade ? 0 : BASE_VOLUME); // met fade: begin stil
        await spotifyApi(`/me/player/play?device_id=${deviceId}`, {
          method: 'PUT',
          body: JSON.stringify({ uris: [track.uri], position_ms: startMs }),
        });
        break;
      } catch (err) {
        if (err.status !== 404) throw err;
        if (await cancelled()) return;
        if (retries <= 0) throw new Error('Spotify kan de speler niet vinden. Herlaad de pagina.');
        if (!reconnected) await reconnectPlayer();
        else await new Promise((resolve) => setTimeout(resolve, 1000));
        reconnected = true;
        if (await cancelled()) return;
      }
    }
    if (await cancelled()) return;
  } catch (err) {
    if (startingSeq === seq) startingSeq = 0;
    throw err;
  }
  startingSeq = 0;
  setPlaying(track.id);
  onClipEnd = onEnd;
  fadeTo(BASE_VOLUME, fadeMs());
  scheduleEnd(track.id, lengthSec * 1000);
  setStatus(`Speelt "${track.name}" (${lengthSec} seconden).`);
}

async function stopClip(opts = {}) {
  if (!opts.finished) onClipEnd = null; // zelf gestopt: niet automatisch doorlopen
  if (!playingId && !startingSeq) return;
  const seq = ++clipSeq; // breekt ook een start af die nog loopt
  clearTimeout(stopTimer);
  const wasPlaying = playingId;
  setPlaying(null);
  stopCountdown();
  if (!deviceId || !wasPlaying) return;
  if (opts.fade && autoFade) await fadeTo(0, fadeMs());
  else setVolumeNow(0); // meteen stil; pauzeren duurt even
  if (seq !== clipSeq) return; // er is in de tussentijd een nieuw fragment gestart: niet pauzeren
  await pausePlayer();
}

spPlay.addEventListener('click', () => {
  if (!selected) return;
  playClip(selected, Number(spStart.value) * 1000, lengthSelect()).catch((err) => setStatus(err.message));
});
spStop.addEventListener('click', () => stopClip({ fade: true }));

// Het gekozen liedje als knop in de huidige categorie zetten (zie addSpotifyPad in app.js)
spAddPad.addEventListener('click', () => {
  if (!selected) return;
  const artists = selected.artists.map((a) => a.name).join(', ');
  addSpotifyPad({
    trackId: selected.id,
    name: `${artists} - ${selected.name}`,
    startSec: Number(spStart.value),
    lengthSec: lengthSelect(),
  });
  setStatus(`"${selected.name}" staat nu als knop in de categorie.`);
});

/* ---------- Voor de knoppen in de categorieën (app.js) ---------- */

window.OmniSpotify = {
  // Speelt het fragment vanaf het opgeslagen startpunt (of startSec), net zo lang als de gekozen lengte
  // onEnd wordt alleen aangeroepen als het fragment helemaal is uitgespeeld
  play(trackId, startSec, name, lengthSec = 30, onEnd = null) {
    if (!isLoggedIn()) {
      spPanel.hidden = false;
      spToggle.setAttribute('aria-expanded', 'true');
      setStatus('Log eerst in bij Spotify om dit fragment af te spelen.');
      return Promise.reject(new Error('Log eerst in bij Spotify (knop Spotify bovenaan).'));
    }
    const start = startPoints[trackId] != null ? startPoints[trackId] : startSec;
    const track = { id: trackId, uri: `spotify:track:${trackId}`, name };
    return playClip(track, start * 1000, lengthSec, onEnd);
  },
  stop: () => stopClip({ fade: true }),
  playingId: () => playingId,
  isConnected: () => !!deviceId,
  onPlayingChange: (fn) => playingListeners.push(fn),
  onRemaining: (fn) => remainingListeners.push(fn),
};

/* ---------- Paneel tonen of verbergen ---------- */

spToggle.addEventListener('click', () => {
  spPanel.hidden = !spPanel.hidden;
  spToggle.setAttribute('aria-expanded', String(!spPanel.hidden));
});

spLogin.addEventListener('click', () => {
  if (!isConfigured()) return setStatus('Vul eerst je Client ID in in spotify.js.');
  login().catch((err) => setStatus(err.message));
});

/* ---------- Start ---------- */

async function handleRedirect() {
  const params = new URLSearchParams(window.location.search);
  if (params.has('error')) {
    setStatus(`Inloggen geannuleerd: ${params.get('error')}`);
  } else if (params.has('code')) {
    try {
      await exchangeCode(params.get('code'));
    } catch (err) {
      setStatus(err.message);
    }
  }
  if (params.has('code') || params.has('error')) {
    window.history.replaceState({}, '', window.location.pathname);
    spPanel.hidden = false;
    spToggle.setAttribute('aria-expanded', 'true');
  }
}

// Controleert of het token werkt en of het account Premium heeft
async function checkAccount() {
  try {
    const me = await spotifyApi('/me');
    // Let op: Spotify geeft het veld 'product' niet meer terug voor deze app-tier,
    // dus het Premium-account wordt niet hier gecontroleerd maar door de speler zelf.
    console.log('[Omniplayer] Spotify-account:', me.display_name, 'id:', me.id);
    setStatus(`Ingelogd als ${me.display_name}. Speler verbinden...`);
    return true;
  } catch (err) {
    console.error('[Omniplayer] Accountcontrole mislukt:', err);
    setStatus(`Accountcontrole mislukt: ${err.message}`);
    return false;
  }
}

handleRedirect().then(async () => {
  updateLoginUI();
  if (isLoggedIn()) await checkAccount();
  ensurePlayer();
});

// Popup die uitlegt dat een browserextensie de Spotify-speler blokkeert
const blockedDialog = document.getElementById('blockedDialog');
const blockedOk = document.getElementById('blockedOk');
function showBlockedDialog() {
  blockedDialog.hidden = false;
  blockedOk.focus();
}
function hideBlockedDialog() {
  blockedDialog.hidden = true;
  spLogin.focus();
}
blockedOk.addEventListener('click', hideBlockedDialog);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !blockedDialog.hidden) hideBlockedDialog();
});

// Als de speler na een paar seconden nog niet verbonden is, zeg waarom
setTimeout(() => {
  if (deviceId) return;
  if (!isLoggedIn()) return setStatus('Log eerst in bij Spotify.');
  if (!sdkReady) {
    setStatus('De Spotify-speler is geblokkeerd. Zie de melding.');
    return showBlockedDialog();
  }
  setStatus('De Spotify-speler is nog niet verbonden. Speel een fragment om het opnieuw te proberen.');
}, 8000);

window.addEventListener('error', (e) => console.error('[Omniplayer] fout:', e.message));
