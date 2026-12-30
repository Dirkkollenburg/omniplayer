const categoriesEl = document.getElementById('categories');
const addCategoryBtn = document.getElementById('addCategory');
const categoryTitle = document.getElementById('categoryTitle');
const addFilesBtn = document.getElementById('addFiles');
const clearCategoryBtn = document.getElementById('clearCategory');
const fileInput = document.getElementById('fileInput');
const dropzone = document.getElementById('dropzone');
const padsEl = document.getElementById('pads');
const emptyText = document.getElementById('emptyText');
const messageEl = document.getElementById('message');
const volumeEl = document.getElementById('volume');
const stopAllBtn = document.getElementById('stopAll');
const canvas = document.getElementById('visualizer');
const trashEl = document.getElementById('trash');

const SUPPORTED = /\.(mp3|wav|ogg|oga|flac|m4a|aac)$/i;

const ACTIVE_KEY = 'omniplayer-actieve-categorie';

// Categorieën bevatten fragmenten. Elk fragment heeft een eigen Audio-object en een eigen knop.
// Alles wordt bewaard via OmniStore (storage.js): in deze browser, of online als je bent ingelogd.
const state = {
  activeId: null,
  categories: [],
};

/* ---------- Geluidsgraph (Web Audio) ----------
   Alle fragmenten -> analyser (voor de visualisatie) -> master-volume -> speakers.
   Wordt pas aangemaakt bij het eerste fragment, omdat de browser dat pas toestaat na een klik. */
let audioCtx = null;
let analyser = null;
let masterGain = null;
let freqData = null;
let activeClip = null; // laatst gestarte fragment, wordt groot getoond

function ensureAudioGraph() {
  if (audioCtx) return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AudioCtx();
  analyser = audioCtx.createAnalyser();
  analyser.fftSize = 256;
  masterGain = audioCtx.createGain();
  masterGain.gain.value = Number(volumeEl.value);
  analyser.connect(masterGain);
  masterGain.connect(audioCtx.destination);
  freqData = new Uint8Array(analyser.frequencyBinCount);
}

/* ---------- Hulpfuncties ---------- */

function activeCategory() {
  return state.categories.find((c) => c.id === state.activeId) || state.categories[0];
}

// Opslaan gebeurt op de achtergrond; een fout wordt getoond, de knop blijft werken
function persist(promise, what) {
  return promise.catch((err) => {
    console.error('[Omniplayer] opslaan mislukt:', err);
    showMessage(`${what} is niet opgeslagen: ${err.message}`);
  });
}

function allClips() {
  return state.categories.flatMap((c) => c.clips);
}

function showMessage(text) {
  messageEl.textContent = text;
}

// Een oude Spotify-melding weghalen zodra er weer iets start; andere meldingen blijven staan
function clearSpotifyMessage() {
  if (messageEl.textContent.startsWith('Spotify:')) showMessage('');
}

function isAudio(file) {
  return file.type.startsWith('audio/') || SUPPORTED.test(file.name);
}

const isSpotify = (clip) => clip.kind === 'spotify';

function setPlayingState(clip, playing) {
  clip.button.classList.toggle('playing', playing);
  clip.button.setAttribute('aria-pressed', String(playing));
}

/* ---------- Fade in en fade out ----------
   Er speelt altijd maar één fragment tegelijk: een nieuw fragment maakt de andere eerst zachter.
   Elk fragment heeft een eigen gain-regelaar voor de fade. */
const FADE_OUT_S = 0.4;
const FADE_IN_S = 0.3;
const MIN_END_FADE_S = 1.5; // kortere geluiden (jingles) krijgen geen fade aan het einde

// Schakelaar "Auto fade": geldt ook voor Spotify (spotify.js leest autoFade). Uit = nergens een fade.
const AUTO_FADE_KEY = 'omniplayer-auto-fade';
const autoFadeBtn = document.getElementById('autoFade');
let autoFade = localStorage.getItem(AUTO_FADE_KEY) !== 'uit';
autoFadeBtn.setAttribute('aria-pressed', String(autoFade));
autoFadeBtn.addEventListener('click', () => {
  autoFade = !autoFade;
  localStorage.setItem(AUTO_FADE_KEY, autoFade ? 'aan' : 'uit');
  autoFadeBtn.setAttribute('aria-pressed', String(autoFade));
});

// Bijna afgelopen: de laatste FADE_OUT_S seconden zachter maken
function fadeAtEnd(clip) {
  const { duration, currentTime, paused } = clip.audio;
  if (!autoFade || clip.fading || clip.endFade || paused) return;
  if (!isFinite(duration) || duration < MIN_END_FADE_S) return;
  const left = duration - currentTime;
  if (left > FADE_OUT_S + 0.4) return; // timeupdate komt ongeveer elke kwartseconde
  clip.endFade = true;
  const now = audioCtx.currentTime;
  const g = clip.gain.gain;
  g.cancelScheduledValues(now);
  g.setValueAtTime(g.value, now);
  g.setValueAtTime(g.value, now + Math.max(0, left - FADE_OUT_S));
  g.linearRampToValueAtTime(0, now + left);
}

