/* Opslag voor Omniplayer: categorieën, fragmenten (audiobestanden) en Spotify-startpunten.

   Twee manieren, met dezelfde functies:
   - Lokaal: IndexedDB in deze browser. Werkt altijd, ook zonder account.
   - Online: Supabase (database + bestandsopslag), alleen als config.js is ingevuld
     en je bent ingelogd. Dan zie je dezelfde gegevens op elke computer.

   Online werkt met een kopie op deze computer (ook IndexedDB, per account):
   - Bestanden worden maar één keer gedownload en daarna uit de kopie gespeeld.
   - Is Supabase niet bereikbaar (geen internet, project gepauzeerd, sessie verlopen),
     dan werkt de app verder met de kopie. Wijzigingen komen in een wachtrij en
     worden online gezet zodra dat weer kan.

   Supabase wordt aangesproken met gewone fetch-aanroepen, zonder extra bibliotheek.
   Row Level Security in Supabase zorgt dat iedereen alleen zijn eigen gegevens ziet. */

(function () {
  const config = window.OMNI_CONFIG || {};
  const SB_URL = (config.supabaseUrl || '').replace(/\/+$/, '');
  const SB_KEY = config.supabaseAnonKey || '';
  const SESSION_KEY = 'omniplayer-supabase-sessie';
  const OLD_START_KEY = 'omniplayer-startpunten'; // oude opslag van spotify.js
  const MIGRATED_PREFIX = 'omniplayer-overgezet-'; // + user id: lokale gegevens zijn overgezet of overgeslagen
  const BUCKET = 'clips';
  const REDIRECT = window.location.origin + window.location.pathname;
  const MAX_FILE_BYTES = 50 * 1024 * 1024; // gelijk aan de limiet van de bucket (zie supabase/)
  const LOAD_TIMEOUT_MS = 10000;
  const RETRY_MS = 30000;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  const newId = () =>
    (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));

  // De bucket accepteert alleen audio. Sommige browsers geven geen type mee, dan bepalen we het via de extensie.
  const MIME_BY_EXT = {
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
    flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac',
  };
  function audioType(file) {
    if (file.type && file.type.startsWith('audio/')) return file.type;
    const ext = String(file.name || '').split('.').pop().toLowerCase();
    return MIME_BY_EXT[ext] || 'audio/mpeg';
  }

  // Fout waarbij het later opnieuw proberen zin heeft (geen verbinding, server even weg, sessie verlopen)
  function retryable(message, extra = {}) {
    return Object.assign(new Error(message), { retryable: true }, extra);
  }
  const isRetryable = (err) => !!(err && (err.retryable || err instanceof TypeError || err.name === 'AbortError'));

  /* ================= IndexedDB ================= */

  // Maakt een opslag in IndexedDB. Gebruikt voor de lokale opslag en voor de kopie van de online opslag.
  function idbStore(dbName, { withQueue = false, migrateOldStartPoints = false } = {}) {
    let dbPromise = null;
    function openDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(dbName, 2);
        req.onupgradeneeded = () => {
          const db = req.result;
          const names = db.objectStoreNames;
          if (!names.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
          if (!names.contains('clips')) db.createObjectStore('clips', { keyPath: 'id' });
          if (!names.contains('files')) db.createObjectStore('files'); // sleutel = id van het fragment, waarde = Blob
          if (!names.contains('startPoints')) db.createObjectStore('startPoints', { keyPath: 'trackId' });
          if (!names.contains('groups')) db.createObjectStore('groups', { keyPath: 'id' }); // groepen binnen een categorie
          if (withQueue && !names.contains('queue')) db.createObjectStore('queue', { autoIncrement: true }); // wijzigingen die nog online moeten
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

    const store = {
      async load() {
        const categories = await tx(['categories'], 'readonly', (s) => s.getAll());
        const clips = await tx(['clips'], 'readonly', (s) => s.getAll());
        const groups = await tx(['groups'], 'readonly', (s) => s.getAll());
        const points = await tx(['startPoints'], 'readonly', (s) => s.getAll());
        const startPoints = {};
        points.forEach((p) => { startPoints[p.trackId] = p.startSec; });

        if (migrateOldStartPoints) {
          // Startpunten uit de oude opslag eenmalig overnemen
          let old = null;
          try { old = JSON.parse(localStorage.getItem(OLD_START_KEY) || 'null'); } catch (e) { old = null; }
          if (old && typeof old === 'object') {
            for (const [trackId, sec] of Object.entries(old)) {
              if (startPoints[trackId] == null) {
                startPoints[trackId] = Number(sec);
                await store.setStartPoint(trackId, Number(sec));
              }
            }
            localStorage.removeItem(OLD_START_KEY);
          }
        }
        return { categories, groups, clips, startPoints };
      },
      getFile(clip) {
        return tx(['files'], 'readonly', (s) => s.get(clip.id));
      },
      putFile(id, blob) {
        return tx(['files'], 'readwrite', (s) => { s.put(blob, id); });
      },
      addCategory(cat) {
        return tx(['categories'], 'readwrite', (s) => { s.put({ id: cat.id, name: cat.name, position: cat.position }); });
      },
      updateCategory(id, fields) {
        return tx(['categories'], 'readwrite', (s) => {
          const req = s.get(id);
          req.onsuccess = () => { if (req.result) s.put({ ...req.result, ...fields }); };
        });
      },
      async deleteCategory(id) {
        const clips = (await tx(['clips'], 'readonly', (s) => s.getAll())).filter((c) => c.categoryId === id);
        const groups = (await tx(['groups'], 'readonly', (s) => s.getAll())).filter((g) => g.categoryId === id);
        return tx(['categories', 'groups', 'clips', 'files'], 'readwrite', (cats, gr, cl, files) => {
          cats.delete(id);
          groups.forEach((g) => gr.delete(g.id));
          clips.forEach((c) => { cl.delete(c.id); files.delete(c.id); });
        });
      },
      addGroup(group) {
        return tx(['groups'], 'readwrite', (s) => { s.put({ id: group.id, categoryId: group.categoryId, name: group.name, position: group.position }); });
      },
      updateGroup(id, fields) {
        return tx(['groups'], 'readwrite', (s) => {
          const req = s.get(id);
          req.onsuccess = () => { if (req.result) s.put({ ...req.result, ...fields }); };
        });
      },
      // De knoppen blijven bewaard; ze komen daarna bij de losse knoppen van de categorie
      async deleteGroup(id) {
        const clips = (await tx(['clips'], 'readonly', (s) => s.getAll())).filter((c) => c.groupId === id);
        return tx(['groups', 'clips'], 'readwrite', (gr, cl) => {
          gr.delete(id);
          clips.forEach((c) => cl.put({ ...c, groupId: null }));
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

      // Kopie gelijkzetten met wat online staat; bestanden van verwijderde fragmenten opruimen
      async replaceAll(data) {
        await tx(['categories', 'groups', 'clips', 'startPoints'], 'readwrite', (cats, gr, cl, sp) => {
          cats.clear(); gr.clear(); cl.clear(); sp.clear();
          data.categories.forEach((c) => cats.put(c));
          (data.groups || []).forEach((g) => gr.put(g));
          data.clips.forEach((c) => cl.put(c));
          Object.entries(data.startPoints).forEach(([trackId, startSec]) => sp.put({ trackId, startSec }));
        });
        const keep = new Set(data.clips.map((c) => c.id));
        await tx(['files'], 'readwrite', (files) => {
          const req = files.getAllKeys();
          req.onsuccess = () => req.result.forEach((k) => { if (!keep.has(k)) files.delete(k); });
        });
      },

      // Wachtrij met wijzigingen die nog online moeten (alleen bij de kopie van de online opslag)
      enqueue(op, args) {
        return tx(['queue'], 'readwrite', (q) => { q.add({ op, args }); });
      },
      dequeue(key) {
        return tx(['queue'], 'readwrite', (q) => { q.delete(key); });
      },
      queueCount() {
        return tx(['queue'], 'readonly', (q) => q.count());
      },
      async queueEntries() {
        const db = await openDb();
        return new Promise((resolve, reject) => {
          const out = [];
          const t = db.transaction(['queue'], 'readonly');
          const req = t.objectStore('queue').openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor) return;
            out.push({ key: cursor.key, op: cursor.value.op, args: cursor.value.args });
            cursor.continue();
          };
          t.oncomplete = () => resolve(out);
          t.onerror = () => reject(t.error);
        });
      },
      async destroy() {
        if (dbPromise) (await dbPromise.catch(() => null))?.close();
        dbPromise = null;
        await new Promise((resolve) => {
          const req = indexedDB.deleteDatabase(dbName);
          req.onsuccess = req.onerror = req.onblocked = () => resolve();
        });
      },
    };
    return store;
  }

  const local = idbStore('omniplayer', { migrateOldStartPoints: true });

  /* ================= Supabase: sessie ================= */

  function readStoredSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }

  let session = readStoredSession();

  function saveSession(data) {
    session = data;
    if (data) localStorage.setItem(SESSION_KEY, JSON.stringify(data));
    else localStorage.removeItem(SESSION_KEY);
  }

  function cloudConfigured() {
    return !!(SB_URL && SB_KEY);
  }

  async function authFetch(path, body) {
    let res;
    try {
      res = await fetch(`${SB_URL}/auth/v1${path}`, {
        method: 'POST',
        headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      throw retryable('Online opslag is niet bereikbaar. Controleer je internetverbinding.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.msg || data.error_description || data.message || `Fout ${res.status}`);
      err.status = res.status;
      err.code = data.error_code || data.code || '';
      throw err;
    }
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

  // Na een mail om het wachtwoord te resetten, moet de gebruiker eerst een nieuw wachtwoord kiezen
  let recoveryPending = false;

  // Na de inloglink komt Supabase terug met #access_token=... in de adresbalk
  async function readRedirect() {
    const hash = window.location.hash;
    if (!hash.includes('access_token') && !hash.includes('error')) return null;
    const params = new URLSearchParams(hash.slice(1));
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
    recoveryPending = params.get('type') === 'recovery';
    return null;
  }

  const sessionExpired = () => retryable('Je sessie is verlopen. Log opnieuw in.', { expired: true });

  // Een ander tabblad kan de sessie al vernieuwd (of uitgelogd) hebben; neem die over
  function adoptStoredSession() {
    const stored = readStoredSession();
    if (!stored) { session = null; return; }
    if (!session || stored.user?.id === session.user?.id) session = stored;
  }

  // Vernieuwen gebeurt één keer tegelijk, ook over tabbladen heen (Web Locks).
  // Supabase geeft bij elke vernieuwing een nieuw refresh-token; twee tegelijk kan je uitloggen.
  let refreshing = null;

  async function refreshSession() {
    adoptStoredSession(); // binnen het slot opnieuw lezen
    if (!session) throw sessionExpired();
    if (Date.now() < session.expires_at - 60000) return;
    const used = session.refresh_token;
    let res;
    try {
      res = await fetch(`${SB_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: { apikey: SB_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: used }),
      });
    } catch (err) {
      // Geen verbinding: sessie bewaren, later opnieuw proberen
      throw retryable('Online opslag is niet bereikbaar.');
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      saveSession({ ...sessionFrom(data), user: session.user });
      return;
    }
    if (res.status >= 500 || res.status === 429) throw retryable('Online opslag is even niet bereikbaar.');
    // Afgewezen. Misschien was een ander tabblad net eerder: dan staat er een nieuwere sessie.
    adoptStoredSession();
    if (session && session.refresh_token !== used) return;
    saveSession(null);
    throw sessionExpired();
  }

  async function accessToken() {
    adoptStoredSession();
    if (!session) throw sessionExpired();
    if (Date.now() < session.expires_at - 60000) return session.access_token;
    if (!refreshing) {
      const run = () => refreshSession();
      refreshing = (navigator.locks ? navigator.locks.request('omniplayer-supabase-vernieuwen', run) : run())
        .finally(() => { refreshing = null; });
    }
    await refreshing;
    if (!session) throw sessionExpired();
    return session.access_token;
  }

  async function sb(path, { method = 'GET', body, headers = {}, raw = false, timeout = 0 } = {}) {
    const token = await accessToken();
    const controller = timeout ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeout) : null;
    let res;
    try {
      res = await fetch(`${SB_URL}${path}`, {
        method,
        headers: {
          apikey: SB_KEY,
          Authorization: `Bearer ${token}`,
          ...(body && !(body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body instanceof Blob || body == null ? body : JSON.stringify(body),
        signal: controller ? controller.signal : undefined,
      });
    } catch (err) {
      throw retryable('Online opslag is niet bereikbaar.');
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = text;
      try { const j = JSON.parse(text); msg = j.message || j.msg || j.error || text; } catch (e) { /* tekst */ }
      msg = `Online opslag: ${msg || 'fout ' + res.status}`;
      if (res.status === 401) {
        if (session) session.expires_at = 0; // volgende keer eerst vernieuwen
        throw retryable(msg);
      }
      if (res.status >= 500 || res.status === 429 || res.status === 408) throw retryable(msg);
      throw Object.assign(new Error(msg), { status: res.status });
    }
    if (raw) return res;
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  /* ================= Supabase: gegevens ================= */

  const userId = () => {
    if (!session || !session.user) throw sessionExpired();
    return session.user.id;
  };
  const filePath = (clipId) => `${userId()}/${clipId}`;
  // Opnieuw versturen mag geen dubbele regels geven: bestaat het id al, dan wordt het bijgewerkt
  const UPSERT = { Prefer: 'resolution=merge-duplicates,return=minimal' };

  const cloud = {
    async load() {
      const opts = { timeout: LOAD_TIMEOUT_MS };
      const [cats, groups, clips, points] = await Promise.all([
        sb('/rest/v1/categories?select=id,name,position&order=position', opts),
        sb('/rest/v1/groups?select=id,category_id,name,position&order=position', opts),
        sb('/rest/v1/clips?select=id,category_id,group_id,kind,track_id,start_sec,length_sec,name,position,mime_type,size_bytes&order=position', opts),
        sb('/rest/v1/start_points?select=track_id,start_sec', opts),
      ]);
      const startPoints = {};
      points.forEach((p) => { startPoints[p.track_id] = p.start_sec; });
      return {
        categories: cats.map((c) => ({ id: c.id, name: c.name, position: c.position })),
        groups: groups.map((g) => ({ id: g.id, categoryId: g.category_id, name: g.name, position: g.position })),
        clips: clips.map((c) => ({
          id: c.id, categoryId: c.category_id, groupId: c.group_id || null, name: c.name,
          kind: c.kind || 'file', trackId: c.track_id, startSec: c.start_sec, lengthSec: c.length_sec,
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
        body: { id: cat.id, name: cat.name, position: cat.position, user_id: userId() },
        headers: UPSERT,
      });
    },
    updateCategory(id, fields) {
      const body = {};
      if ('name' in fields) body.name = fields.name;
      if ('position' in fields) body.position = fields.position;
      return sb(`/rest/v1/categories?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', body, headers: { Prefer: 'return=minimal' },
      });
    },
    addGroup(group) {
      return sb('/rest/v1/groups', {
        method: 'POST',
        body: { id: group.id, category_id: group.categoryId, name: group.name, position: group.position, user_id: userId() },
        headers: UPSERT,
      });
    },
    updateGroup(id, fields) {
      const body = {};
      if ('name' in fields) body.name = fields.name;
      if ('position' in fields) body.position = fields.position;
      return sb(`/rest/v1/groups?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', body, headers: { Prefer: 'return=minimal' },
      });
    },
    // Bij verwijderen wordt group_id van de knoppen leeg (ON DELETE SET NULL in de SQL)
    deleteGroup(id) {
      return sb(`/rest/v1/groups?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async deleteCategory(id) {
      const clips = await sb(`/rest/v1/clips?select=id,kind&category_id=eq.${encodeURIComponent(id)}`);
      await Promise.all(clips.map((c) => cloud.deleteClip(c)));
      return sb(`/rest/v1/categories?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    async addClip(clip, file) {
      const type = [clip.type, file && file.type].find((t) => t && t.startsWith('audio/')) || 'audio/mpeg';
      // Eerst het bestand (als er een is), dan de regel in de database
      if (file) await sb(`/storage/v1/object/${BUCKET}/${filePath(clip.id)}`, {
        method: 'POST',
        body: file,
        headers: { 'Content-Type': type, 'x-upsert': 'true' },
      });
      return sb('/rest/v1/clips', {
        method: 'POST',
        body: {
          id: clip.id, category_id: clip.categoryId, group_id: clip.groupId || null, name: clip.name, position: clip.position,
          kind: clip.kind || 'file', track_id: clip.trackId || null, start_sec: clip.startSec ?? null, length_sec: clip.lengthSec ?? null,
          mime_type: file ? type : null, size_bytes: clip.size || 0, user_id: userId(),
        },
        headers: UPSERT,
      });
    },
    async deleteClip(clip) {
      await sb(`/rest/v1/clips?id=eq.${encodeURIComponent(clip.id)}`, { method: 'DELETE' });
      if (clip.kind !== 'spotify') {
        await sb(`/storage/v1/object/${BUCKET}/${filePath(clip.id)}`, { method: 'DELETE' })
          .catch((err) => { if (isRetryable(err)) throw err; }); // bestand bestond al niet meer: prima
      }
    },
    updateClip(id, fields) {
      // Van app-namen naar kolomnamen in de database
      const body = {};
      if ('position' in fields) body.position = fields.position;
      if ('categoryId' in fields) body.category_id = fields.categoryId;
      if ('groupId' in fields) body.group_id = fields.groupId || null;
      if ('name' in fields) body.name = fields.name;
      if ('lengthSec' in fields) body.length_sec = fields.lengthSec;
      return sb(`/rest/v1/clips?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', body, headers: { Prefer: 'return=minimal' },
      });
    },
    setStartPoint(trackId, startSec) {
      return sb('/rest/v1/start_points?on_conflict=user_id,track_id', {
        method: 'POST',
        body: { user_id: userId(), track_id: trackId, start_sec: startSec },
        headers: UPSERT,
      });
    },
  };

  /* ================= Online met kopie en wachtrij ================= */

  let cache = null;       // kopie op deze computer voor het ingelogde account
  let currentUser = null; // { id, email }, blijft bekend als de sessie verloopt
  let online = false;     // laatste contact met Supabase gelukt
  let pending = 0;        // aantal wijzigingen in de wachtrij
  let lastError = null;
  let retryTimer = null;

  const cacheName = (uid) => `omniplayer-kopie-${uid}`;

  function emit() {
    window.dispatchEvent(new CustomEvent('omnistore-status', { detail: status() }));
  }

  function setOnline(ok, err) {
    online = ok;
    lastError = ok ? null : err || null;
    emit();
  }

  function scheduleRetry() {
    if (retryTimer || !cache) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      flush().then(() => { if (pending) scheduleRetry(); });
    }, RETRY_MS);
  }

  // Wijzigingen uit de wachtrij in volgorde online zetten. Stopt bij de eerste die (nog) niet lukt.
  let flushing = null;
  function flush() {
    if (!cache) return Promise.resolve();
    if (flushing) return flushing;
    flushing = (async () => {
      const entries = await cache.queueEntries();
      let stoppedOn = null;
      for (const entry of entries) {
        try {
          await cloud[entry.op](...entry.args);
        } catch (err) {
          if (isRetryable(err)) { stoppedOn = err; break; }
          // Deze wijziging wordt door Supabase geweigerd; overslaan zodat de rest niet vastloopt
          console.error('[Omniplayer] wijziging kon niet online worden gezet en is overgeslagen:', entry.op, err);
          lastError = err;
        }
        await cache.dequeue(entry.key);
      }
      pending = await cache.queueCount();
      if (stoppedOn) setOnline(false, stoppedOn);
      else setOnline(true);
    })()
      .catch((err) => { console.error('[Omniplayer] wachtrij verwerken mislukt:', err); })
      .finally(() => { flushing = null; });
    return flushing;
  }

  // Bij schrijven geen DOM-elementen meegeven; alleen wat online nodig is
  function plainArgs(name, args) {
    if (name === 'deleteClip') return [{ id: args[0].id, kind: args[0].kind }];
    return args;
  }

  const synced = {
    async load() {
      cache = idbStore(cacheName(currentUser.id), { withQueue: true });
      pending = await cache.queueCount();
      if (pending) await flush();
      if (!pending) {
        try {
          const data = await cloud.load();
          await cache.replaceAll(data);
          setOnline(true);
          return data;
        } catch (err) {
          console.error('[Omniplayer] online laden mislukt, kopie op deze computer wordt gebruikt:', err);
          setOnline(false, err);
        }
      }
      scheduleRetry();
      return cache.load();
    },
    async getFile(clip) {
      const copy = await cache.getFile(clip);
      if (copy) return copy;
      const blob = await cloud.getFile(clip);
      await cache.putFile(clip.id, blob).catch(() => {}); // vol of geweigerd: dan de volgende keer opnieuw downloaden
      return blob;
    },
  };

  ['addCategory', 'updateCategory', 'deleteCategory', 'addGroup', 'updateGroup', 'deleteGroup', 'addClip', 'deleteClip', 'setStartPoint', 'updateClip']
    .forEach((name) => {
      synced[name] = async (...args) => {
        const data = plainArgs(name, args);
        await cache[name](...data); // eerst de kopie, zodat de wijziging nooit verloren gaat
        if (pending > 0 || !online) {
          // Er wachten al wijzigingen: achteraan aansluiten, zodat de volgorde klopt
          await cache.enqueue(name, data);
          pending++;
          emit();
          flush().then(() => { if (pending) scheduleRetry(); });
          return;
        }
        try {
          await cloud[name](...data);
        } catch (err) {
          if (!isRetryable(err)) throw err;
          await cache.enqueue(name, data);
          pending++;
          setOnline(false, err);
          scheduleRetry();
        }
      };
    });

  window.addEventListener('online', () => { if (cache) flush(); });

  /* ================= Lokale gegevens overzetten naar online ================= */

  const migratedKey = () => MIGRATED_PREFIX + (currentUser ? currentUser.id : '');

  // Hoeveel staat er in deze browser dat nog niet online is gezet? null = niets te doen
  async function localSummary() {
    if (backend !== synced || !currentUser || localStorage.getItem(migratedKey())) return null;
    const data = await local.load();
    if (!data.clips.length) return null;
    return { clips: data.clips.length, categories: new Set(data.clips.map((c) => c.categoryId)).size };
  }

  function skipMigration() {
    localStorage.setItem(migratedKey(), 'overgeslagen');
  }

  // Zet categorieën, fragmenten en startpunten uit deze browser online. Categorieën met dezelfde naam
  // worden samengevoegd. Al overgezette fragmenten worden overgeslagen, dus opnieuw proberen kan veilig.
  async function migrateLocal(onProgress = () => {}) {
    if (backend !== synced) throw new Error('Log eerst in.');
    const data = await local.load();
    const existing = await cloud.load();

    const catByName = new Map(existing.categories.map((c) => [c.name.trim().toLowerCase(), c.id]));
    let nextCatPos = existing.categories.reduce((m, c) => Math.max(m, c.position), -1) + 1;
    const lastPos = new Map();
    existing.clips.forEach((c) => lastPos.set(c.categoryId, Math.max(lastPos.get(c.categoryId) ?? -1, c.position)));
    const existingClipIds = new Set(existing.clips.map((c) => c.id));

    const catMap = new Map();
    for (const cat of data.categories.slice().sort((a, b) => a.position - b.position)) {
      const key = cat.name.trim().toLowerCase();
      if (catByName.has(key)) { catMap.set(cat.id, catByName.get(key)); continue; }
      const id = UUID_RE.test(cat.id) ? cat.id : newId();
      await cloud.addCategory({ id, name: cat.name, position: nextCatPos++ });
      catByName.set(key, id);
      catMap.set(cat.id, id);
    }

    const groupMap = new Map();
    for (const g of data.groups || []) {
      const categoryId = catMap.get(g.categoryId);
      if (!categoryId) continue;
      const id = UUID_RE.test(g.id) ? g.id : newId();
      if (!existing.groups.some((eg) => eg.id === id)) {
        await cloud.addGroup({ id, categoryId, name: g.name, position: g.position }).catch(() => {});
      }
      groupMap.set(g.id, id);
    }

    const clips = data.clips.slice().sort((a, b) => a.position - b.position);
    const failed = [];
    let done = 0;
    for (const clip of clips) {
      const id = UUID_RE.test(clip.id) ? clip.id : newId();
      const categoryId = catMap.get(clip.categoryId);
      if (categoryId && !existingClipIds.has(id)) {
        try {
          const file = clip.kind === 'spotify' ? null : await local.getFile(clip);
          if (clip.kind !== 'spotify' && !file) throw new Error('bestand ontbreekt');
          if (file && file.size > MAX_FILE_BYTES) throw new Error('groter dan 50 MB');
          const position = (lastPos.get(categoryId) ?? -1) + 1;
          const groupId = groupMap.get(clip.groupId) || null;
          await cloud.addClip({ ...clip, id, categoryId, groupId, position, size: file ? file.size : 0 }, file);
          lastPos.set(categoryId, position);
        } catch (err) {
          failed.push(`${clip.name}: ${err.message}`);
          if (isRetryable(err)) break; // verbinding weg: stoppen, later opnieuw
        }
      }
      onProgress(++done, clips.length);
    }

    for (const [trackId, startSec] of Object.entries(data.startPoints)) {
      if (existing.startPoints[trackId] == null) {
        await cloud.setStartPoint(trackId, startSec).catch((err) => failed.push(`startpunt: ${err.message}`));
      }
    }

    if (!failed.length) localStorage.setItem(migratedKey(), new Date().toISOString());
    return { total: clips.length, failed };
  }

  /* ================= Publieke functies ================= */

  let backend = local;
  let loginMessage = null;

  async function init() {
    if (cloudConfigured()) {
      try {
        loginMessage = await readRedirect();
      } catch (err) {
        loginMessage = 'Inloggen mislukt: online opslag is niet bereikbaar.';
      }
      if (session && session.user) {
        currentUser = session.user;
        backend = synced;
        try {
          return await synced.load();
        } catch (err) {
          // Ook de kopie is niet te lezen: val terug op deze browser, zodat de app blijft werken
          console.error('[Omniplayer] laden mislukt:', err);
          loginMessage = `${err.message} Je werkt nu met de opslag in deze browser.`;
          backend = local;
          currentUser = null;
          cache = null;
        }
      }
    }
    return local.load();
  }

  function status() {
    if (backend !== synced) return { mode: 'local', pending: 0, error: null, user: null, recovery: recoveryPending };
    let mode = online ? 'online' : 'offline';
    if (!session || (lastError && lastError.expired)) mode = 'expired';
    return { mode, pending, error: lastError ? lastError.message : null, user: currentUser, recovery: recoveryPending };
  }

  // Alles online wissen: bestanden, fragmenten, categorieën en startpunten van dit account
  async function wipeOnline() {
    const clips = await sb('/rest/v1/clips?select=id,kind');
    for (const c of clips) {
      if (c.kind !== 'spotify') await sb(`/storage/v1/object/${BUCKET}/${filePath(c.id)}`, { method: 'DELETE' });
    }
    const uid = currentUser.id;
    await sb(`/rest/v1/clips?user_id=eq.${uid}`, { method: 'DELETE' });
    await sb(`/rest/v1/categories?user_id=eq.${uid}`, { method: 'DELETE' });
    await sb(`/rest/v1/start_points?user_id=eq.${uid}`, { method: 'DELETE' });
  }

  const call = (name) => (...args) => backend[name](...args);

  window.OmniStore = {
    ready: init(),
    newId,
    audioType,
    maxFileBytes: MAX_FILE_BYTES,
    getFile: call('getFile'),
    addCategory: call('addCategory'),
    updateCategory: call('updateCategory'),
    deleteCategory: call('deleteCategory'),
    addGroup: call('addGroup'),
    updateGroup: call('updateGroup'),
    deleteGroup: call('deleteGroup'),
    addClip: call('addClip'),
    deleteClip: call('deleteClip'),
    setStartPoint: call('setStartPoint'),
    updateClip: call('updateClip'),

    // Accountinformatie voor de interface
    cloudConfigured,
    loginMethods: config.loginMethods || ['email'],
    isCloud: () => backend === synced,
    user: () => (backend === synced ? currentUser : null),
    status,
    loginMessage: () => loginMessage,
    retryNow: () => flush(),
    localSummary,
    migrateLocal,
    skipMigration,

    // Inloggen met e-mail en wachtwoord. Nieuwe accounts maakt de beheerder aan in Supabase (aanmelden staat uit).
    async signInWithPassword(email, password) {
      try {
        const data = await authFetch('/token?grant_type=password', { email, password });
        saveSession(sessionFrom(data));
      } catch (err) {
        if (err.status === 429) throw new Error('Te veel inlogpogingen. Wacht even en probeer het later opnieuw.');
        if (err.status === 400 || err.status === 401) throw new Error('E-mailadres of wachtwoord klopt niet.');
        throw err;
      }
      window.location.reload();
    },
    // Stuurt een mail om een nieuw wachtwoord te kiezen. Of het adres bestaat, laat de app niet zien.
    async resetPassword(email) {
      try {
        await authFetch(`/recover?redirect_to=${encodeURIComponent(REDIRECT)}`, { email });
      } catch (err) {
        if (err.status === 429) throw new Error('Te veel pogingen. Wacht even en probeer het later opnieuw.');
        if (!err.status) throw err;
      }
    },
    async setNewPassword(password) {
      const token = await accessToken();
      const res = await fetch(`${SB_URL}/auth/v1/user`, {
        method: 'PUT',
        headers: { apikey: SB_KEY, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) throw new Error('Het wachtwoord kon niet worden opgeslagen. Probeer het opnieuw.');
      recoveryPending = false;
      window.location.reload();
    },
    // Alles wissen, online en in deze browser
    async wipeAll() {
      if (backend === synced) await wipeOnline();
      if (cache) await cache.destroy();
      await local.destroy();
    },
    async signOut() {
      if (session) {
        await fetch(`${SB_URL}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: SB_KEY, Authorization: `Bearer ${session.access_token}` },
        }).catch(() => {});
      }
      saveSession(null);
      // De kopie op deze computer weggooien, zodat een volgende gebruiker je bestanden niet ziet
      if (cache) await cache.destroy();
      window.location.reload();
    },
  };
})();
