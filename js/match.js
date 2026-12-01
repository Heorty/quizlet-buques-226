import { escapeHtml, formatTime, onFastTap, shuffle } from './data.js';
import { centerMiniLeaderboard, renderMiniLeaderboard } from './leaderboard.js';

const PAIR_COUNT = 6;
const PENALTY_MS = 1000;

export function createMatchView(
  container,
  { getItems, onGameFinish, isOnscritMode = () => false, onWrongPair = () => {} }
) {
  let tiles = [];
  let selectedIdx = null;
  let matchedCount = 0;
  let attempts = 0;
  let penaltyMs = 0;
  let startTs = null;
  let timerId = null;
  let lastTimerText = '';
  let badPair = null;
  let penaltyTimer = null;
  let preparedRound = null;

  container.innerHTML = `
    <div class="bar">
      <div class="bar-right">
        <span class="timer" id="match-timer">0.00s</span>
        <span class="penalty-flash" id="match-penalty">+1s</span>
      </div>
      <button type="button" class="btn" id="match-restart" hidden>Relancer</button>
    </div>
    <div class="match-grid" id="match-grid"></div>
  `;

  const gridEl = container.querySelector('#match-grid');
  const timerEl = container.querySelector('#match-timer');
  const penaltyEl = container.querySelector('#match-penalty');
  const restartBtn = container.querySelector('#match-restart');

  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function clearBadPair() {
    if (!badPair) return;
    clearTimeout(badPair.timer);
    badPair.btns.forEach((b) => b.classList.remove('is-bad'));
    badPair = null;
  }

  function currentElapsedMs() {
    if (startTs === null) return penaltyMs;
    return performance.now() - startTs + penaltyMs;
  }

  function tick() {
    const txt = formatTime(currentElapsedMs());
    if (txt !== lastTimerText) {
      lastTimerText = txt;
      timerEl.textContent = txt;
    }
  }

  function startTimer() {
    lastTimerText = '0.00s';
    timerEl.textContent = '0.00s';
    startTs = performance.now();
    timerId = setInterval(tick, 50);
  }

  function buildRound(onscrit) {
    const pool = getItems().filter((x) => x.photo && (onscrit ? x.nom : x.buque));
    const chosen = shuffle(pool).slice(0, PAIR_COUNT);
    const rawTiles = [];
    chosen.forEach((item) => {
      const preload = new Image();
      preload.src = `./${item.photo}`;
      rawTiles.push({ id: item.id, kind: 'photo', item, matched: false });
      rawTiles.push({ id: item.id, kind: 'text', item, matched: false });
    });
    return { onscrit, tiles: shuffle(rawTiles) };
  }

  function prepareNextRound() {
    const onscrit = isOnscritMode();
    if (getItems().length === 0) return;
    preparedRound = buildRound(onscrit);
  }

  function showReady() {
    stopTimer();
    clearBadPair();
    clearTimeout(penaltyTimer);
    selectedIdx = null;
    matchedCount = 0;
    attempts = 0;
    penaltyMs = 0;
    startTs = null;
    timerEl.textContent = '0.00s';
    penaltyEl.classList.remove('is-visible');
    restartBtn.hidden = true;

    const onscrit = isOnscritMode();
    if (!preparedRound || preparedRound.onscrit !== onscrit) {
      prepareNextRound();
    }

    gridEl.className = '';
    gridEl.innerHTML = `
      <div class="result-card">
        <button type="button" class="btn btn-primary" id="match-launch">Lancer</button>
      </div>
    `;
    gridEl.querySelector('#match-launch').addEventListener('click', startNewGame);
  }

  function startNewGame() {
    stopTimer();
    clearBadPair();
    clearTimeout(penaltyTimer);
    selectedIdx = null;
    matchedCount = 0;
    attempts = 0;
    penaltyMs = 0;
    timerEl.textContent = '0.00s';
    penaltyEl.classList.remove('is-visible');
    restartBtn.hidden = false;

    const onscrit = isOnscritMode();
    const round =
      preparedRound && preparedRound.onscrit === onscrit ? preparedRound : buildRound(onscrit);
    preparedRound = null;
    tiles = round.tiles;

    gridEl.className = 'match-grid';
    gridEl.innerHTML = tiles
      .map((t, idx) => {
        if (t.kind === 'photo') {
          return `<button type="button" class="match-tile match-tile--photo" data-idx="${idx}"><img src="./${escapeHtml(t.item.photo)}" alt="" draggable="false"></button>`;
        }
        if (onscrit) {
          return `<button type="button" class="match-tile" data-idx="${idx}"><span class="match-tile-famss">.onscrit/.onscrite</span><span class="match-tile-buque">${escapeHtml(t.item.nom)}</span></button>`;
        }
        const famss = t.item.famss ? `<span class="match-tile-famss">${escapeHtml(t.item.famss)}</span>` : '';
        return `<button type="button" class="match-tile" data-idx="${idx}"><span class="match-tile-buque">${escapeHtml(t.item.buque)}</span>${famss}</button>`;
      })
      .join('');

    gridEl.querySelectorAll('.match-tile').forEach((btn) => {
      onFastTap(btn, () => onTileClick(Number(btn.dataset.idx)));
    });

    startTimer();
  }

  function onTileClick(idx) {
    const tile = tiles[idx];
    if (!tile || tile.matched) return;

    clearBadPair();
    const btn = gridEl.querySelector(`[data-idx="${idx}"]`);

    if (selectedIdx === null) {
      selectedIdx = idx;
      btn.classList.add('is-selected');
      return;
    }

    if (selectedIdx === idx) {
      selectedIdx = null;
      btn.classList.remove('is-selected');
      return;
    }

    const first = tiles[selectedIdx];
    const firstBtn = gridEl.querySelector(`[data-idx="${selectedIdx}"]`);

    // Clicking another tile of the same type just moves selection without penalty
    if (first.kind === tile.kind) {
      firstBtn.classList.remove('is-selected');
      selectedIdx = idx;
      btn.classList.add('is-selected');
      return;
    }

    attempts += 1;

    if (first.id === tile.id) {
      first.matched = true;
      tile.matched = true;
      firstBtn.classList.remove('is-selected');
      firstBtn.classList.add('is-ok');
      btn.classList.add('is-ok');
      selectedIdx = null;
      matchedCount += 1;

      setTimeout(() => {
        firstBtn.classList.add('is-matched');
        btn.classList.add('is-matched');
      }, 90);

      if (matchedCount === PAIR_COUNT) {
        const finalMs = Math.round(currentElapsedMs());
        stopTimer();
        timerEl.textContent = formatTime(finalMs);
        setTimeout(() => finishGame(finalMs), 150);
      }
    } else {
      penaltyMs += PENALTY_MS;
      if (!isOnscritMode()) {
        onWrongPair(first.item, tile.item);
      }
      firstBtn.classList.remove('is-selected');
      firstBtn.classList.add('is-bad');
      btn.classList.add('is-bad');
      penaltyEl.classList.add('is-visible');
      selectedIdx = null;

      clearTimeout(penaltyTimer);
      penaltyTimer = setTimeout(() => {
        penaltyEl.classList.remove('is-visible');
      }, 360);

      const timer = setTimeout(() => {
        firstBtn.classList.remove('is-bad');
        btn.classList.remove('is-bad');
        badPair = null;
      }, 280);
      badPair = { btns: [firstBtn, btn], timer };
    }
  }

  async function finishGame(finalMs) {
    clearBadPair();
    restartBtn.hidden = true;
    prepareNextRound();

    gridEl.className = '';
    gridEl.innerHTML = `
      <div class="result-card">
        <div class="result-score">${formatTime(finalMs)}</div>
        <div class="result-badge" id="match-badge" hidden>Record !</div>
        <div class="result-standing" id="match-standing" hidden></div>
        <button type="button" class="btn btn-primary" id="match-again">Relancer</button>
      </div>
    `;
    gridEl.querySelector('#match-again').addEventListener('click', startNewGame);

    const res = await onGameFinish('match', {
      timeMs: finalMs,
      attempts,
      correct: matchedCount,
    });
    if (res && res.isNewBest) {
      const badge = gridEl.querySelector('#match-badge');
      if (badge) badge.hidden = false;
    }
    if (res && res.standing) {
      const standingEl = gridEl.querySelector('#match-standing');
      const html = renderMiniLeaderboard(res.standing, 'match');
      if (standingEl && html) {
        standingEl.innerHTML = html;
        standingEl.hidden = false;
        centerMiniLeaderboard(standingEl);
      }
    }
  }

  restartBtn.addEventListener('click', startNewGame);

  return {
    start() {
      showReady();
    },
    stop() {
      stopTimer();
      clearBadPair();
    },
  };
}
