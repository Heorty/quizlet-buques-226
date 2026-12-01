import { FIREBASE_CONFIG, isFirebaseConfigured } from './firebase-config.js';

const SDK_BASE = 'https://www.gstatic.com/firebasejs/11.0.2';
const LS_MATCH = 'q226_scores_match';
const LS_QUIZ = 'q226_scores_quiz';
const LS_PROGRESS_PREFIX = 'q226_progress_';
const LS_STATS_PREFIX = 'q226_stats_';
const LEADERBOARD_TTL_MS = 45000;

let firestorePromise = null;
const leaderboardCache = {
  match: { rows: null, ts: 0 },
  quiz: { rows: null, ts: 0 },
};

async function getDb() {
  if (!isFirebaseConfigured()) return null;
  if (!firestorePromise) {
    firestorePromise = (async () => {
      try {
        const [{ initializeApp }, fs] = await Promise.all([
          import(`${SDK_BASE}/firebase-app.js`),
          import(`${SDK_BASE}/firebase-firestore.js`),
        ]);
        const app = initializeApp(FIREBASE_CONFIG);
        const db = fs.getFirestore(app);
        return { db, fs };
      } catch (err) {
        console.warn('Firebase indisponible, repli localStorage :', err);
        return null;
      }
    })();
  }
  return firestorePromise;
}

function readLocalMap(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}');
  } catch {
    return {};
  }
}

function writeLocalMap(key, map) {
  localStorage.setItem(key, JSON.stringify(map));
}

function sortLeaderboardRows(mode, rows) {
  if (mode === 'quiz') {
    rows.sort((a, b) => (b.score - a.score) || (a.timeMs - b.timeMs));
  } else {
    rows.sort((a, b) => a.timeMs - b.timeMs);
  }
  return rows;
}

function upsertCachedScore(mode, entry) {
  const cached = leaderboardCache[mode];
  if (!cached || !Array.isArray(cached.rows)) return;
  const next = cached.rows.filter((r) => r.key !== entry.key);
  next.push(entry);
  sortLeaderboardRows(mode, next);
  cached.rows = next;
}

export async function saveMatchScore(user, timeMs) {
  const entry = {
    key: user.key,
    buque: user.buque,
    famss: user.famss,
    timeMs,
    updatedAt: Date.now(),
  };

  const ctx = await getDb();
  if (ctx) {
    const { db, fs } = ctx;
    const ref = fs.doc(db, 'scores_match', user.key);
    const snap = await fs.getDoc(ref);
    const prev = snap.exists() ? snap.data() : null;
    if (!prev || timeMs < prev.timeMs) {
      await fs.setDoc(ref, entry);
      upsertCachedScore('match', entry);
      return { saved: true, isNewBest: true, bestTimeMs: timeMs };
    }
    return { saved: false, isNewBest: false, bestTimeMs: prev.timeMs };
  }

  const map = readLocalMap(LS_MATCH);
  const prev = map[user.key];
  if (!prev || timeMs < prev.timeMs) {
    map[user.key] = entry;
    writeLocalMap(LS_MATCH, map);
    upsertCachedScore('match', entry);
    return { saved: true, isNewBest: true, bestTimeMs: timeMs };
  }
  return { saved: false, isNewBest: false, bestTimeMs: prev.timeMs };
}

function isBetterQuiz(next, prev) {
  if (!prev) return true;
  if (next.score !== prev.score) return next.score > prev.score;
  return next.timeMs < prev.timeMs;
}

export async function saveQuizScore(user, score, total, timeMs) {
  const entry = {
    key: user.key,
    buque: user.buque,
    famss: user.famss,
    score,
    total,
    timeMs,
    updatedAt: Date.now(),
  };

  const ctx = await getDb();
  if (ctx) {
    const { db, fs } = ctx;
    const ref = fs.doc(db, 'scores_quiz', user.key);
    const snap = await fs.getDoc(ref);
    const prev = snap.exists() ? snap.data() : null;
    if (isBetterQuiz(entry, prev)) {
      await fs.setDoc(ref, entry);
      upsertCachedScore('quiz', entry);
      return { saved: true, isNewBest: true };
    }
    return { saved: false, isNewBest: false };
  }

  const map = readLocalMap(LS_QUIZ);
  const prev = map[user.key];
  if (isBetterQuiz(entry, prev)) {
    map[user.key] = entry;
    writeLocalMap(LS_QUIZ, map);
    upsertCachedScore('quiz', entry);
    return { saved: true, isNewBest: true };
  }
  return { saved: false, isNewBest: false };
}

