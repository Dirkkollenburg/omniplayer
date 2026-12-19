/* Opslag voor Omniplayer: categorieën, fragmenten (audiobestanden) en Spotify-startpunten.

   Twee manieren, met dezelfde functies:
   - Lokaal: IndexedDB in deze browser. Werkt altijd, ook zonder account.
   - Online: Supabase (database + bestandsopslag), alleen als config.js is ingevuld
     en je bent ingelogd. Dan zie je dezelfde gegevens op elke computer.

   Supabase wordt aangesproken met gewone fetch-aanroepen, zonder extra bibliotheek.
   Row Level Security in Supabase zorgt dat iedereen alleen zijn eigen gegevens ziet. */

(function () {
  const config = window.OMNI_CONFIG || {};
  const SB_URL = (config.supabaseUrl || '').replace(/\/+$/, '');
  const SB_KEY = config.supabaseAnonKey || '';
  const SESSION_KEY = 'omniplayer-supabase-sessie';
  const OLD_START_KEY = 'omniplayer-startpunten'; // oude opslag van spotify.js
  const BUCKET = 'clips';
  const REDIRECT = window.location.origin + window.location.pathname;

  const newId = () =>
    (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));

  /* ================= Lokaal: IndexedDB ================= */

  let dbPromise = null;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open('omniplayer', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('categories', { keyPath: 'id' });
        db.createObjectStore('clips', { keyPath: 'id' });
        db.createObjectStore('files'); // sleutel = id van het fragment, waarde = Blob
        db.createObjectStore('startPoints', { keyPath: 'trackId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  // Voert één transactie uit; fn krijgt de stores en mag een verzoek teruggeven
  async function tx(storeNames, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(storeNames, mode);
      const stores = storeNames.map((n) => t.objectStore(n));
      let result;
      const req = fn(...stores);
      if (req) req.onsuccess = () => { result = req.result; };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Opslaan afgebroken'));
    });
  }

  const local = {
    async load() {
      const categories = await tx(['categories'], 'readonly', (s) => s.getAll());
      const clips = await tx(['clips'], 'readonly', (s) => s.getAll());
      const points = await tx(['startPoints'], 'readonly', (s) => s.getAll());
      const startPoints = {};
      points.forEach((p) => { startPoints[p.trackId] = p.startSec; });

      // Startpunten uit de oude opslag eenmalig overnemen
      const old = JSON.parse(localStorage.getItem(OLD_START_KEY) || 'null');
      if (old && typeof old === 'object') {
        for (const [trackId, sec] of Object.entries(old)) {
          if (startPoints[trackId] == null) {
            startPoints[trackId] = Number(sec);
            await this.setStartPoint(trackId, Number(sec));
          }
        }
        localStorage.removeItem(OLD_START_KEY);
      }
      return { categories, clips, startPoints };
    },
    getFile(clip) {
      return tx(['files'], 'readonly', (s) => s.get(clip.id));
    },
    addCategory(cat) {
      return tx(['categories'], 'readwrite', (s) => { s.put(cat); });
    },
    updateCategory(id, fields) {
      return tx(['categories'], 'readwrite', (s) => {
        const req = s.get(id);
        req.onsuccess = () => { if (req.result) s.put({ ...req.result, ...fields }); };
      });
    },
    async deleteCategory(id) {
      const clips = (await tx(['clips'], 'readonly', (s) => s.getAll())).filter((c) => c.categoryId === id);
      return tx(['categories', 'clips', 'files'], 'readwrite', (cats, cl, files) => {
        cats.delete(id);
        clips.forEach((c) => { cl.delete(c.id); files.delete(c.id); });
      });
    },
    addClip(clip, file) {
      return tx(['clips', 'files'], 'readwrite', (cl, files) => {
        cl.put(clip);
        if (file) files.put(file, clip.id); // Spotify-knoppen hebben geen bestand
      });
    },
    deleteClip(clip) {
      return tx(['clips', 'files'], 'readwrite', (cl, files) => {
        cl.delete(clip.id);
        files.delete(clip.id);
      });
    },
    setStartPoint(trackId, startSec) {
      return tx(['startPoints'], 'readwrite', (s) => { s.put({ trackId, startSec }); });
    },
    // Lezen en schrijven in één transactie, zodat gelijktijdige wijzigingen elkaar niet overschrijven
    updateClip(id, fields) {
      return tx(['clips'], 'readwrite', (s) => {
        const req = s.get(id);
        req.onsuccess = () => { if (req.result) s.put({ ...req.result, ...fields }); };
      });
    },
  };

  /* ================= Online: Supabase ================= */

  let session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');

  function saveSession(data) {
    session = data;
    if (data) localStorage.setItem(SESSION_KEY, JSON.stringify(data));
    else localStorage.removeItem(SESSION_KEY);
  }

  function cloudConfigured() {
    return !!(SB_URL && SB_KEY);
  }

  async function authFetch(path, body) {
    const res = await fetch(`${SB_URL}/auth/v1${path}`, {
      method: 'POST',
      headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.msg || data.error_description || data.message || `Fout ${res.status}`);
    return data;
  }

  function sessionFrom(data) {
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + Number(data.expires_in || 3600) * 1000,
      user: data.user ? { id: data.user.id, email: data.user.email } : null,
    };
  }

  // Na de inloglink of Google komt Supabase terug met #access_token=... in de adresbalk
  async function readRedirect() {
    if (!window.location.hash.includes('access_token') && !window.location.hash.includes('error')) return null;
    const params = new URLSearchParams(window.location.hash.slice(1));
    window.history.replaceState({}, '', window.location.pathname + window.location.search);
    if (params.get('error')) {
      return `Inloggen mislukt: ${params.get('error_description') || params.get('error')}`;
    }
    const s = sessionFrom(Object.fromEntries(params));
    const res = await fetch(`${SB_URL}/auth/v1/user`, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${s.access_token}` },
    });
    if (!res.ok) return 'Inloggen mislukt: account niet gevonden.';
    const user = await res.json();
    s.user = { id: user.id, email: user.email };
    saveSession(s);
    return null;
  }

  async function accessToken() {
    if (!session) throw new Error('Niet ingelogd.');
    if (Date.now() > session.expires_at - 60000) {
      try {
        const data = await authFetch('/token?grant_type=refresh_token', { refresh_token: session.refresh_token });
        saveSession({ ...sessionFrom(data), user: session.user });
      } catch (err) {
        saveSession(null);
        throw new Error('Je sessie is verlopen. Log opnieuw in.');
      }
    }
    return session.access_token;
  }

  async function sb(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
    const token = await accessToken();
    const res = await fetch(`${SB_URL}${path}`, {
      method,
      headers: {
        apikey: SB_KEY,
        Authorization: `Bearer ${token}`,
        ...(body && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body instanceof Blob || body == null ? body : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = text;
      try { const j = JSON.parse(text); msg = j.message || j.msg || j.error || text; } catch (e) { /* tekst */ }
      throw new Error(`Online opslag: ${msg || 'fout ' + res.status}`);
    }
    if (raw) return res;
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  const filePath = (clipId) => `${session.user.id}/${clipId}`;

  const cloud = {
    async load() {
      const [cats, clips, points] = await Promise.all([
        sb('/rest/v1/categories?select=id,name,position&order=position'),
        sb('/rest/v1/clips?select=id,category_id,kind,track_id,start_sec,name,position,mime_type,size_bytes&order=position'),
        sb('/rest/v1/start_points?select=track_id,start_sec'),
      ]);
      const startPoints = {};
      points.forEach((p) => { startPoints[p.track_id] = p.start_sec; });
      return {
        categories: cats.map((c) => ({ id: c.id, name: c.name, position: c.position })),
        clips: clips.map((c) => ({
          id: c.id, categoryId: c.category_id, name: c.name,
          kind: c.kind || 'file', trackId: c.track_id, startSec: c.start_sec,
          position: c.position, type: c.mime_type, size: c.size_bytes,
        })),
        startPoints,
      };
    },
    async getFile(clip) {
      const res = await sb(`/storage/v1/object/authenticated/${BUCKET}/${filePath(clip.id)}`, { raw: true });
      return res.blob();
    },
    addCategory(cat) {
      return sb('/rest/v1/categories', {
        method: 'POST',
        body: { id: cat.id, name: cat.name, position: cat.position, user_id: session.user.id },
        headers: { Prefer: 'return=minimal' },
      });
    },
    updateCategory(id, fields) {
      return sb(`/rest/v1/categories?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', body: fields, headers: { Prefer: 'return=minimal' },
      });
    },
    async deleteCategory(id) {
      const clips = await sb(`/rest/v1/clips?select=id&category_id=eq.${encodeURIComponent(id)}`);
      await Promise.all(clips.map((c) => cloud.deleteClip(c)));
      return sb(`/rest/v1/categories?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async addClip(clip, file) {
      // Eerst het bestand (als er een is), dan de regel in de database
      if (file) await sb(`/storage/v1/object/${BUCKET}/${filePath(clip.id)}`, {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'true' },
      });
      return sb('/rest/v1/clips', {
        method: 'POST',
        body: {
          id: clip.id, category_id: clip.categoryId, name: clip.name, position: clip.position,
          kind: clip.kind || 'file', track_id: clip.trackId || null, start_sec: clip.startSec ?? null,
          mime_type: clip.type, size_bytes: clip.size, user_id: session.user.id,
        },
        headers: { Prefer: 'return=minimal' },
      });
    },
    async deleteClip(clip) {
      await sb(`/rest/v1/clips?id=eq.${encodeURIComponent(clip.id)}`, { method: 'DELETE' });
      if (clip.kind !== 'spotify') await sb(`/storage/v1/object/${BUCKET}/${filePath(clip.id)}`, { method: 'DELETE' }).catch(() => {});
    },
    updateClip(id, fields) {
      // Van app-namen naar kolomnamen in de database
      const body = {};
      if ('position' in fields) body.position = fields.position;
      if ('categoryId' in fields) body.category_id = fields.categoryId;
      return sb(`/rest/v1/clips?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', body, headers: { Prefer: 'return=minimal' },
      });
    },
    setStartPoint(trackId, startSec) {
      return sb('/rest/v1/start_points?on_conflict=user_id,track_id', {
        method: 'POST',
        body: { user_id: session.user.id, track_id: trackId, start_sec: startSec },
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      });
    },
  };

  /* ================= Publieke functies ================= */

  let backend = local;
  let loginMessage = null;

  async function init() {
    if (cloudConfigured()) {
      try {
        loginMessage = await readRedirect();
        if (session) {
          await accessToken(); // vernieuwt zo nodig, of logt uit als dat niet lukt
          backend = cloud;
        }
      } catch (err) {
        loginMessage = err.message;
        backend = local;
      }
    }
    try {
      return await backend.load();
    } catch (err) {
      // Online laden mislukt: val terug op deze browser, zodat de app blijft werken
      if (backend === cloud) {
        loginMessage = `${err.message} Je werkt nu met de opslag in deze browser.`;
        backend = local;
        return local.load();
      }
      throw err;
    }
  }

  const call = (name) => (...args) => backend[name](...args);

  window.OmniStore = {
    ready: init(),
    newId,
    getFile: call('getFile'),
    addCategory: call('addCategory'),
    updateCategory: call('updateCategory'),
    deleteCategory: call('deleteCategory'),
    addClip: call('addClip'),
    deleteClip: call('deleteClip'),
    setStartPoint: call('setStartPoint'),
    updateClip: call('updateClip'),

    // Accountinformatie voor de interface
    cloudConfigured,
    loginMethods: config.loginMethods || ['email'],
    isCloud: () => backend === cloud,
    user: () => (backend === cloud && session ? session.user : null),
    loginMessage: () => loginMessage,

    async signInWithEmail(email) {
      await authFetch(`/otp?redirect_to=${encodeURIComponent(REDIRECT)}`, { email, create_user: true });
    },
    signInWithGoogle() {
      window.location.href = `${SB_URL}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(REDIRECT)}`;
    },
    async signOut() {
      if (session) {
        await fetch(`${SB_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: SB_KEY, Authorization: `Bearer ${session.access_token}` },
        }).catch(() => {});
      }
      saveSession(null);
      window.location.reload();
    },
  };
})();