// Zachter maken en daarna stoppen; stopt niet als het fragment in de tussentijd weer start
function fadeOutClip(clip) {
  if (!autoFade || !clip.gain || !audioCtx) {
    clip.audio.pause();
    clip.audio.currentTime = 0;
    return;
  }
  const now = audioCtx.currentTime;
  const token = (clip.fadeToken = (clip.fadeToken || 0) + 1);
  clip.fading = true;
  setPlayingState(clip, false); // knop meteen als gestopt tonen, het geluid zakt nog even
  clip.gain.gain.cancelScheduledValues(now);
  clip.gain.gain.setValueAtTime(clip.gain.gain.value, now);
  clip.gain.gain.linearRampToValueAtTime(0, now + FADE_OUT_S);
  setTimeout(() => {
    if (clip.fadeToken !== token) return; // is in de tussentijd weer gestart
    clip.fading = false;
    clip.audio.pause();
    clip.audio.currentTime = 0;
    clip.gain.gain.cancelScheduledValues(audioCtx.currentTime);
    clip.gain.gain.setValueAtTime(1, audioCtx.currentTime);
  }, FADE_OUT_S * 1000);
}

// Stopt alle fragmenten behalve `except` (met een korte fade)
function stopLocalClips(except) {
  allClips().forEach((clip) => {
    if (clip === except || !clip.audio || clip.audio.paused || clip.fading) return;
    fadeOutClip(clip);
  });
}

/* ---------- Weergave ---------- */

function renderCategories() {
  categoriesEl.innerHTML = '';
  state.categories.forEach((cat) => {
    const isActive = cat.id === state.activeId;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.className = 'cat' + (isActive ? ' active' : '');
    btn.textContent = cat.name;
    btn.setAttribute('aria-current', String(isActive));
    btn.addEventListener('click', () => {
      state.activeId = cat.id;
      localStorage.setItem(ACTIVE_KEY, cat.id);
      render();
    });
    // Sleep een fragment op een categorie om het daarheen te verplaatsen
    btn.addEventListener('dragover', (e) => {
      if (!dragClip || dragClip.categoryId === cat.id) return;
      e.preventDefault();
      btn.classList.add('drop-target');
    });
    btn.addEventListener('dragleave', () => btn.classList.remove('drop-target'));
    btn.addEventListener('drop', (e) => {
      if (!dragClip || dragClip.categoryId === cat.id) return;
      e.preventDefault();
      btn.classList.remove('drop-target');
      moveToCategory(dragClip, cat);
    });
    li.appendChild(btn);
    categoriesEl.appendChild(li);
  });
}

/* ---------- Knoppen verslepen (volgorde binnen een categorie) ----------
   Muis: sleep een knop naar een andere knop. Toetsenbord: Alt + pijltjestoets. */
let dragClip = null;

function clearDropMarks() {
  document.querySelectorAll('.pad.drop-target, .group.drop-target').forEach((el) => el.classList.remove('drop-target'));
}

// Zet clip op de plek vóór of na target, en bewaar de nieuwe volgorde
function moveClip(clip, target, after) {
  const list = activeCategory().clips;
  const from = list.indexOf(clip);
  if (from < 0 || clip === target) return;
  list.splice(from, 1);
  let to = list.indexOf(target) + (after ? 1 : 0);
  list.splice(to, 0, clip);
  setGroup(clip, target.groupId || null); // op een knop in een groep gezet: de knop hoort bij die groep
  savePositions(activeCategory());
  renderPads();
}

// Zet een knop in een groep (of op null: losse knoppen) en bewaar dat
function setGroup(clip, groupId) {
  const next = groupId || null;
  if ((clip.groupId || null) === next) return;
  clip.groupId = next;
  persist(OmniStore.updateClip(clip.id, { groupId: next }), `"${clip.name}" in de groep zetten`);
}

function savePositions(cat) {
  cat.clips.forEach((c, i) => {
    if (c.position === i) return;
    c.position = i;
    persist(OmniStore.updateClip(c.id, { position: i }), `De volgorde van "${c.name}"`);
  });
}

// Zet een fragment in een andere categorie (onderaan)
function moveToCategory(clip, target) {
  const from = state.categories.find((c) => c.id === clip.categoryId);
  if (from) from.clips = from.clips.filter((c) => c !== clip);
  clip.categoryId = target.id;
  target.clips.push(clip);
  dragClip = null;
  persist(
    OmniStore.updateClip(clip.id, { categoryId: target.id, position: target.clips.length - 1 }),
    `"${clip.name}" verplaatsen`
  );
  if (from) savePositions(from);
  savePositions(target);
  render();
}

/* ---------- Prullenbak: een knop hierheen slepen om hem te verwijderen ---------- */

function showTrash(on) {
  trashEl.hidden = !on;
  if (!on) trashEl.classList.remove('over');
}

trashEl.addEventListener('dragover', (e) => {
  if (!dragClip) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  trashEl.classList.add('over');
});
trashEl.addEventListener('dragleave', () => trashEl.classList.remove('over'));
trashEl.addEventListener('drop', (e) => {
  if (!dragClip) return;
  e.preventDefault();
  const clip = dragClip;
  dragClip = null;
  clearDropMarks();
  showTrash(false); // dragend komt soms niet meer, omdat de knop dan al weg is
  if (deleteOneClip(clip)) showMessage(`"${clip.name}" is verwijderd.`);
});

