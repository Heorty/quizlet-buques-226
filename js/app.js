import { escapeHtml, formatTime, loadOnscrits, slugify } from './data.js';
import {
  createEmptyStats,
  getLeaderboardAround,
  getUserTopOneStatus,
  loadProgress,
  loadStats,
  saveMatchScore,
  saveProgress,
  saveQuizScore,
  saveStats,
} from './firebase.js';
import { createFlashcardsView } from './flashcards.js';
import { createLeaderboardView } from './leaderboard.js';
import { createMatchView } from './match.js';
import { createQuizView } from './quiz.js';

const LS_USER = 'q226_user';
const LS_ONSCRIT_PROGRESS = 'q226_progress_onscrit';
const EASTER_CLICKS_TARGET = 13;
const IDLE_TIMEOUT_MS = 60000;
const PROGRESS_DEBOUNCE_MS = 3000;
const REMOTE_SYNC_INTERVAL_MS = 180000;

const RARITY_LABELS = {
  common: 'Commun',
  rare: 'Rare',
  epic: 'Épique',
  legendary: 'Légendaire',
  secret: 'Secret',
};

const ACHIEVEMENTS = [
  {
    id: 'cards_50',
    title: 'Gadzart de rang 3',
    desc: 'Connaître 50% des cartes',
    rarity: 'common',
    progress: (ctx) => Math.min(100, Math.round((ctx.completionPct / 50) * 100)),
    check: (ctx) => ctx.completionPct >= 50,
  },
  {
    id: 'cards_75',
    title: 'Gadzart de rang 2',
    desc: 'Connaître 75% des cartes',
    rarity: 'rare',
    progress: (ctx) => Math.min(100, Math.round((ctx.completionPct / 75) * 100)),
    check: (ctx) => ctx.completionPct >= 75,
  },
  {
    id: 'cards_100',
    title: 'Gadzart de rang 1',
    desc: 'Connaître 100% des cartes',
    rarity: 'legendary',
    progress: (ctx) => Math.min(100, ctx.completionPct),
    check: (ctx) => ctx.completionPct >= 100 && ctx.totalCards > 0,
  },
  {
    id: 'match_sub10',
    title: 'Rapide comme Razmo 60',
    desc: 'Sub 10s au Match',
    rarity: 'rare',
    progress: (ctx) =>
      ctx.stats.matchBestMs === null
        ? 0
        : ctx.stats.matchBestMs < 10000
          ? 100
          : Math.min(99, Math.round((10000 / ctx.stats.matchBestMs) * 100)),
    check: (ctx) => ctx.stats.matchBestMs !== null && ctx.stats.matchBestMs < 10000,
  },
  {
    id: 'match_sub5',
    title: 'Rapide comme Rapido 60',
    desc: 'Sub 5s au Match',
    rarity: 'legendary',
    progress: (ctx) =>
      ctx.stats.matchBestMs === null
        ? 0
        : ctx.stats.matchBestMs < 5000
          ? 100
          : Math.min(99, Math.round((5000 / ctx.stats.matchBestMs) * 100)),
    check: (ctx) => ctx.stats.matchBestMs !== null && ctx.stats.matchBestMs < 5000,
  },
  {
    id: 'games_100',
    title: 'HM Quizlet',
    desc: '100 parties jouées',
    rarity: 'rare',
    progress: (ctx) => Math.min(100, Math.round((ctx.totalGames / 100) * 100)),
    check: (ctx) => ctx.totalGames >= 100,
  },
  {
    id: 'games_500',
    title: "Va t'usiner la zapointe",
    desc: '500 parties jouées',
    rarity: 'epic',
    progress: (ctx) => Math.min(100, Math.round((ctx.totalGames / 500) * 100)),
    check: (ctx) => ctx.totalGames >= 500,
  },
  {
    id: 'games_1000',
    title: "Autiste de Prom'ss",
    desc: '1000 parties jouées',
    rarity: 'legendary',
    progress: (ctx) => Math.min(100, Math.round((ctx.totalGames / 1000) * 100)),
    check: (ctx) => ctx.totalGames >= 1000,
  },
  {
    id: 'egg_onscrit',
    title: 'Mode .onscrit 2.26',
    desc: "13 clics sur le logo Amtrad's",
    rarity: 'secret',
    hidden: true,
    check: (ctx) => ctx.eggs.has('egg_onscrit'),
  },
  {
    id: 'egg_self_miss',
    title: "zaser'ssem'ss...",
    desc: 'Se tromper sur sa propre tête',
    rarity: 'secret',
    hidden: true,
    check: (ctx) => ctx.eggs.has('egg_self_miss'),
  },
];

