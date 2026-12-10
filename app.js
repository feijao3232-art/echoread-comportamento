const STORAGE_KEY = "echoread_behavior_pages_v1";
let ARTICLES = [];
let savedState = { completedIds: [], sentencesHeard: 0, quizHits: 0, theme: "light", fontSize: 20, srsDeck: [], studyDays: {} };
try {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) savedState = Object.assign(savedState, JSON.parse(raw));
} catch (e) {}

function persistState() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(savedState)); } catch (e) {}
}

let currentArticleId = "";
let activeFilter = "all";
let sentencesList = [];
let currentSentenceIdx = 0;
let isPlaying = false;
let blindMode = false;
let dictationMode = false;
let loopSentence = false;
let speechRate = 1.0;
let selectedVoiceURI = "";
let availableVoices = [];
let quizAnswers = {};
let activeHostTab = "github";
let srsReviewIdx = 0;
let srsFlipped = false;
let mediaRecorder = null;
let recordedChunks = [];
let recordedAudioUrl = null;
let isRecordingVoice = false;

const $ = (id) => document.getElementById(id);
const readerContainer = $("readerContainer");
const studioToast = $("studioToast");
let toastTimer = null;

function showToast(msg) {
  studioToast.textContent = msg;
  studioToast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => studioToast.classList.add("hidden"), 2600);
}

function copyTextSafe(text, okMsg) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast(okMsg)).catch(() => fallbackCopy(text, okMsg));
  } else fallbackCopy(text, okMsg);
}

function fallbackCopy(text, okMsg) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); showToast(okMsg); } catch (e) {}
  document.body.removeChild(ta);
}