function attachReorder(clip) {
  const btn = clip.button;
  const canDrop = (other) => other && other !== clip && other.categoryId === clip.categoryId;

  btn.draggable = true;
  btn.addEventListener('dragstart', (e) => {
    dragClip = clip;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', clip.id); // Firefox heeft dit nodig om te slepen
    btn.classList.add('dragging');
    showTrash(true);
  });
  btn.addEventListener('dragend', () => {
    dragClip = null;
    btn.classList.remove('dragging');
    clearDropMarks();
    showTrash(false);
  });
  btn.addEventListener('dragover', (e) => {
    if (!canDrop(dragClip)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    btn.classList.add('drop-target');
  });
  btn.addEventListener('dragleave', () => btn.classList.remove('drop-target'));
  btn.addEventListener('drop', (e) => {
    if (!canDrop(dragClip)) return;
    e.preventDefault();
    const r = btn.getBoundingClientRect();
    e.stopPropagation(); // niet ook de groep-handler laten draaien
    const moving = dragClip;
    clearDropMarks();
    moveClip(moving, clip, e.clientX > r.left + r.width / 2);
  });

  // Toetsenbord: Alt + pijl verplaatst de knop, focus blijft erop
  btn.addEventListener('keydown', (e) => {
    if (!e.altKey) return;
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    if (!back && !fwd) return;
    e.preventDefault();
    const list = activeCategory().clips;
    const i = list.indexOf(clip);
    const j = back ? i - 1 : i + 1;
    if (j < 0 || j >= list.length) return;
    moveClip(clip, list[j], fwd);
    clip.button.focus();
  });
}

function renderPads() {
  const cat = activeCategory();
  padsEl.innerHTML = '';
  if (!cat) return;
  const groups = cat.groups || [];
  if (!groups.length) {
    cat.clips.forEach((clip) => padsEl.appendChild(clip.button));
  } else {
    // Eerst de losse knoppen, daarna elke groep met zijn kop
    const known = new Set(groups.map((g) => g.id));
    padsEl.appendChild(buildGroupSection(null, cat.clips.filter((c) => !c.groupId || !known.has(c.groupId))));
    groups.forEach((g) => padsEl.appendChild(buildGroupSection(g, cat.clips.filter((c) => c.groupId === g.id))));
  }
  cat.clips.forEach(drawWave);
  categoryTitle.textContent = cat.name;
  emptyText.hidden = cat.clips.length > 0 || groups.length > 0;
}

/* ---------- Groepen binnen een categorie ----------
   Een groep is een kop met knoppen eronder. Knoppen slepen naar een groep zet ze erin. */

function buildGroupSection(group, clips) {
  const sec = document.createElement('section');
  sec.className = 'group';
  if (group) sec.dataset.groupId = group.id;

  const head = document.createElement('div');
  head.className = 'group-head';
  const title = document.createElement('h2');
  title.textContent = group ? group.name : 'Losse knoppen';
  head.appendChild(title);

  if (group && editMode) {
    const actions = document.createElement('div');
    actions.className = 'group-actions';
    const ren = document.createElement('button');
    ren.textContent = 'Hernoemen';
    ren.setAttribute('aria-label', `Groep "${group.name}" hernoemen`);
    ren.addEventListener('click', () => renameGroup(group));
    const del = document.createElement('button');
    del.className = 'danger';
    del.textContent = 'Verwijderen';
    del.setAttribute('aria-label', `Groep "${group.name}" verwijderen`);
    del.addEventListener('click', () => deleteGroup(group));
    actions.append(ren, del);
    head.appendChild(actions);
  }
  sec.appendChild(head);

  const grid = document.createElement('div');
  grid.className = 'group-pads';
  if (!clips.length) {
    const hint = document.createElement('p');
    hint.className = 'group-empty';
    hint.textContent = group ? 'Sleep knoppen hierheen.' : 'Geen losse knoppen.';
    grid.appendChild(hint);
  }
  clips.forEach((clip) => grid.appendChild(clip.button));
  sec.appendChild(grid);

  // Een knop op de groep (niet op een andere knop) laten vallen zet hem in die groep
  sec.addEventListener('dragover', (e) => {
    if (!dragClip) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    sec.classList.add('drop-target');
  });
  sec.addEventListener('dragleave', (e) => {
    if (!sec.contains(e.relatedTarget)) sec.classList.remove('drop-target');
  });
  sec.addEventListener('drop', (e) => {
    if (!dragClip) return;
    e.preventDefault();
    const clip = dragClip;
    dragClip = null;
    clearDropMarks();
    setGroup(clip, group ? group.id : null);
    renderPads();
  });
  return sec;
}

function newGroup() {
  const cat = activeCategory();
  if (!cat) return;
  const name = window.prompt('Naam van de nieuwe groep, bijvoorbeeld "Ronde 1":');
  if (!name || !name.trim()) return;
  const groups = cat.groups || [];
  const position = groups.reduce((max, g) => Math.max(max, g.position), -1) + 1;
  const group = { id: OmniStore.newId(), categoryId: cat.id, name: name.trim(), position };
  cat.groups = [...groups, group];
  renderPads();
  persist(OmniStore.addGroup(group), `De groep "${group.name}"`);
}

function renameGroup(group) {
  const name = window.prompt('Nieuwe naam van de groep:', group.name);
  if (!name || !name.trim() || name.trim() === group.name) return;
  group.name = name.trim();
  renderPads();
  persist(OmniStore.updateGroup(group.id, { name: group.name }), `De groepsnaam "${group.name}"`);
}

function deleteGroup(group) {
  const ok = window.confirm(
    `Groep "${group.name}" verwijderen? De knoppen blijven bewaard en komen bij de losse knoppen.`
  );
  if (!ok) return;
  const cat = activeCategory();
  if (cat) {
    cat.groups = (cat.groups || []).filter((g) => g !== group);
    cat.clips.forEach((c) => { if (c.groupId === group.id) c.groupId = null; });
  }
  renderPads();
  persist(OmniStore.deleteGroup(group.id), `Het verwijderen van de groep "${group.name}"`);
}

function render() {
  renderCategories();
  renderPads();
}

/* ---------- Categorieën ---------- */

addCategoryBtn.addEventListener('click', () => {
  const name = window.prompt('Naam van de nieuwe categorie:');
  if (!name || !name.trim()) return;
  const position = state.categories.reduce((max, c) => Math.max(max, c.position), -1) + 1;
  const cat = { id: OmniStore.newId(), name: name.trim(), position, clips: [], groups: [] };
  state.categories.push(cat);
  state.activeId = cat.id;
  localStorage.setItem(ACTIVE_KEY, cat.id);
  render();
  persist(OmniStore.addCategory({ id: cat.id, name: cat.name, position }), `Categorie "${cat.name}"`);
});

/* ---------- Fragmenten toevoegen ---------- */

// meta: { id, categoryId, name, position, type, size } zoals bewaard in de opslag
// Knop voor een Spotify-fragment: speelt 30 seconden via spotify.js, geen golfvorm
// Toont de lengte op de knop; tijdens het afspelen telt watchSpotify() hier af
function labelSpotifyPad(clip) {
  clip.timeEl.textContent = fmtLeft(clip.lengthSec);
  clip.button.setAttribute('aria-label', `${clip.name} (Spotify, ${clip.lengthSec} seconden)`);
}

function createSpotifyClip(meta) {
  const button = document.createElement('button');
  button.className = 'pad spotify-pad';
  button.setAttribute('aria-pressed', 'false');
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = meta.name;
  const tag = document.createElement('span');
  tag.className = 'pad-tag';
  tag.textContent = 'Spotify';
  const time = document.createElement('span');
  time.className = 'pad-time';
  button.append(tag, label, time);

  const clip = { ...meta, lengthSec: meta.lengthSec || 30, button, wave: null, audio: null, timeEl: time };
  labelSpotifyPad(clip);
  attachReorder(clip);
  button.addEventListener('click', () => {
    if (editMode) return openPadDialog(clip);
    if (window.OmniSpotify.playingId() === clip.trackId) {
      window.OmniSpotify.stop();
      return;
    }
    startSpotifyClip(clip);
  });
  return clip;
}

function startSpotifyClip(clip) {
  clearSpotifyMessage();
  if (!window.OmniSpotify.isConnected()) showMessage('Spotify: verbinden...');
  window.OmniSpotify.play(clip.trackId, clip.startSec, clip.name, clip.lengthSec, () => playNext(clip))
    .then(clearSpotifyMessage)
    .catch((err) => showMessage(`Spotify: ${err.message}`));
}

// Wordt aangeroepen vanuit het Spotify-paneel (spotify.js)
function addSpotifyPad({ trackId, name, startSec, lengthSec }) {
  const cat = activeCategory();
  if (!cat) return;
  const meta = {
    id: OmniStore.newId(),
    categoryId: cat.id,
    kind: 'spotify',
    trackId,
    startSec,
    lengthSec: lengthSec || 30,
    name,
    position: cat.clips.reduce((max, c) => Math.max(max, c.position), -1) + 1,
    type: '',
    size: 0,
  };
  cat.clips.push(createSpotifyClip(meta));
  renderPads();
  persist(OmniStore.addClip(meta, null), `Spotify-knop "${name}"`);
}

/* ---------- MP3's met wisselende samplerate ----------
   Sommige bewerkers plakken stukken met een andere samplerate aan elkaar (bijvoorbeeld 48000 Hz muziek met
   een stukje stilte op 44100 Hz). De browser stopt dan halverwege met een decodeerfout.
   Zo'n bestand wordt per stuk gedecodeerd en als één WAV afgespeeld. Het opgeslagen bestand verandert niet. */
const MP3_KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
const MP3_KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];