let items = [];
let user = readStoredUser();
let mastered = new Set();
let stats = createEmptyStats();
let knownAchievements = new Set();
let topOne = { match: false, quiz: false, any: false };
let swipeSaveCounter = 0;
let progressDirty = false;
let statsDirty = false;
let progressDebounceTimer = null;
let lastActivityAt = Date.now();
let activeSince = document.visibilityState === 'visible' ? Date.now() : null;
let onscritMode = false;
let onscritMastered = loadOnscritProgress();
let logoClicks = 0;
let logoResetTimer = null;
let toastTimer = null;
let activeTab = 'flashcards';
let pendingSubmission = null;
let viewInitialized = false;

const brandLogo = document.querySelector('#brand-logo');
const brandTitle = document.querySelector('#brand-title');
const easterExit = document.querySelector('#easter-exit');
const toastEl = document.querySelector('#toast');
const authBtn = document.querySelector('#auth-btn');
const authModal = document.querySelector('#auth-modal');
const authCard = document.querySelector('#auth-card');
const authModalTitle = document.querySelector('#auth-modal-title');
const authGateLogo = document.querySelector('#auth-gate-logo');
const profilePanel = document.querySelector('#profile-panel');
const profileStatsEl = document.querySelector('#profile-stats');
const profileEditToggle = document.querySelector('#profile-edit-toggle');
const profileLogout = document.querySelector('#profile-logout');
const authForm = document.querySelector('#auth-form');
const authBuque = document.querySelector('#auth-buque');
const authFamss = document.querySelector('#auth-famss');
const authError = document.querySelector('#auth-error');
const authLogout = document.querySelector('#auth-logout');
const authClose = document.querySelector('#auth-close');

const navTabs = document.querySelectorAll('.nav-tab');
const views = {
  flashcards: document.querySelector('#view-flashcards'),
  match: document.querySelector('#view-match'),
  quiz: document.querySelector('#view-quiz'),
  leaderboard: document.querySelector('#view-leaderboard'),
};

function readStoredUser() {
  try {
    const parsed = JSON.parse(localStorage.getItem(LS_USER) || 'null');
    if (parsed && parsed.buque && parsed.famss && parsed.key) return parsed;
  } catch {
    // ignore
  }
  return null;
}

function makeUserKey(buque, famss) {
  return `${slugify(buque)}__${slugify(famss)}`;
}

function renderAuthButton() {
  if (user) {
    authBtn.textContent = `${topOne.any ? '👑 ' : ''}${user.buque} · ${user.famss}`;
    authBtn.classList.add('is-logged');
  } else {
    authBtn.textContent = 'Connexion';
    authBtn.classList.remove('is-logged');
  }
}

function getAchievementContext() {
  const playableCards = items.filter((x) => x.photo && (x.buque || x.famss));
  const totalCards = playableCards.length;
  const masteredCount = playableCards.filter((x) => mastered.has(x.id)).length;
  const completionPct = totalCards ? Math.round((masteredCount / totalCards) * 100) : 0;
  const totalGames = stats.matchGames + stats.quizGames;
  const eggs = new Set(stats.unlockedEggs || []);
  return { totalCards, masteredCount, completionPct, totalGames, stats, eggs };
}