function downloadFileBlob(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getTodayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function recordTodayActivity(points = 1) {
  const key = getTodayKey();
  savedState.studyDays[key] = (savedState.studyDays[key] || 0) + points;
  persistState();
  renderConsistencyHeatmap();
}

function getCurrentArticle() {
  return ARTICLES.find(a => a.id === currentArticleId) || ARTICLES[0];
}

function loadVoices() {
  if (!("speechSynthesis" in window)) return;
  const all = window.speechSynthesis.getVoices();
  availableVoices = all.filter(v => /^en[-_]/i.test(v.lang));
  const sel = $("voiceSelect");
  sel.innerHTML = '<option value="">Voz Inglês (Auto)</option>';
  availableVoices.forEach(v => {
    const opt = document.createElement("option");
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    sel.appendChild(opt);
  });
}

function speakText(text, onEnd) {
  if (!("speechSynthesis" in window)) {
    showToast("Síntese de voz não suportada neste navegador.");
    return;
  }
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.rate = speechRate;
  const chosen = availableVoices.find(v => v.voiceURI === selectedVoiceURI) || availableVoices.find(v => /en-US/i.test(v.lang)) || availableVoices[0];
  if (chosen) u.voice = chosen;
  u.onend = () => { if (onEnd) onEnd(); };
  window.speechSynthesis.speak(u);
}

function stopPlayback() {
  isPlaying = false;
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  $("playPauseLabel").textContent = "Ouvir";
  document.querySelectorAll(".sentence-active").forEach(el => el.classList.remove("sentence-active"));
}

function playFromSentence(idx) {
  if (!sentencesList.length) return;
  currentSentenceIdx = Math.max(0, Math.min(idx, sentencesList.length - 1));
  isPlaying = true;
  $("playPauseLabel").textContent = "Pausar";
  highlightSentence(currentSentenceIdx);
  const sText = sentencesList[currentSentenceIdx];
  speakText(sText, () => {
    if (!isPlaying) return;
    savedState.sentencesHeard = (savedState.sentencesHeard || 0) + 1;
    persistState();
    updateStatsUI();
    if (loopSentence) {
      playFromSentence(currentSentenceIdx);
    } else if (currentSentenceIdx + 1 < sentencesList.length) {
      playFromSentence(currentSentenceIdx + 1);
    } else {
      stopPlayback();
      recordTodayActivity(1);
    }
  });
}

function highlightSentence(idx) {
  document.querySelectorAll(".sentence-block").forEach((el, i) => {
    el.classList.toggle("sentence-active", i === idx);
  });
  $("livePositionBadge").textContent = `Frase ${idx + 1} / ${Math.max(1, sentencesList.length)}`;
  const pct = sentencesList.length ? Math.round(((idx + 1) / sentencesList.length) * 100) : 0;
  $("readingProgressBar").style.width = `${pct}%`;
}

function renderArticle(article) {
  stopPlayback();
  currentArticleId = article.id;
  dictationMode = false;
  $("dictationBar").classList.add("hidden");
  $("dictationModeBtn").style.backgroundColor = "";
  $("dictationModeBtn").style.color = "";

  $("articleImage").src = article.image;
  $("articleCategory").textContent = article.category;
  $("articleLevel").textContent = `Nível ${article.level}`;
  $("articleTitle").textContent = article.title;
  $("articleSourceText").textContent = article.sourceName;
  const wordCount = article.paragraphs.join(" ").split(/\s+/).filter(Boolean).length;
  $("articleWordCount").textContent = `${wordCount} palavras`;
  $("articleSourceLink").href = article.sourceUrl || "#";

  const vocabSet = new Set((article.vocab || []).map(v => v.word.toLowerCase()));
  readerContainer.innerHTML = "";
  readerContainer.style.fontSize = `${savedState.fontSize || 20}px`;
  sentencesList = [];
  let sGlobalIdx = 0;

  article.paragraphs.forEach(pText => {
    const p = document.createElement("p");
    const sents = pText.match(/(?:[^.!?]|\.(?=\d))+[.!?]+["']?|(?:[^.!?]|\.(?=\d))+$/g) || [pText];
    sents.forEach(s => {
      const cleanS = s.trim();
      const idx = sGlobalIdx++;
      sentencesList.push(cleanS);
      const sSpan = document.createElement("span");
      sSpan.className = "sentence-block";
      sSpan.addEventListener("click", () => playFromSentence(idx));

      cleanS.split(/(\s+)/).forEach(part => {
        if (/^\s+$/.test(part)) {
          sSpan.appendChild(document.createTextNode(part));
        } else if (part) {
          const wSpan = document.createElement("span");
          const bare = part.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "").toLowerCase();
          wSpan.className = "word-token" + (vocabSet.has(bare) ? " word-vocab" : "");
          wSpan.textContent = part;
          wSpan.addEventListener("click", (e) => {
            if (dictationMode) return;
            e.stopPropagation();
            playFromSentence(idx);
          });
          sSpan.appendChild(wSpan);
        }
      });
      p.appendChild(sSpan);
      p.appendChild(document.createTextNode(" "));
    });
    readerContainer.appendChild(p);
  });

  currentSentenceIdx = 0;
  highlightSentence(0);
  renderVocab(article);
  renderQuiz(article);
  renderFeed();
  updateCompleteBtn();
  if (window.lucide) lucide.createIcons();
}

function renderFeed() {
  const list = $("newsFeedList");
  const filtered = ARTICLES.filter(a => activeFilter === "all" || a.type === activeFilter);
  $("feedCountBadge").textContent = `${filtered.length} ${filtered.length === 1 ? "texto" : "textos"}`;
  list.innerHTML = "";
  const map = { all: $("filterAllBtn"), habits: $("filterHabitsBtn"), mindset: $("filterMindsetBtn") };
  Object.entries(map).forEach(([k, b]) => {
    const act = activeFilter === k;
    b.style.backgroundColor = act ? "var(--bg-card)" : "transparent";
    b.style.color = act ? "var(--accent-text)" : "var(--text-muted)";
  });

  filtered.forEach(art => {
    const active = art.id === currentArticleId;
    const done = savedState.completedIds.includes(art.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "w-full text-left p-2.5 rounded-xl border transition flex items-center gap-3";
    btn.style.backgroundColor = active ? "var(--accent-soft)" : "var(--bg-subtle)";
    btn.style.borderColor = active ? "var(--accent)" : "var(--border-color)";
    btn.innerHTML = `
      <img src="${art.image}" alt="" class="w-14 h-10 rounded-lg object-cover shrink-0" />
      <div class="min-w-0 flex-1">
        <div class="text-[10px] font-bold uppercase tracking-wide text-muted truncate">${art.category}</div>
        <div class="text-xs font-bold leading-snug line-clamp-2">${done ? "✓ " : ""}${art.title}</div>
      </div>
    `;
    btn.addEventListener("click", () => renderArticle(art));
    list.appendChild(btn);
  });
}

function renderVocab(article) {
  const box = $("vocabList");
  box.innerHTML = "";
  if (!article.vocab || !article.vocab.length) {
    box.innerHTML = '<p class="text-xs text-muted">Texto personalizado. Clique em qualquer frase para ouvir.</p>';
    return;
  }
  article.vocab.forEach(item => {
    const wrap = document.createElement("div");
    wrap.className = "flex items-stretch gap-1.5";
    const card = document.createElement("button");
    card.type = "button";
    card.className = "flex-1 text-left p-2.5 rounded-xl surface-subtle hover:opacity-90 transition";
    card.innerHTML = `<div class="text-xs"><span class="font-bold" style="color: var(--accent-text);">${item.word}</span> → <span class="font-semibold">${item.pt}</span></div><p class="text-[11px] text-muted mt-0.5">${item.note}</p>`;
    card.addEventListener("click", () => speakText(item.word));

    const isSaved = (savedState.srsDeck || []).some(w => w.word.toLowerCase() === item.word.toLowerCase());
    const sBtn = document.createElement("button");
    sBtn.type = "button";
    sBtn.className = "px-2.5 rounded-xl text-[11px] font-bold border shrink-0 " + (isSaved ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "surface-subtle");
    sBtn.textContent = isSaved ? "✓ SRS" : "+ SRS";
    sBtn.addEventListener("click", () => saveWordToSrs(item, article.title));
    wrap.appendChild(card);
    wrap.appendChild(sBtn);
    box.appendChild(wrap);
  });
}

function renderQuiz(article) {
  const sec = $("quizSection");
  const cont = $("quizContainer");
  if (!article.quiz || !article.quiz.length) { sec.classList.add("hidden"); return; }
  sec.classList.remove("hidden");
  cont.innerHTML = "";
  if (!quizAnswers[article.id]) quizAnswers[article.id] = {};
  const ans = quizAnswers[article.id];
  let hits = 0;
  article.quiz.forEach((q, qIdx) => {
    if (ans[qIdx] === q.correct) hits++;
    const box = document.createElement("div");
    box.className = "p-4 rounded-xl surface-subtle space-y-2.5";
    box.innerHTML = `<p class="text-sm font-bold">${qIdx + 1}. ${q.question}</p>`;
    const grid = document.createElement("div");
    grid.className = "grid grid-cols-1 sm:grid-cols-2 gap-2";
    q.options.forEach((opt, oIdx) => {
      const b = document.createElement("button");
      b.type = "button";
      const answered = ans[qIdx] !== undefined;
      let cls = "surface-card hover:opacity-90";
      if (answered) {
        if (oIdx === q.correct) cls = "bg-emerald-500/20 border-emerald-500 font-bold";
        else if (ans[qIdx] === oIdx) cls = "bg-rose-500/20 border-rose-500";
        else cls = "surface-card opacity-55";
      }
      b.className = `text-left px-3 py-2 rounded-xl border text-xs transition ${cls}`;
      b.textContent = opt;
      b.addEventListener("click", () => {
        if (ans[qIdx] !== undefined) return;
        ans[qIdx] = oIdx;
        if (oIdx === q.correct) { savedState.quizHits = (savedState.quizHits || 0) + 1; persistState(); recordTodayActivity(1); }
        renderQuiz(article);
        updateStatsUI();
      });
      grid.appendChild(b);
    });
    box.appendChild(grid);
    cont.appendChild(box);
  });
  $("quizScorePill").textContent = `${hits} / ${article.quiz.length}`;
}

function updateStatsUI() {
  const done = ARTICLES.filter(a => savedState.completedIds.includes(a.id)).length;
  $("statArticlesDone").textContent = `${done}/${ARTICLES.length}`;
  $("statWordsHeard").textContent = savedState.sentencesHeard || 0;
  $("statQuizHits").textContent = savedState.quizHits || 0;
  $("streakBadge").textContent = `${Math.round((done / Math.max(1, ARTICLES.length)) * 100)}% concluído`;
  $("srsCountPill").textContent = String((savedState.srsDeck || []).length);
}

function updateCompleteBtn() {
  const done = savedState.completedIds.includes(currentArticleId);
  $("markCompleteLabel").textContent = done ? "Concluída ✓" : "Marcar como lida";
  $("markCompleteBtn").style.backgroundColor = done ? "var(--accent-soft)" : "";
  $("markCompleteBtn").style.color = done ? "var(--accent-text)" : "";
}

function renderConsistencyHeatmap() {
  const grid = $("consistencyGrid");
  grid.innerHTML = "";
  const today = new Date();
  let activeDays = 0;
  for (let i = 27; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const val = savedState.studyDays[key] || 0;
    if (val > 0) activeDays++;
    const cell = document.createElement("div");
    cell.className = "heat-cell" + (val >= 3 ? " heat-l3" : val === 2 ? " heat-l2" : val === 1 ? " heat-l1" : "") + (i === 0 ? " heat-today" : "");
    cell.title = `${key}: ${val} atividade(s)`;
    grid.appendChild(cell);
  }
  $("activeDaysLabel").textContent = `${activeDays} ${activeDays === 1 ? "dia ativo" : "dias ativos"}`;
}

function saveWordToSrs(item, srcTitle) {
  if (savedState.srsDeck.some(w => w.word.toLowerCase() === item.word.toLowerCase())) {
    showToast(`"${item.word}" já está no Caderno SRS.`);
    return;
  }
  savedState.srsDeck.push({ word: item.word, pt: item.pt, note: item.note || "", source: srcTitle || "", level: "Novo", reviews: 0 });
  persistState();
  updateStatsUI();
  renderVocab(getCurrentArticle());
  showToast(`"${item.word}" salva no Caderno SRS!`);
}

function updateDictationScore() {
  const inputs = readerContainer.querySelectorAll(".cloze-input");
  let ok = 0;
  inputs.forEach(i => { if (i.dataset.solved === "1") ok++; });
  $("dictationScoreBadge").textContent = `${ok} / ${inputs.length} corretas`;
  if (inputs.length && ok === inputs.length) { recordTodayActivity(1); showToast("Todas as palavras do ditado corretas!"); }
}

function applyDictationMode() {
  const art = getCurrentArticle();
  const targets = new Set((art.vocab || []).map(v => v.word.toLowerCase()));
  readerContainer.querySelectorAll(".word-token").forEach(span => {
    const clean = span.textContent.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "");
    if (dictationMode && targets.has(clean.toLowerCase())) {
      if (span.querySelector("input")) return;
      const orig = span.textContent;
      span.dataset.origText = orig;
      const prefix = orig.slice(0, orig.indexOf(clean));
      const suffix = orig.slice(orig.indexOf(clean) + clean.length);
      span.textContent = "";
      if (prefix) span.appendChild(document.createTextNode(prefix));
      const inp = document.createElement("input");
      inp.type = "text";
      inp.className = "cloze-input";
      inp.style.width = `${Math.max(clean.length + 2, 6)}ch`;
      inp.placeholder = clean[0] + "…";
      inp.dataset.answer = clean;
      inp.dataset.solved = "0";
      inp.addEventListener("click", e => e.stopPropagation());
      inp.addEventListener("input", () => {
        const v = inp.value.trim().toLowerCase();
        const a = inp.dataset.answer.toLowerCase();
        if (v === a) { inp.classList.remove("cloze-err"); inp.classList.add("cloze-ok"); inp.dataset.solved = "1"; }
        else { inp.classList.remove("cloze-ok"); inp.dataset.solved = "0"; inp.classList.toggle("cloze-err", v.length >= a.length); }
        updateDictationScore();
      });
      span.appendChild(inp);
      if (suffix) span.appendChild(document.createTextNode(suffix));
    } else if (!dictationMode && span.dataset.origText) {
      span.textContent = span.dataset.origText;
      delete span.dataset.origText;
    }
  });
  $("dictationBar").classList.toggle("hidden", !dictationMode);
  $("dictationModeBtn").style.backgroundColor = dictationMode ? "var(--accent-soft)" : "";
  $("dictationModeBtn").style.color = dictationMode ? "var(--accent-text)" : "";
  if (dictationMode) updateDictationScore();
}

function renderSrsModal() {
  const deck = savedState.srsDeck || [];
  const body = $("srsBody");
  body.innerHTML = "";
  if (!deck.length) {
    body.innerHTML = '<p class="text-xs text-muted text-center py-6">Seu Caderno SRS está vazio. Clique em "+ Adicionar 5 palavras deste texto" acima.</p>';
    return;
  }
  if (srsReviewIdx >= deck.length) srsReviewIdx = 0;
  const c = deck[srsReviewIdx];
  const box = document.createElement("div");
  box.className = "p-5 rounded-2xl surface-subtle text-center space-y-3";
  box.innerHTML = `
    <div class="flex justify-between text-[11px] font-bold text-muted"><span>Card ${srsReviewIdx + 1}/${deck.length}</span><span>${c.level} • ${c.reviews} rev.</span></div>
    <p class="font-editorial text-2xl font-bold" style="color: var(--accent-text);">${c.word}</p>
    ${srsFlipped ? `<p class="text-base font-bold">${c.pt}</p><p class="text-xs text-muted">${c.note}</p>` : '<p class="text-xs text-muted">Clique abaixo para revelar</p>'}
    <div class="flex justify-center gap-2">
      ${!srsFlipped ? '<button id="srsFlipBtn" type="button" class="px-4 py-2 rounded-xl text-xs font-bold text-white" style="background-color: var(--accent);">Revelar</button>' : '<button data-rate="Difícil" type="button" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-500/15 text-rose-700">Difícil</button><button data-rate="Bom" type="button" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500/15 text-amber-800">Bom</button><button data-rate="Fácil" type="button" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/15 text-emerald-700">Fácil</button>'}
    </div>`;
  body.appendChild(box);
  const flip = box.querySelector("#srsFlipBtn");
  if (flip) flip.addEventListener("click", () => { srsFlipped = true; renderSrsModal(); });
  box.querySelectorAll("[data-rate]").forEach(btn => btn.addEventListener("click", () => {
    c.level = btn.dataset.rate; c.reviews++; srsFlipped = false; srsReviewIdx = (srsReviewIdx + 1) % deck.length;
    persistState(); recordTodayActivity(1); renderSrsModal();
  }));
}

const HOST_CONTENT = {
  github: {
    cmds: "Settings -> Pages -> Source: Deploy from a branch -> main / (root)",
    html: `<p class="text-xs text-muted">Este repositório já está pronto para <strong>GitHub Pages (R$ 0)</strong> sem precisar de build.</p><p class="text-xs">Ative em <strong>Settings → Pages → Source: Deploy from a branch → main / (root)</strong> para publicar em <code>https://feijao3232-art.github.io/echoread-comportamento/</code>.</p>`
  },
  cloudflare: {
    cmds: "npx wrangler pages deploy . --project-name=echoread-comportamento",
    html: `<p class="text-xs text-muted">Pronto para <strong>Cloudflare Pages (R$ 0)</strong> com <code>wrangler.toml</code> incluído.</p><p class="text-xs">No painel da Cloudflare: <strong>Workers &amp; Pages → Create → Pages → Connect to Git</strong> e selecione <code>feijao3232-art/echoread-comportamento</code> (Build command vazio, Output directory <code>.</code>).</p>`
  },
  pwa: {
    cmds: "python3 -m http.server 8080",
    html: `<p class="text-xs text-muted">Inclui <code>manifest.json</code> e <code>sw.js</code> para instalar no Android/PC e estudar offline.</p>`
  }
};

function renderHostModal() {
  ["github", "cloudflare", "pwa"].forEach(k => {
    const b = $(`hostTab${k[0].toUpperCase() + k.slice(1)}`);
    const act = activeHostTab === k;
    b.style.backgroundColor = act ? "var(--bg-card)" : "transparent";
    b.style.color = act ? "var(--accent-text)" : "var(--text-muted)";
  });
  $("hostModalContent").innerHTML = HOST_CONTENT[activeHostTab].html;
}

function bindEvents() {
  $("playPauseBtn").addEventListener("click", () => isPlaying ? stopPlayback() : playFromSentence(currentSentenceIdx));
  $("stopBtn").addEventListener("click", () => { stopPlayback(); currentSentenceIdx = 0; highlightSentence(0); });
  $("prevSentenceBtn").addEventListener("click", () => playFromSentence(Math.max(0, currentSentenceIdx - 1)));
  $("nextSentenceBtn").addEventListener("click", () => playFromSentence(Math.min(sentencesList.length - 1, currentSentenceIdx + 1)));
  $("rateSlider").addEventListener("input", e => { speechRate = parseFloat(e.target.value); $("rateLabel").textContent = `${speechRate.toFixed(2)}x`; });
  $("voiceSelect").addEventListener("change", e => { selectedVoiceURI = e.target.value; });
  $("blindModeBtn").addEventListener("click", () => {
    blindMode = !blindMode;
    readerContainer.classList.toggle("blind-mode", blindMode);
    $("blindModeBtn").style.backgroundColor = blindMode ? "var(--accent-soft)" : "";
  });
  $("dictationModeBtn").addEventListener("click", () => { dictationMode = !dictationMode; applyDictationMode(); });
  $("dictationRevealBtn").addEventListener("click", () => {
    readerContainer.querySelectorAll(".cloze-input").forEach(i => { i.value = i.dataset.answer; i.classList.add("cloze-ok"); i.dataset.solved = "1"; });
    updateDictationScore();
  });
  $("dictationResetBtn").addEventListener("click", () => {
    readerContainer.querySelectorAll(".cloze-input").forEach(i => { i.value = ""; i.classList.remove("cloze-ok", "cloze-err"); i.dataset.solved = "0"; });
    updateDictationScore();
  });
  $("loopSentenceBtn").addEventListener("click", () => {
    loopSentence = !loopSentence;
    $("loopSentenceBtn").style.backgroundColor = loopSentence ? "var(--accent-soft)" : "";
  });
  $("fontDecBtn").addEventListener("click", () => { savedState.fontSize = Math.max(15, (savedState.fontSize || 20) - 2); readerContainer.style.fontSize = `${savedState.fontSize}px`; persistState(); });
  $("fontIncBtn").addEventListener("click", () => { savedState.fontSize = Math.min(30, (savedState.fontSize || 20) + 2); readerContainer.style.fontSize = `${savedState.fontSize}px`; persistState(); });
  $("markCompleteBtn").addEventListener("click", () => {
    const idx = savedState.completedIds.indexOf(currentArticleId);
    if (idx >= 0) savedState.completedIds.splice(idx, 1);
    else { savedState.completedIds.push(currentArticleId); recordTodayActivity(2); }
    persistState(); updateCompleteBtn(); updateStatsUI(); renderFeed();
  });
  $("filterAllBtn").addEventListener("click", () => { activeFilter = "all"; renderFeed(); });
  $("filterHabitsBtn").addEventListener("click", () => { activeFilter = "habits"; renderFeed(); });
  $("filterMindsetBtn").addEventListener("click", () => { activeFilter = "mindset"; renderFeed(); });
  $("themeToggleBtn").addEventListener("click", () => {
    savedState.theme = savedState.theme === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", savedState.theme);
    persistState();
  });

  $("shadowingToggleBtn").addEventListener("click", () => $("shadowingPanel").classList.toggle("hidden"));
  $("recordVoiceBtn").addEventListener("click", async () => {
    if (isRecordingVoice && mediaRecorder) {
      mediaRecorder.stop(); isRecordingVoice = false; $("recordVoiceLabel").textContent = "Gravar Minha Voz";
      $("shadowingStatus").textContent = "Gravação pronta!"; return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordedChunks = [];
      mediaRecorder = new MediaRecorder(stream);
      mediaRecorder.ondataavailable = e => { if (e.data.size > 0) recordedChunks.push(e.data); };
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        if (recordedAudioUrl) URL.revokeObjectURL(recordedAudioUrl);
        recordedAudioUrl = URL.createObjectURL(new Blob(recordedChunks, { type: "audio/webm" }));
        $("shadowingAudio").src = recordedAudioUrl;
        $("playMyVoiceBtn").disabled = false;
        recordTodayActivity(1);
      };
      mediaRecorder.start(); isRecordingVoice = true; $("recordVoiceLabel").textContent = "Parar Gravação";
      $("shadowingStatus").textContent = "Gravando...";
    } catch (e) { $("shadowingStatus").textContent = "Microfone não autorizado."; }
  });
  $("playMyVoiceBtn").addEventListener("click", () => { if (recordedAudioUrl) { $("shadowingAudio").currentTime = 0; $("shadowingAudio").play(); } });
  $("playRefSentenceBtn").addEventListener("click", () => playFromSentence(currentSentenceIdx));

  $("openSrsModalBtn").addEventListener("click", () => { $("srsModal").classList.remove("hidden"); $("srsModal").classList.add("flex"); srsFlipped = false; renderSrsModal(); });
  $("closeSrsModalBtn").addEventListener("click", () => { $("srsModal").classList.add("hidden"); $("srsModal").classList.remove("flex"); });
  $("addAllCurrentVocabBtn").addEventListener("click", () => {
    const art = getCurrentArticle();
    (art.vocab || []).forEach(v => saveWordToSrs(v, art.title));
    renderSrsModal();
  });
  $("downloadAnkiCsvBtn").addEventListener("click", () => {
    if (!savedState.srsDeck.length) return showToast("Salve ao menos 1 palavra.");
    const rows = savedState.srsDeck.map(w => `"${w.word}","${w.pt} — ${w.note}"`).join("\n");
    downloadFileBlob("echoread_anki.csv", rows, "text/csv;charset=utf-8");
  });
  $("copyObsidianMdBtn").addEventListener("click", () => {
    const md = `# EchoRead (${getTodayKey()})\n\n` + (savedState.srsDeck || []).map(w => `- **${w.word}** → ${w.pt} *(${w.note})*`).join("\n");
    copyTextSafe(md, "Markdown copiado para Obsidian!");
  });

  $("openHostModalBtn").addEventListener("click", () => { $("hostModal").classList.remove("hidden"); $("hostModal").classList.add("flex"); renderHostModal(); });
  $("closeHostModalBtn").addEventListener("click", () => { $("hostModal").classList.add("hidden"); $("hostModal").classList.remove("flex"); });
  $("hostTabGithub").addEventListener("click", () => { activeHostTab = "github"; renderHostModal(); });
  $("hostTabCloudflare").addEventListener("click", () => { activeHostTab = "cloudflare"; renderHostModal(); });
  $("hostTabPwa").addEventListener("click", () => { activeHostTab = "pwa"; renderHostModal(); });
  $("copyHostCmdsBtn").addEventListener("click", () => copyTextSafe(HOST_CONTENT[activeHostTab].cmds, "Comandos copiados!"));

  $("openCustomModalBtn").addEventListener("click", () => { $("customModal").classList.remove("hidden"); $("customModal").classList.add("flex"); });
  $("closeCustomModalBtn").addEventListener("click", () => { $("customModal").classList.add("hidden"); $("customModal").classList.remove("flex"); });
  $("cancelCustomBtn").addEventListener("click", () => { $("customModal").classList.add("hidden"); $("customModal").classList.remove("flex"); });
  $("saveCustomBtn").addEventListener("click", () => {
    const title = $("customTitleInput").value.trim() || "Meu Texto em Inglês";
    const body = $("customBodyInput").value.trim();
    if (!body) return showToast("Cole algum texto em inglês primeiro.");
    const customArt = {
      id: "custom-" + Date.now(), type: "mindset", title, category: "Meu Texto", level: "Livre",
      sourceName: "Personalizado", sourceUrl: "#", image: ARTICLES[0].image,
      paragraphs: body.split(/\n+/).map(p => p.trim()).filter(Boolean), vocab: [], quiz: []
    };
    ARTICLES.unshift(customArt);
    $("customModal").classList.add("hidden"); $("customModal").classList.remove("flex");
    renderArticle(customArt);
  });

  $("exportJsonBtn").addEventListener("click", () => downloadFileBlob(`echoread_backup_${getTodayKey()}.json`, JSON.stringify(savedState, null, 2), "application/json"));
  $("importJsonInput").addEventListener("change", e => {
    const f = e.target.files && e.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { try { savedState = Object.assign(savedState, JSON.parse(r.result)); persistState(); updateStatsUI(); renderConsistencyHeatmap(); showToast("Backup restaurado!"); } catch (err) { showToast("JSON inválido."); } };
    r.readAsText(f);
  });
  $("quickObsidianBtn").addEventListener("click", () => {
    const a = getCurrentArticle();
    const md = `# ${a.title}\n\n- Fonte: [${a.sourceName}](${a.sourceUrl})\n\n## Vocabulário\n` + (a.vocab || []).map(v => `- **${v.word}** → ${v.pt}`).join("\n");
    copyTextSafe(md, "Resumo copiado para Obsidian!");
  });
}

async function init() {
  if (savedState.theme === "dark") document.documentElement.setAttribute("data-theme", "dark");
  loadVoices();
  if ("speechSynthesis" in window) window.speechSynthesis.onvoiceschanged = loadVoices;
  const res = await fetch("data/articles.json");
  ARTICLES = await res.json();
  bindEvents();
  updateStatsUI();
  renderConsistencyHeatmap();
  renderArticle(ARTICLES[0]);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}

init();