// Leest de kop van een MP3-frame (layer 3) op plek p, of null als daar geen frame begint
function mp3Frame(b, p) {
  if (p + 4 > b.length || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[p + 1] >> 3) & 3; // 3 = MPEG1, 2 = MPEG2, 0 = MPEG2.5
  const layer = (b[p + 1] >> 1) & 3; // 1 = layer 3
  const kbps = (version === 3 ? MP3_KBPS_V1 : MP3_KBPS_V2)[b[p + 2] >> 4];
  const rateIndex = (b[p + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || !kbps || rateIndex === 3) return null;
  const rate = [44100, 48000, 32000][rateIndex] / { 3: 1, 2: 2, 0: 4 }[version];
  const padding = (b[p + 2] >> 1) & 1;
  return {
    size: Math.floor(((version === 3 ? 144 : 72) * kbps * 1000) / rate) + padding,
    format: `${rate}/${b[p + 3] >> 6 === 3 ? 1 : 2}`, // samplerate en aantal kanalen
  };
}

// Beginplekken van stukken met een andere samplerate of ander aantal kanalen; normaal is dat er één
function mp3Parts(b) {
  let p = 0;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) { // ID3-blok overslaan
    p = 10 + ((b[6] << 21) | (b[7] << 14) | (b[8] << 7) | b[9]);
  } else if (!mp3Frame(b, 0)) return []; // geen MP3
  const parts = [];
  let format = null;
  while (p < b.length - 4) {
    const frame = mp3Frame(b, p);
    // Alleen een echt frame als er direct een volgend frame op volgt (of het bestand ophoudt)
    if (!frame || (p + frame.size < b.length - 4 && !mp3Frame(b, p + frame.size))) {
      p++;
      continue;
    }
    if (frame.format !== format) {
      parts.push(p);
      format = frame.format;
    }
    p += frame.size;
  }
  return parts;
}