function computeUnlockedAchievements() {
  const ctx = getAchievementContext();
  return new Set(ACHIEVEMENTS.filter((a) => a.check(ctx)).map((a) => a.id));
}

function syncKnownAchievements(announce = false) {
  const current = computeUnlockedAchievements();
  if (announce) {
    for (const ach of ACHIEVEMENTS) {
      if (current.has(ach.id) && !knownAchievements.has(ach.id)) {
        if (ach.id !== 'egg_self_miss') {
          showToast(`Succès débloqué : ${ach.title}`);
        }
        break;
      }
    }
  }
  knownAchievements = current;
}

function isCurrentUserCard(item) {
  if (!user || !item || !item.buque) return false;
  return slugify(item.buque) === slugify(user.buque);
}

function unlockEgg(eggId) {
  if (!user) return;
  const eggs = new Set(stats.unlockedEggs || []);
  if (eggs.has(eggId)) return;
  eggs.add(eggId);
  stats.unlockedEggs = Array.from(eggs);
  statsDirty = false;
  saveStats(user, stats, { remote: true });
  syncKnownAchievements(true);
}

function handleSelfMiss(item) {
  if (!isCurrentUserCard(item)) return;
  showToast("zaser'ssem'ss...");
  unlockEgg('egg_self_miss');
}

