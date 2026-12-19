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

const SUPPORTED = /\.(mp3|wav|ogg|oga|flac|m4a|aac)$/i;

// Categorieën bevatten fragmenten. Elk fragment heeft een eigen Audio-object en een eigen knop.
let nextCategoryId = 2;
const state = {
  activeId: 1,
  categories: [{ id: 1, name: 'Algemeen', clips: [] }],
};

/* ---------- Hulpfuncties ---------- */

function activeCategory() {
  return state.categories.find((c) => c.id === state.activeId);
}

function allClips() {
  return state.categories.flatMap((c) => c.clips);
}

function showMessage(text) {
  messageEl.textContent = text;
}

function isAudio(file) {
  return file.type.startsWith('audio/') || SUPPORTED.test(file.name);
}

function setPlayingState(clip, playing) {
  clip.button.classList.toggle('playing', playing);
  clip.button.setAttribute('aria-pressed', String(playing));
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
      render();
    });
    li.appendChild(btn);
    categoriesEl.appendChild(li);
  });
}

function renderPads() {
  const cat = activeCategory();
  padsEl.innerHTML = '';
  cat.clips.forEach((clip) => padsEl.appendChild(clip.button));
  categoryTitle.textContent = cat.name;
  emptyText.hidden = cat.clips.length > 0;
}

function render() {
  renderCategories();
  renderPads();
}

/* ---------- Categorieën ---------- */

addCategoryBtn.addEventListener('click', () => {
  const name = window.prompt('Naam van de nieuwe categorie:');
  if (!name || !name.trim()) return;
  const cat = { id: nextCategoryId++, name: name.trim(), clips: [] };
  state.categories.push(cat);
  state.activeId = cat.id;
  render();
});

/* ---------- Fragmenten toevoegen ---------- */

function createClip(file) {
  const url = URL.createObjectURL(file);
  const audio = new Audio(url);
  audio.preload = 'auto';
  audio.volume = Number(volumeEl.value);

  const name = file.name.replace(/\.[^.]+$/, '');
  const button = document.createElement('button');
  button.className = 'pad';
  button.textContent = name;
  button.setAttribute('aria-pressed', 'false');

  const clip = { name, url, audio, button };

  button.addEventListener('click', () => toggleClip(clip));
  audio.addEventListener('play', () => setPlayingState(clip, true));
  audio.addEventListener('pause', () => setPlayingState(clip, false));
  audio.addEventListener('ended', () => setPlayingState(clip, false));
  audio.addEventListener('error', () => {
    setPlayingState(clip, false);
    showMessage(`Kan "${name}" niet afspelen. Mogelijk wordt het formaat niet ondersteund.`);
  });

  return clip;
}

function addFiles(fileList) {
  const cat = activeCategory();
  let skipped = 0;
  for (const file of fileList) {
    if (!isAudio(file)) {
      skipped++;
      continue;
    }
    cat.clips.push(createClip(file));
  }
  renderPads();
  showMessage(
    skipped ? `${skipped} bestand(en) overgeslagen: geen ondersteund audioformaat.` : ''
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
  if (!clip.audio.paused) {
    clip.audio.pause();
    clip.audio.currentTime = 0;
    return;
  }
  clip.audio.currentTime = 0;
  clip.audio.play().catch((err) => {
    showMessage(`Afspelen mislukt: ${err.message}`);
  });
}

function stopAll() {
  allClips().forEach((clip) => {
    clip.audio.pause();
    clip.audio.currentTime = 0;
  });
}

stopAllBtn.addEventListener('click', stopAll);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') stopAll();
});

clearCategoryBtn.addEventListener('click', () => {
  const cat = activeCategory();
  cat.clips.forEach((clip) => {
    clip.audio.pause();
    URL.revokeObjectURL(clip.url);
  });
  cat.clips = [];
  renderPads();
  showMessage('');
});

/* ---------- Volume (geldt voor alle fragmenten) ---------- */

volumeEl.addEventListener('input', () => {
  const level = Number(volumeEl.value);
  allClips().forEach((clip) => {
    clip.audio.volume = level;
  });
});

render();