// Decodeert elk stuk apart (de browser rekent alles om naar dezelfde samplerate) en plakt ze aan elkaar
async function joinMp3Parts(data, parts) {
  const decoded = await Promise.all(
    parts.map((start, i) => audioCtx.decodeAudioData(data.slice(start, parts[i + 1])))
  );
  const channels = Math.max(...decoded.map((d) => d.numberOfChannels));
  const length = decoded.reduce((sum, d) => sum + d.length, 0);
  const joined = audioCtx.createBuffer(channels, length, audioCtx.sampleRate);
  let at = 0;
  decoded.forEach((d) => {
    for (let c = 0; c < channels; c++) {
      joined.copyToChannel(d.getChannelData(Math.min(c, d.numberOfChannels - 1)), c, at);
    }
    at += d.length;
  });
  return joined;
}

// 16-bits WAV
function toWav(buffer) {
  const channels = buffer.numberOfChannels;
  const bytes = buffer.length * channels * 2;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at, str) => [...str].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + bytes, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, bytes, true);
  const data = [];
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
  let at = 44;
  for (let i = 0; i < buffer.length; i++) {
    for (let c = 0; c < channels; c++, at += 2) {
      view.setInt16(at, Math.max(-1, Math.min(1, data[c][i])) * 32767, true);
    }
  }
  return new Blob([view], { type: 'audio/wav' });
}

// Laat een fragment voortaan de herstelde versie spelen; speelt het al, dan pas zodra het stopt
function useRepairedAudio(clip, buffer) {
  const swap = () => {
    clip.audio.removeEventListener('pause', swap);
    clip.audio.removeEventListener('error', swap);
    URL.revokeObjectURL(clip.url);
    clip.url = URL.createObjectURL(toWav(buffer));
    clip.audio.src = clip.url;
  };
  if (clip.audio.paused) return swap();
  clip.audio.addEventListener('pause', swap);
  clip.audio.addEventListener('error', swap);
}

function createClip(file, meta) {
  ensureAudioGraph();

  const url = URL.createObjectURL(file);
  const audio = new Audio(url);
  audio.preload = 'auto';

  // Elk fragment gaat via de analyser, zodat de visualisatie het geluid ziet
  const source = audioCtx.createMediaElementSource(audio);
  const gain = audioCtx.createGain(); // per fragment, voor de fade
  source.connect(gain);
  gain.connect(analyser);

  const name = meta.name;
  const button = document.createElement('button');
  button.className = 'pad';
  button.setAttribute('aria-pressed', 'false');

  const wave = document.createElement('canvas');
  wave.className = 'wave';
  wave.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = name;
  button.append(wave, label);

  const clip = { ...meta, url, audio, source, gain, button, wave, peaks: null };
  attachReorder(clip);

  // Golfvorm berekenen op de achtergrond; het afspelen werkt ook zonder golfvorm
  file.arrayBuffer()
    .then(async (data) => {
      const parts = mp3Parts(new Uint8Array(data));
      if (parts.length < 2) return audioCtx.decodeAudioData(data);
      const joined = await joinMp3Parts(data, parts);
      useRepairedAudio(clip, joined);
      return joined;
    })
    .then((decoded) => {
      clip.peaks = computePeaks(decoded, WAVE_BARS);
      drawWave(clip);
    })
    .catch((err) => console.warn('[Omniplayer] golfvorm of herstel mislukt:', name, err));

  button.addEventListener('click', () => (editMode ? openPadDialog(clip) : toggleClip(clip)));
  audio.addEventListener('play', () => {
    activeClip = clip;
    setPlayingState(clip, true);
    clip.fading = false;
    clip.fadeToken = (clip.fadeToken || 0) + 1; // breekt een lopende fade-out af
    if (clip.gain && audioCtx) {
      const now = audioCtx.currentTime;
      clip.gain.gain.cancelScheduledValues(now);
      clip.endFade = false;
      clip.gain.gain.setValueAtTime(autoFade ? 0 : 1, now);
      if (autoFade) clip.gain.gain.linearRampToValueAtTime(1, now + FADE_IN_S);
    }
    stopLocalClips(clip);
    if (window.OmniSpotify) window.OmniSpotify.stop();
  });
  audio.addEventListener('timeupdate', () => fadeAtEnd(clip));
  // Teruggesprongen tijdens de fade aan het einde: weer op vol volume
  audio.addEventListener('seeking', () => {
    if (!clip.endFade || clip.fading || audio.paused) return;
    clip.endFade = false;
    gain.gain.cancelScheduledValues(audioCtx.currentTime);
    gain.gain.setValueAtTime(1, audioCtx.currentTime);
  });
  audio.addEventListener('pause', () => {
    setPlayingState(clip, false);
    drawWave(clip);
  });
  audio.addEventListener('ended', () => {
    setPlayingState(clip, false);
    drawWave(clip);
    if (!clip.fading) playNext(clip); // zakt hij al weg, dan is er al iets anders gestart
  });

  // Klik op de golfvorm (brede weergave) springt naar die plek
  wave.addEventListener('click', (e) => {
    e.stopPropagation();
    const duration = audio.duration;
    if (!isFinite(duration) || duration <= 0) return;
    const rect = wave.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    audio.currentTime = ratio * duration;
    if (audio.paused) {
      if (audioCtx.state === 'suspended') audioCtx.resume();
      audio.play().catch((err) => showMessage(`Afspelen mislukt: ${err.message}`));
    }
    drawWave(clip);
  });
  audio.addEventListener('error', () => {
    setPlayingState(clip, false);
    showMessage(`Kan "${name}" niet afspelen. Mogelijk wordt het formaat niet ondersteund.`);
  });

  return clip;
}