async function refreshTopOne() {
  if (!user) {
    topOne = { match: false, quiz: false, any: false };
    renderAuthButton();
    return;
  }
  topOne = await getUserTopOneStatus(user.key);
  renderAuthButton();
  if (!authModal.hidden && !profilePanel.hidden) {
    authModalTitle.textContent = `${topOne.any ? '👑 ' : ''}${user.buque} · ${user.famss}`;
  }
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec} s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h}h ${m} min` : `${h}h`;
}

function flushTimeSpent({ remote = false } = {}) {
  const now = Date.now();
  if (activeSince !== null && user) {
    const activeEnd = Math.min(now, lastActivityAt + IDLE_TIMEOUT_MS);
    const delta = Math.max(0, activeEnd - activeSince);
    if (delta > 0) {
      stats.timeSpentMs += delta;
      statsDirty = true;
    }
  }
  const isIdle = now - lastActivityAt >= IDLE_TIMEOUT_MS;
  activeSince = document.visibilityState === 'visible' && !isIdle ? now : null;
  if (user && (statsDirty || remote)) {
    saveStats(user, stats, { remote });
    if (remote) statsDirty = false;
  }
}

function flushAllRemote() {
  flushTimeSpent({ remote: false });
  if (!user) return;
  if (progressDirty) {
    clearTimeout(progressDebounceTimer);
    progressDebounceTimer = null;
    progressDirty = false;
    saveProgress(user, Array.from(mastered), { remote: true });
  }
  if (statsDirty) {
    statsDirty = false;
    saveStats(user, stats, { remote: true });
  }
}

function noteUserActivity() {
  const now = Date.now();
  lastActivityAt = now;
  if (activeSince === null && document.visibilityState === 'visible') {
    activeSince = now;
  }
}

function renderProfilePanel() {
  const ctx = getAchievementContext();
  const { totalCards, masteredCount, completionPct, totalGames } = ctx;
  const unlockedIds = computeUnlockedAchievements();
  const achPct = Math.round((unlockedIds.size / ACHIEVEMENTS.length) * 100);
  const cardRate = stats.cardsSwiped ? `${Math.round((stats.cardsMasteredActions / stats.cardsSwiped) * 100)}%` : '—';
  const matchRate = stats.matchAttempts ? `${Math.round((stats.matchCorrect / stats.matchAttempts) * 100)}%` : '—';
  const quizRate = stats.quizQuestions ? `${Math.round((stats.quizCorrect / stats.quizQuestions) * 100)}%` : '—';

  const matchAvg = stats.matchGames ? formatTime(stats.matchTotalTimeMs / stats.matchGames) : '—';
  const matchBest = stats.matchBestMs !== null ? formatTime(stats.matchBestMs) : '—';
  const quizBest =
    stats.quizBestScore !== null
      ? `${stats.quizBestScore}/10${stats.quizBestTimeMs !== null ? ` · ${formatTime(stats.quizBestTimeMs)}` : ''}`
      : '—';

  const achHtml = ACHIEVEMENTS.map((a) => {
    const unlocked = unlockedIds.has(a.id);
    const title = unlocked ? a.title : '???';
    const desc = unlocked || !a.hidden ? a.desc : 'Succès caché';
    const pct = unlocked ? 100 : a.progress ? a.progress(ctx) : null;
    const barHtml =
      pct !== null
        ? `<div class="ach-bar"><div class="ach-bar-fill" style="width: ${pct}%"></div></div>`
        : '';
    return `
      <div class="ach-card is-${a.rarity}${unlocked ? '' : ' is-locked'}">
        <div class="ach-top">
          <span class="ach-title">${escapeHtml(title)}</span>
          <span class="ach-rarity">${RARITY_LABELS[a.rarity]}</span>
        </div>
        <div class="ach-desc">${escapeHtml(desc)}</div>
        ${barHtml}
      </div>
    `;
  }).join('');

  profileStatsEl.innerHTML = `
    <div class="profile-kpis">
      <div class="profile-kpi">
        <div class="profile-kpi-val">${formatDuration(stats.timeSpentMs)}</div>
        <div class="profile-kpi-label">Temps passé</div>
      </div>
      <div class="profile-kpi">
        <div class="profile-kpi-val">${totalGames}</div>
        <div class="profile-kpi-label">Parties jouées</div>
      </div>
      <div class="profile-kpi">
        <div class="profile-kpi-val">${stats.cardsSwiped}</div>
        <div class="profile-kpi-label">Cartes swipées</div>
      </div>
    </div>
    <div class="profile-completion">
      <div class="profile-completion-head">
        <span>Complétion 226</span>
        <span>${masteredCount}/${totalCards} (${completionPct}%)</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill${completionPct === 100 ? ' is-complete' : ''}" style="width: ${completionPct}%"></div>
      </div>
    </div>
    <div class="profile-modes">
      <div class="profile-mode">
        <div class="profile-mode-head">
          <span class="profile-mode-name">Cartes</span>
          <span class="profile-mode-rate">${cardRate} acquis</span>
        </div>
        <div class="profile-mode-meta">Meilleure série : ${stats.bestCardStreak} · En cours : ${stats.currentCardStreak}</div>
      </div>
      <div class="profile-mode">
        <div class="profile-mode-head">
          <span class="profile-mode-name">Match</span>
          <span class="profile-mode-rate">${matchRate} réussite</span>
        </div>
        <div class="profile-mode-meta">${stats.matchGames} parties · Record : ${matchBest} · Moy. : ${matchAvg}</div>
      </div>
      <div class="profile-mode">
        <div class="profile-mode-head">
          <span class="profile-mode-name">Quiz</span>
          <span class="profile-mode-rate">${quizRate} réussite</span>
        </div>
        <div class="profile-mode-meta">${stats.quizGames} parties · 10/10 : ${stats.quizPerfects} · Record : ${quizBest}</div>
      </div>
    </div>
    <div class="ach-section">
      <div class="ach-head">
        <span>Succès</span>
        <span>${unlockedIds.size}/${ACHIEVEMENTS.length} (${achPct}%)</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill${achPct === 100 ? ' is-complete' : ''}" style="width: ${achPct}%"></div>
      </div>
      <div class="ach-grid">${achHtml}</div>
    </div>
  `;
}

function openAuthModal() {
  const isGate = !user;
  if (isGate) {
    matchView.stop();
    quizView.stop();
  } else {
    flushTimeSpent({ remote: false });
    renderProfilePanel();
  }

  authError.hidden = true;
  authBuque.value = user ? user.buque : '';
  authFamss.value = user ? user.famss : '';
  authModalTitle.textContent = user ? `${topOne.any ? '👑 ' : ''}${user.buque} · ${user.famss}` : 'Connexion';
  authCard.classList.toggle('is-profile', !isGate);
  authModal.classList.toggle('is-gate', isGate);
  authClose.hidden = isGate;
  authGateLogo.hidden = !isGate;
  profilePanel.hidden = isGate;
  authForm.hidden = !isGate;
  profileEditToggle.textContent = 'Modifier';
  authLogout.hidden = true;
  authModal.hidden = false;
  if (isGate) authBuque.focus();
}

function closeAuthModal() {
  if (!user) return;
  authCard.classList.remove('is-profile');
  authModal.classList.remove('is-gate');
  authModal.hidden = true;
  pendingSubmission = null;
}

const flashcardsView = createFlashcardsView(views.flashcards, {
  getItems: () => items,
  getMastered: () => (onscritMode ? onscritMastered : mastered),
  setMastered: (next) => {
    if (onscritMode) {
      onscritMastered = next;
      localStorage.setItem(LS_ONSCRIT_PROGRESS, JSON.stringify(Array.from(onscritMastered)));
      return;
    }
    mastered = next;
    if (user) {
      saveProgress(user, Array.from(mastered), { remote: false });
      progressDirty = true;
      clearTimeout(progressDebounceTimer);
      progressDebounceTimer = setTimeout(() => {
        if (!user || !progressDirty) return;
        progressDirty = false;
        saveProgress(user, Array.from(mastered), { remote: true });
      }, PROGRESS_DEBOUNCE_MS);
    } else {
      localStorage.setItem('q226_progress_anon', JSON.stringify(Array.from(mastered)));
    }
  },
  isActive: () => activeTab === 'flashcards' && authModal.hidden,
  isOnscritMode: () => onscritMode,
  onSwipe: (isMastered, item) => {
    stats.cardsSwiped += 1;
    if (isMastered) {
      stats.cardsMasteredActions += 1;
      stats.currentCardStreak += 1;
      if (stats.currentCardStreak > stats.bestCardStreak) {
        stats.bestCardStreak = stats.currentCardStreak;
      }
    } else {
      stats.currentCardStreak = 0;
      handleSelfMiss(item);
    }
    statsDirty = true;
    syncKnownAchievements(true);
    if (user) {
      swipeSaveCounter += 1;
      const syncRemote = swipeSaveCounter % 10 === 0;
      flushTimeSpent({ remote: syncRemote });
    }
  },
});

const matchView = createMatchView(views.match, {
  getItems: () => items,
  onGameFinish: (mode, payload) => submitScore(mode, payload),
  isOnscritMode: () => onscritMode,
  onWrongPair: (a, b) => {
    if (isCurrentUserCard(a) || isCurrentUserCard(b)) {
      handleSelfMiss(isCurrentUserCard(a) ? a : b);
    }
  },
});

const quizView = createQuizView(views.quiz, {
  getItems: () => items,
  onGameFinish: (mode, payload) => submitScore(mode, payload),
  isActive: () => activeTab === 'quiz' && authModal.hidden,
  isOnscritMode: () => onscritMode,
  onWrongAnswer: (target) => handleSelfMiss(target),
});

const leaderboardView = createLeaderboardView(views.leaderboard, {
  getUser: () => user,
});

async function saveAndGetStanding(mode, payload) {
  flushTimeSpent({ remote: false });
  if (mode === 'match') {
    stats.matchGames += 1;
    stats.matchAttempts += payload.attempts || 6;
    stats.matchCorrect += payload.correct || 6;
    stats.matchTotalTimeMs += payload.timeMs;
    stats.matchBestMs = stats.matchBestMs === null ? payload.timeMs : Math.min(stats.matchBestMs, payload.timeMs);
  } else {
    stats.quizGames += 1;
    stats.quizQuestions += payload.total;
    stats.quizCorrect += payload.score;
    if (payload.score === payload.total) {
      stats.quizPerfects += 1;
    }
    if (
      stats.quizBestScore === null ||
      payload.score > stats.quizBestScore ||
      (payload.score === stats.quizBestScore &&
        (stats.quizBestTimeMs === null || payload.timeMs < stats.quizBestTimeMs))
    ) {
      stats.quizBestScore = payload.score;
      stats.quizBestTimeMs = payload.timeMs;
    }
  }
  statsDirty = false;
  saveStats(user, stats, { remote: true });
  syncKnownAchievements(true);

  const res =
    mode === 'match'
      ? await saveMatchScore(user, payload.timeMs)
      : await saveQuizScore(user, payload.score, payload.total, payload.timeMs);

  let standing = null;
  try {
    standing = await getLeaderboardAround(mode, user.key);
  } catch {
    standing = null;
  }
  refreshTopOne();
  return { ...res, standing };
}

async function submitScore(mode, payload) {
  if (onscritMode) {
    return { saved: false, isNewBest: false, standing: null };
  }
  if (!user) {
    return new Promise((resolve) => {
      pendingSubmission = { mode, payload, resolve };
      openAuthModal();
    });
  }
  return saveAndGetStanding(mode, payload);
}

function showToast(message, durationMs = 2400) {
  clearTimeout(toastTimer);
  toastEl.textContent = message;
  toastEl.hidden = false;
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, durationMs);
}

function setOnscritMode(enabled) {
  onscritMode = enabled;
  brandTitle.hidden = enabled;
  easterExit.hidden = !enabled;
  showToast(enabled ? 'Mode .onscrit 2.26 activé !' : 'Mode normal rétabli');
  if (enabled) unlockEgg('egg_onscrit');

  if (!viewInitialized) return;
  if (activeTab === 'flashcards') flashcardsView.refresh(true);
  if (activeTab === 'match') matchView.start();
  if (activeTab === 'quiz') quizView.start();
}

function switchTab(nextTab) {
  if (!views[nextTab]) return;
  if (activeTab === 'match' && nextTab !== 'match') matchView.stop();
  if (activeTab === 'quiz' && nextTab !== 'quiz') quizView.stop();

  activeTab = nextTab;
  navTabs.forEach((btn) => {
    const selected = btn.dataset.tab === nextTab;
    btn.classList.toggle('is-active', selected);
    btn.setAttribute('aria-selected', String(selected));
  });

  Object.entries(views).forEach(([key, el]) => {
    const show = key === nextTab;
    el.hidden = !show;
    el.classList.toggle('is-active', show);
  });

  if (nextTab === 'flashcards') flashcardsView.refresh();
  if (nextTab === 'match') matchView.start();
  if (nextTab === 'quiz') quizView.start();
  if (nextTab === 'leaderboard') leaderboardView.refresh();

  if (window.location.hash !== `#${nextTab}`) {
    history.replaceState(null, '', `#${nextTab}`);
  }
}