async function fetchSortedLeaderboard(mode, { force = false } = {}) {
  const cached = leaderboardCache[mode];
  const now = Date.now();
  if (!force && cached && Array.isArray(cached.rows) && now - cached.ts < LEADERBOARD_TTL_MS) {
    return cached.rows;
  }

  const col = mode === 'quiz' ? 'scores_quiz' : 'scores_match';
  const lsKey = mode === 'quiz' ? LS_QUIZ : LS_MATCH;
  let rows = [];

  const ctx = await getDb();
  if (ctx) {
    const { db, fs } = ctx;
    const snap = await fs.getDocs(fs.collection(db, col));
    rows = snap.docs.map((d) => ({ key: d.id, ...d.data() }));
  } else {
    rows = Object.values(readLocalMap(lsKey));
  }

  sortLeaderboardRows(mode, rows);
  leaderboardCache[mode] = { rows, ts: now };
  return rows;
}

export async function getLeaderboard(mode, opts = {}) {
  const rows = await fetchSortedLeaderboard(mode, opts);
  return rows.slice(0, 50);
}

export async function getLeaderboardAround(mode, userKey) {
  const rows = await fetchSortedLeaderboard(mode);
  const idx = rows.findIndex((r) => r.key === userKey);
  if (idx === -1) {
    return { rank: null, total: rows.length, entries: [] };
  }

  return {
    rank: idx + 1,
    total: rows.length,
    entries: rows.map((r, i) => ({
      ...r,
      rank: i + 1,
      isMe: r.key === userKey,
    })),
  };
}

export async function getUserTopOneStatus(userKey) {
  if (!userKey) return { match: false, quiz: false, any: false };
  try {
    const [matchRows, quizRows] = await Promise.all([
      fetchSortedLeaderboard('match'),
      fetchSortedLeaderboard('quiz'),
    ]);
    const match = Boolean(matchRows[0] && matchRows[0].key === userKey);
    const quiz = Boolean(quizRows[0] && quizRows[0].key === userKey);
    return { match, quiz, any: match || quiz };
  } catch {
    return { match: false, quiz: false, any: false };
  }
}

export async function loadProgress(user) {
  const lsKey = `${LS_PROGRESS_PREFIX}${user.key}`;
  let local = [];
  try {
    local = JSON.parse(localStorage.getItem(lsKey) || '[]');
  } catch {
    local = [];
  }

  const ctx = await getDb();
  if (!ctx) return local;

  try {
    const { db, fs } = ctx;
    const ref = fs.doc(db, 'progress', user.key);
    const snap = await fs.getDoc(ref);
    if (snap.exists() && Array.isArray(snap.data().mastered)) {
      const merged = Array.from(new Set([...local, ...snap.data().mastered]));
      localStorage.setItem(lsKey, JSON.stringify(merged));
      return merged;
    }
  } catch {
    // Fallback to local silently
  }
  return local;
}

export async function saveProgress(user, masteredIds, { remote = true } = {}) {
  const lsKey = `${LS_PROGRESS_PREFIX}${user.key}`;
  const clean = Array.from(new Set(masteredIds));
  localStorage.setItem(lsKey, JSON.stringify(clean));

  if (!remote || !user || !user.key) return;
  const ctx = await getDb();
  if (!ctx) return;

  try {
    const { db, fs } = ctx;
    await fs.setDoc(
      fs.doc(db, 'progress', user.key),
      {
        mastered: clean,
        updatedAt: Date.now(),
      },
      { merge: true }
    );
  } catch {
    // Ignore transient network errors
  }
}

export function createEmptyStats() {
  return {
    timeSpentMs: 0,
    cardsSwiped: 0,
    cardsMasteredActions: 0,
    currentCardStreak: 0,
    bestCardStreak: 0,
    matchGames: 0,
    matchAttempts: 0,
    matchCorrect: 0,
    matchTotalTimeMs: 0,
    matchBestMs: null,
    quizGames: 0,
    quizQuestions: 0,
    quizCorrect: 0,
    quizPerfects: 0,
    quizBestScore: null,
    quizBestTimeMs: null,
    unlockedEggs: [],
    updatedAt: 0,
  };
}

function normalizeStats(raw) {
  const base = createEmptyStats();
  if (!raw || typeof raw !== 'object') return base;
  for (const k of Object.keys(base)) {
    if (k === 'unlockedEggs') {
      base.unlockedEggs = Array.isArray(raw.unlockedEggs)
        ? Array.from(new Set(raw.unlockedEggs.filter((x) => typeof x === 'string' && x)))
        : [];
    } else if (k === 'matchBestMs' || k === 'quizBestScore' || k === 'quizBestTimeMs') {
      base[k] = typeof raw[k] === 'number' && Number.isFinite(raw[k]) ? raw[k] : null;
    } else if (typeof raw[k] === 'number' && Number.isFinite(raw[k]) && raw[k] >= 0) {
      base[k] = raw[k];
    }
  }
  return base;
}