async function addFiles(fileList) {
  const cat = activeCategory();
  if (!cat) return;
  let skipped = 0;
  const tooBig = [];
  const saves = [];
  for (const file of fileList) {
    if (!isAudio(file)) {
      skipped++;
      continue;
    }
    // Online opslag accepteert bestanden tot 50 MB
    if (OmniStore.isCloud() && file.size > OmniStore.maxFileBytes) {
      tooBig.push(file.name);
      continue;
    }
    const meta = {
      id: OmniStore.newId(),
      categoryId: cat.id,
      name: file.name.replace(/\.[^.]+$/, ''),
      position: cat.clips.reduce((max, c) => Math.max(max, c.position), -1) + 1,
      type: OmniStore.audioType(file),
      size: file.size,
    };
    cat.clips.push(createClip(file, meta));
    saves.push(OmniStore.addClip(meta, file).then(() => true, (err) => {
      console.error('[Omniplayer] opslaan mislukt:', err);
      return err;
    }));
  }
  renderPads();
  let skippedText = skipped ? `${skipped} bestand(en) overgeslagen: geen ondersteund audioformaat. ` : '';
  if (tooBig.length) {
    const mb = Math.round(OmniStore.maxFileBytes / 1024 / 1024);
    skippedText += `Te groot voor online opslag (meer dan ${mb} MB): ${tooBig.join(', ')}. `;
  }
  if (!saves.length) return showMessage(skippedText);

  showMessage(`${skippedText}Opslaan...`);
  const results = await Promise.all(saves);
  const failed = results.filter((r) => r !== true);
  showMessage(
    failed.length
      ? `${skippedText}${failed.length} fragment(en) niet opgeslagen: ${failed[0].message}`
      : `${skippedText}${saves.length} fragment(en) opgeslagen.`
  );
}

addFilesBtn.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', () => {
  addFiles(fileInput.files);
  fileInput.value = '';
});

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('over');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('over'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('over');
  addFiles(e.dataTransfer.files);
});

// Voorkom dat de browser een bestand opent als je het naast de dropzone laat vallen
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

/* ---------- Afspelen per fragment ---------- */

function toggleClip(clip) {
  // Browsers starten audio pas na een klik; dit houdt de geluidsgraph wakker
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();

  if (!clip.audio.paused) {
    if (!clip.fading) return fadeOutClip(clip); // speelde nog; zakte hij al weg, dan opnieuw starten
    clip.audio.pause();
  }
  clearSpotifyMessage();
  clip.audio.currentTime = 0;
  clip.audio.play().catch((err) => {
    showMessage(`Afspelen mislukt: ${err.message}`);
  });
}

/* ---------- Automatisch doorlopen ----------
   Staat dit aan, dan start na afloop van een fragment het volgende in dezelfde groep
   (of tussen de losse knoppen). Na het laatste stopt het. Zelf stoppen start niets nieuws. */
const AUTO_NEXT_KEY = 'omniplayer-automatisch-doorlopen';
const autoNextBtn = document.getElementById('autoNext');
let autoNext = localStorage.getItem(AUTO_NEXT_KEY) === 'aan';
autoNextBtn.setAttribute('aria-pressed', String(autoNext));
autoNextBtn.addEventListener('click', () => {
  autoNext = !autoNext;
  localStorage.setItem(AUTO_NEXT_KEY, autoNext ? 'aan' : 'uit');
  autoNextBtn.setAttribute('aria-pressed', String(autoNext));
});

// Volgende fragment in de volgorde zoals op het scherm, of undefined na het laatste
function nextClip(clip) {
  const cat = state.categories.find((c) => c.id === clip.categoryId);
  if (!cat) return undefined;
  const known = new Set((cat.groups || []).map((g) => g.id));
  const groupOf = (c) => (known.has(c.groupId) ? c.groupId : null);
  const list = cat.clips.filter((c) => groupOf(c) === groupOf(clip));
  const i = list.indexOf(clip);
  return i < 0 ? undefined : list[i + 1];
}

function playNext(clip) {
  if (!autoNext) return;
  const next = nextClip(clip);
  if (!next) return;
  if (isSpotify(next)) startSpotifyClip(next);
  else toggleClip(next);
}

function stopAll() {
  stopLocalClips();
  if (window.OmniSpotify) window.OmniSpotify.stop();
}

stopAllBtn.addEventListener('click', stopAll);

/* ---------- Weergave: knoppen of brede golfvormen ---------- */

const viewToggle = document.getElementById('viewToggle');
viewToggle.addEventListener('click', () => {
  const on = !padsEl.classList.contains('waves-view');
  padsEl.classList.toggle('waves-view', on);
  viewToggle.setAttribute('aria-pressed', String(on));
  viewToggle.textContent = on ? 'Knoppen' : 'Golfvormen';
  allClips().forEach(drawWave);
});
document.addEventListener('keydown', (e) => {
  // Escape in het bewerkvenster sluit alleen het venster
  if (e.key === 'Escape' && !padDialog.open) stopAll();
});

/* ---------- Bewerken: knoppen hernoemen of verwijderen, categorieën beheren ---------- */

const editToggle = document.getElementById('editToggle');
const editBar = document.getElementById('editBar');
const renameCategoryBtn = document.getElementById('renameCategory');
const deleteCategoryBtn = document.getElementById('deleteCategory');
const padDialog = document.getElementById('padDialog');
const padNameEl = document.getElementById('padName');
const padLengthRow = document.getElementById('padLengthRow');
const padLengthEl = document.getElementById('padLength');
let editMode = false;
let dialogClip = null;

editToggle.addEventListener('click', () => {
  editMode = !editMode;
  editToggle.setAttribute('aria-pressed', String(editMode));
  editToggle.textContent = editMode ? 'Klaar' : 'Bewerken';
  editBar.hidden = !editMode;
  padsEl.classList.toggle('editing', editMode);
  renderPads(); // groepen tonen hun knoppen voor hernoemen en verwijderen
});