navTabs.forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

brandLogo.addEventListener('click', () => {
  clearTimeout(logoResetTimer);
  logoClicks += 1;
  logoResetTimer = setTimeout(() => {
    logoClicks = 0;
  }, 5000);

  if (logoClicks >= EASTER_CLICKS_TARGET) {
    logoClicks = 0;
    clearTimeout(logoResetTimer);
    setOnscritMode(!onscritMode);
    return;
  }

  if (logoClicks >= 8) {
    const left = EASTER_CLICKS_TARGET - logoClicks;
    showToast(`Il reste ${left} clic${left > 1 ? 's' : ''}...`);
  } else if (logoClicks >= 3) {
    showToast('Continue de cliquer...');
  }
});

easterExit.addEventListener('click', () => setOnscritMode(false));

authBtn.addEventListener('click', openAuthModal);
authClose.addEventListener('click', closeAuthModal);
authModal.addEventListener('click', (e) => {
  if (e.target === authModal && user) closeAuthModal();
});

profileEditToggle.addEventListener('click', () => {
  const showForm = authForm.hidden;
  authForm.hidden = !showForm;
  profileEditToggle.textContent = showForm ? 'Masquer' : 'Modifier';
  if (showForm) authBuque.focus();
});

function handleLogout() {
  flushAllRemote();
  user = null;
  localStorage.removeItem(LS_USER);
  mastered = loadAnonProgress();
  stats = createEmptyStats();
  knownAchievements = new Set();
  topOne = { match: false, quiz: false, any: false };
  progressDirty = false;
  statsDirty = false;
  renderAuthButton();
  openAuthModal();
}