function mergeStats(aRaw, bRaw) {
  const a = normalizeStats(aRaw);
  const b = normalizeStats(bRaw);
  const out = createEmptyStats();

  const maxFields = [
    'timeSpentMs',
    'cardsSwiped',
    'cardsMasteredActions',
    'bestCardStreak',
    'matchGames',
    'matchAttempts',
    'matchCorrect',
    'matchTotalTimeMs',
    'quizGames',
    'quizQuestions',
    'quizCorrect',
    'quizPerfects',
    'updatedAt',
  ];
  for (const f of maxFields) {
    out[f] = Math.max(a[f], b[f]);
  }
  out.currentCardStreak = b.updatedAt >= a.updatedAt ? b.currentCardStreak : a.currentCardStreak;
  out.unlockedEggs = Array.from(new Set([...a.unlockedEggs, ...b.unlockedEggs]));

  if (a.matchBestMs !== null && b.matchBestMs !== null) {
    out.matchBestMs = Math.min(a.matchBestMs, b.matchBestMs);
  } else {
    out.matchBestMs = a.matchBestMs ?? b.matchBestMs;
  }

  if (a.quizBestScore !== null && b.quizBestScore !== null) {
    if (a.quizBestScore > b.quizBestScore) {
      out.quizBestScore = a.quizBestScore;
      out.quizBestTimeMs = a.quizBestTimeMs;
    } else if (b.quizBestScore > a.quizBestScore) {
      out.quizBestScore = b.quizBestScore;
      out.quizBestTimeMs = b.quizBestTimeMs;
    } else {
      out.quizBestScore = a.quizBestScore;
      if (a.quizBestTimeMs !== null && b.quizBestTimeMs !== null) {
        out.quizBestTimeMs = Math.min(a.quizBestTimeMs, b.quizBestTimeMs);
      } else {
        out.quizBestTimeMs = a.quizBestTimeMs ?? b.quizBestTimeMs;
      }
    }
  } else if (a.quizBestScore !== null) {
    out.quizBestScore = a.quizBestScore;
    out.quizBestTimeMs = a.quizBestTimeMs;
  } else {
    out.quizBestScore = b.quizBestScore;
    out.quizBestTimeMs = b.quizBestTimeMs;
  }

  return out;
}

export async function loadStats(user) {
  const lsKey = `${LS_STATS_PREFIX}${user.key}`;
  let local = createEmptyStats();
  try {
    local = normalizeStats(JSON.parse(localStorage.getItem(lsKey) || 'null'));
  } catch {
    local = createEmptyStats();
  }

  // Hydrate best records from local score caches if present
  const localMatch = readLocalMap(LS_MATCH)[user.key];
  if (localMatch && typeof localMatch.timeMs === 'number') {
    local = mergeStats(local, { matchBestMs: localMatch.timeMs });
  }
  const localQuiz = readLocalMap(LS_QUIZ)[user.key];
  if (localQuiz && typeof localQuiz.score === 'number') {
    local = mergeStats(local, { quizBestScore: localQuiz.score, quizBestTimeMs: localQuiz.timeMs });
  }

  const ctx = await getDb();
  if (!ctx) return local;

  let merged = local;
  try {
    const { db, fs } = ctx;
    const [statsSnap, matchSnap, quizSnap] = await Promise.all([
      fs.getDoc(fs.doc(db, 'stats', user.key)),
      fs.getDoc(fs.doc(db, 'scores_match', user.key)),
      fs.getDoc(fs.doc(db, 'scores_quiz', user.key)),
    ]);

    if (statsSnap.exists()) {
      merged = mergeStats(merged, statsSnap.data());
    }
    if (matchSnap.exists() && typeof matchSnap.data().timeMs === 'number') {
      merged = mergeStats(merged, { matchBestMs: matchSnap.data().timeMs });
    }
    if (quizSnap.exists() && typeof quizSnap.data().score === 'number') {
      merged = mergeStats(merged, {
        quizBestScore: quizSnap.data().score,
        quizBestTimeMs: quizSnap.data().timeMs,
      });
    }
    localStorage.setItem(lsKey, JSON.stringify(merged));
  } catch {
    // Keep local stats silently if rules or network prevent reading stats
  }
  return merged;
}

export async function saveStats(user, stats, { remote = true } = {}) {
  if (!user || !user.key) return;
  const lsKey = `${LS_STATS_PREFIX}${user.key}`;
  const clean = { ...normalizeStats(stats), updatedAt: Date.now() };
  localStorage.setItem(lsKey, JSON.stringify(clean));

  if (!remote) return;
  const ctx = await getDb();
  if (!ctx) return;

  try {
    const { db, fs } = ctx;
    await fs.setDoc(fs.doc(db, 'stats', user.key), clean, { merge: true });
  } catch {
    // Ignore transient network or permission errors
  }
}