document.getElementById('addGroup').addEventListener('click', newGroup);

// Stopt fragmenten en geeft hun geheugen vrij
function releaseClips(clips) {
  clips.forEach((clip) => {
    if (clip.audio) clip.audio.pause();
    if (clip.source) clip.source.disconnect();
    if (clip.url) URL.revokeObjectURL(clip.url);
    if (activeClip === clip) activeClip = null;
  });
  if (clips.some((c) => isSpotify(c) && c.trackId === window.OmniSpotify.playingId())) {
    window.OmniSpotify.stop();
  }
}

function openPadDialog(clip) {
  dialogClip = clip;
  padNameEl.value = clip.name;
  padLengthRow.hidden = !isSpotify(clip);
  if (isSpotify(clip)) padLengthEl.value = String(clip.lengthSec);
  padDialog.returnValue = '';
  padDialog.showModal();
  padNameEl.select();
}

padDialog.addEventListener('close', () => {
  const clip = dialogClip;
  dialogClip = null;
  if (!clip) return;
  if (padDialog.returnValue === 'save') {
    renameClip(clip, padNameEl.value.trim());
    if (isSpotify(clip)) setClipLength(clip, Number(padLengthEl.value));
    clip.button.focus();
  } else if (padDialog.returnValue === 'delete') {
    if (deleteOneClip(clip)) editToggle.focus();
    else clip.button.focus();
  } else {
    clip.button.focus();
  }
});

function renameClip(clip, name) {
  if (!name || name === clip.name) return;
  clip.name = name;
  clip.button.querySelector('.label').textContent = name;
  if (isSpotify(clip)) labelSpotifyPad(clip);
  persist(OmniStore.updateClip(clip.id, { name }), `De nieuwe naam "${name}"`);
}

function setClipLength(clip, lengthSec) {
  if (!lengthSec || lengthSec === clip.lengthSec) return;
  clip.lengthSec = lengthSec;
  labelSpotifyPad(clip);
  persist(OmniStore.updateClip(clip.id, { lengthSec }), `De lengte van "${clip.name}"`);
}

function deleteOneClip(clip) {
  const ok = window.confirm(`"${clip.name}" verwijderen? Dit kan niet ongedaan worden gemaakt.`);
  if (!ok) return false;
  const cat = state.categories.find((c) => c.id === clip.categoryId);
  if (cat) cat.clips = cat.clips.filter((c) => c !== clip);
  releaseClips([clip]);
  renderPads();
  persist(OmniStore.deleteClip(clip), `Het verwijderen van "${clip.name}"`);
  return true;
}

renameCategoryBtn.addEventListener('click', () => {
  const cat = activeCategory();
  if (!cat) return;
  const name = window.prompt('Nieuwe naam van de categorie:', cat.name);
  if (!name || !name.trim() || name.trim() === cat.name) return;
  cat.name = name.trim();
  render();
  persist(OmniStore.updateCategory(cat.id, { name: cat.name }), `De categorienaam "${cat.name}"`);
});

deleteCategoryBtn.addEventListener('click', () => {
  const cat = activeCategory();
  if (!cat) return;
  const n = cat.clips.length;
  const ok = window.confirm(
    n
      ? `Categorie "${cat.name}" met ${n} fragment(en) verwijderen? Dit kan niet ongedaan worden gemaakt.`
      : `Categorie "${cat.name}" verwijderen?`
  );
  if (!ok) return;
  releaseClips(cat.clips);
  state.categories = state.categories.filter((c) => c !== cat);
  persist(OmniStore.deleteCategory(cat.id), `Het verwijderen van "${cat.name}"`);

  // Er moet altijd minstens één categorie zijn
  if (!state.categories.length) {
    const fresh = { id: OmniStore.newId(), name: 'Algemeen', position: 0 };
    state.categories.push({ ...fresh, clips: [], groups: [] });
    persist(OmniStore.addCategory(fresh), 'De categorie Algemeen');
  }
  state.activeId = state.categories[0].id;
  localStorage.setItem(ACTIVE_KEY, state.activeId);
  render();
  showMessage(`Categorie "${cat.name}" is verwijderd.`);
});

clearCategoryBtn.addEventListener('click', () => {
  const cat = activeCategory();
  if (!cat || !cat.clips.length) return;
  // Fragmenten worden ook uit de opslag verwijderd, dus eerst bevestigen
  const ok = window.confirm(
    `Alle ${cat.clips.length} fragment(en) in "${cat.name}" verwijderen? Dit kan niet ongedaan worden gemaakt.`
  );
  if (!ok) return;
  const removed = cat.clips;
  releaseClips(removed);
  cat.clips = [];
  renderPads();
  showMessage('');
  persist(Promise.all(removed.map((clip) => OmniStore.deleteClip(clip))), 'Het leegmaken');
});

/* ---------- Volume (geldt voor alle fragmenten) ---------- */

volumeEl.addEventListener('input', () => {
  if (masterGain) masterGain.gain.value = Number(volumeEl.value);
});

/* ---------- Golfvorm per fragment ----------
   Per fragment worden WAVE_BARS stukjes bepaald met hun maximale geluidsniveau.
   Stiltes (vrijwel nul) worden als vlakke lijn getekend. */
const WAVE_BARS = 160;
const SILENCE_LEVEL = 0.01; // ongeveer -40 dB

function computePeaks(buffer, count) {
  const len = buffer.length;
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  const block = Math.max(1, Math.floor(len / count));
  const peaks = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const start = i * block;
    const end = Math.min(len, start + block);
    let max = 0;
    for (const data of channels) {
      for (let j = start; j < end; j++) {
        const v = Math.abs(data[j]);
        if (v > max) max = v;
      }
    }
    peaks[i] = max;
  }
  return peaks;
}