profileLogout.addEventListener('click', handleLogout);
authLogout.addEventListener('click', handleLogout);

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const buque = authBuque.value.trim();
  const famss = authFamss.value.trim();
  if (!buque || !famss) {
    authError.textContent = "Renseigne ta buque et ta fam'ss.";
    authError.hidden = false;
    return;
  }

  const key = makeUserKey(buque, famss);
  if (!key || key === '__') {
    authError.textContent = 'Identifiants invalides.';
    authError.hidden = false;
    return;
  }

  user = { buque, famss, key };
  localStorage.setItem(LS_USER, JSON.stringify(user));
  renderAuthButton();

  const [savedIds, loadedStats] = await Promise.all([loadProgress(user), loadStats(user)]);
  mastered = new Set([...mastered, ...savedIds]);
  stats = loadedStats;
  syncKnownAchievements(false);
  activeSince = document.visibilityState === 'visible' ? Date.now() : null;
  saveProgress(user, Array.from(mastered));
  saveStats(user, stats);
  refreshTopOne();

  const pending = pendingSubmission;
  pendingSubmission = null;
  authCard.classList.remove('is-profile');
  authModal.classList.remove('is-gate');
  authModal.hidden = true;

  if (pending) {
    const res = await saveAndGetStanding(pending.mode, pending.payload);
    pending.resolve(res);
  }

  if (!viewInitialized) {
    const hashTab = window.location.hash.replace('#', '');
    switchTab(views[hashTab] ? hashTab : 'flashcards');
    viewInitialized = true;
  } else {
    if (activeTab === 'flashcards') flashcardsView.refresh(true);
    if (activeTab === 'leaderboard') leaderboardView.refresh();
  }
});

function loadAnonProgress() {
  try {
    return new Set(JSON.parse(localStorage.getItem('q226_progress_anon') || '[]'));
  } catch {
    return new Set();
  }
}

function loadOnscritProgress() {
  try {
    return new Set(JSON.parse(localStorage.getItem(LS_ONSCRIT_PROGRESS) || '[]'));
  } catch {
    return new Set();
  }
}

async function init() {
  renderAuthButton();
  mastered = loadAnonProgress();

  try {
    items = await loadOnscrits();
  } catch (err) {
    views.flashcards.innerHTML = `<div class="empty-box">Erreur de chargement des données.</div>`;
    console.error(err);
    return;
  }

  if (user) {
    const [savedIds, loadedStats] = await Promise.all([loadProgress(user), loadStats(user)]);
    mastered = new Set([...mastered, ...savedIds]);
    stats = loadedStats;
    syncKnownAchievements(false);
    activeSince = document.visibilityState === 'visible' ? Date.now() : null;
    refreshTopOne();
    const hashTab = window.location.hash.replace('#', '');
    switchTab(views[hashTab] ? hashTab : 'flashcards');
    viewInitialized = true;
  } else {
    openAuthModal();
  }
}

setInterval(() => flushTimeSpent({ remote: false }), 30000);
setInterval(flushAllRemote, REMOTE_SYNC_INTERVAL_MS);

['pointerdown', 'keydown', 'touchstart', 'scroll'].forEach((evt) => {
  window.addEventListener(evt, noteUserActivity, { passive: true });
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushAllRemote();
  } else {
    lastActivityAt = Date.now();
    activeSince = lastActivityAt;
  }
});

window.addEventListener('pagehide', flushAllRemote);

init();