function drawWave(clip) {
  if (!clip.wave) return; // Spotify-knoppen hebben geen golfvorm
  paintWave(clip.wave, clip, 'rgba(255, 255, 255, 0.6)');
}

// Tekent de golfvorm van een fragment op een willekeurig canvas
function paintWave(canvas, clip, barColor) {
  if (!clip || !clip.peaks) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return; // knop is nog niet zichtbaar

  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);

  const mid = h / 2;
  const n = clip.peaks.length;
  const barWidth = w / n;

  // Basislijn: laat zien waar het geluid stil is
  c.fillStyle = 'rgba(255, 255, 255, 0.3)';
  c.fillRect(0, mid, w, 1);

  c.fillStyle = barColor;
  for (let i = 0; i < n; i++) {
    const level = clip.peaks[i];
    if (level < SILENCE_LEVEL) continue;
    const barHeight = Math.max(2, level * h * 0.9);
    c.fillRect(i * barWidth, mid - barHeight / 2, Math.max(1, barWidth - 0.5), barHeight);
  }

  // Afspeelstreep: loopt over de golfvorm terwijl het fragment speelt.
  // Geel met een donkere rand, zodat hij ook op de lichte balkjes zichtbaar blijft.
  const duration = clip.audio.duration;
  const active = !clip.audio.paused || clip.audio.currentTime > 0;
  if (active && isFinite(duration) && duration > 0) {
    const x = Math.min(w - 3, Math.max(0, (clip.audio.currentTime / duration) * w));
    c.fillStyle = 'rgba(0, 0, 0, 0.7)';
    c.fillRect(x - 1, 0, 5, h);
    c.fillStyle = '#ffd166';
    c.fillRect(x, 0, 3, h);
  }
}

/* ---------- Geluidsvisualisatie ---------- */

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  canvas.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawVisualizer() {
  requestAnimationFrame(drawVisualizer);
  // Grote balk: golfvorm van het laatst gestarte fragment, met afspeelstreep
  paintWave(canvas, activeClip, '#f5a623');
  // Kleine golfvormen: de afspeelstreep moet mee lopen tot het einde, dus tekenen we die zolang het fragment speelt
  allClips().forEach((clip) => { if (clip.audio && !clip.audio.paused) drawWave(clip); });
}

window.addEventListener('resize', () => {
  resizeCanvas();
  allClips().forEach(drawWave);
});
resizeCanvas();
drawVisualizer();

/* ---------- Opgeslagen gegevens laden ---------- */

async function loadSaved() {
  showMessage('Opgeslagen fragmenten laden...');
  let data;
  try {
    data = await OmniStore.ready;
  } catch (err) {
    console.error('[Omniplayer] laden mislukt:', err);
    data = { categories: [], clips: [] };
    showMessage(`Opgeslagen gegevens konden niet worden geladen: ${err.message}`);
  }

  state.categories = data.categories
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ ...c, clips: [], groups: [] }));
  (data.groups || [])
    .slice()
    .sort((a, b) => a.position - b.position)
    .forEach((g) => {
      const cat = state.categories.find((c) => c.id === g.categoryId);
      if (cat) cat.groups.push({ ...g });
    });

  // Eerste keer: begin met de categorie Algemeen
  if (!state.categories.length) {
    const cat = { id: OmniStore.newId(), name: 'Algemeen', position: 0 };
    state.categories.push({ ...cat, clips: [], groups: [] });
    persist(OmniStore.addCategory(cat), 'De categorie Algemeen');
  }

  const savedActive = localStorage.getItem(ACTIVE_KEY);
  state.activeId = state.categories.some((c) => c.id === savedActive) ? savedActive : state.categories[0].id;
  render();

  const metas = data.clips.slice().sort((a, b) => a.position - b.position);
  const files = await Promise.all(
    metas.map((meta) => (meta.kind === 'spotify' ? Promise.resolve(null) : OmniStore.getFile(meta)).catch((err) => {
      console.error('[Omniplayer] bestand laden mislukt:', meta.name, err);
      return null;
    }))
  );
  let missing = 0;
  metas.forEach((meta, i) => {
    const cat = state.categories.find((c) => c.id === meta.categoryId);
    if (cat && meta.kind === 'spotify') {
      cat.clips.push(createSpotifyClip(meta));
      return;
    }
    if (!cat || !files[i]) {
      missing++;
      return;
    }
    cat.clips.push(createClip(files[i], meta));
  });
  renderPads();
  if (!messageEl.textContent.startsWith('Opgeslagen gegevens konden')) {
    showMessage(missing ? `${missing} fragment(en) konden niet worden geladen.` : '');
  }
}

// Spotify-knoppen oplichten zolang hun liedje speelt
function watchSpotify() {
  if (!window.OmniSpotify) return;
  window.OmniSpotify.onPlayingChange((trackId) => {
    if (trackId) clearSpotifyMessage();
    allClips().filter(isSpotify).forEach((clip) => setPlayingState(clip, clip.trackId === trackId));
  });
  // Resterende tijd op de knop van het fragment dat nu speelt
  window.OmniSpotify.onRemaining((trackId, left) => {
    allClips().filter(isSpotify).forEach((clip) => {
      if (clip.trackId !== trackId) return;
      clip.timeEl.textContent = left === null ? fmtLeft(clip.lengthSec) : `nog ${fmtLeft(left)}`;
    });
  });
}

function fmtLeft(sec) {
  const s = Math.ceil(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

render();
loadSaved();
window.addEventListener('load', watchSpotify);
