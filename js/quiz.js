import { escapeHtml, formatTime, onFastTap, shuffle } from './data.js';
import { centerMiniLeaderboard, renderMiniLeaderboard } from './leaderboard.js';

const TOTAL_QUESTIONS = 10;
const NEXT_QUESTION_DELAY_MS = 220;

export function createQuizView(
  container,
  { getItems, onGameFinish, isActive, isOnscritMode = () => false, onWrongAnswer = () => {} }
) {
  let questions = [];
  let qIndex = 0;
  let score = 0;
  let startTs = null;
  let timerId = null;
  let lastTimerText = '';
  let locked = false;
  let advanceTimer = null;
  let targetQueue = [];
  let preparedRound = null;

  container.innerHTML = `
    <div class="bar">
      <div class="bar-right">
        <span class="counter" id="quiz-progress">1 / ${TOTAL_QUESTIONS}</span>
        <span class="timer" id="quiz-timer">0.00s</span>
      </div>
      <button type="button" class="btn" id="quiz-restart" hidden>Relancer</button>
    </div>
    <div id="quiz-stage" class="quiz-wrap"></div>
  `;

  const stage = container.querySelector('#quiz-stage');
  const progressEl = container.querySelector('#quiz-progress');
  const timerEl = container.querySelector('#quiz-timer');
  const restartBtn = container.querySelector('#quiz-restart');

  function stopTimer() {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function clearAdvanceTimer() {
    if (advanceTimer) {
      clearTimeout(advanceTimer);
      advanceTimer = null;
    }
  }

  function tick() {
    if (startTs === null) return;
    const txt = formatTime(performance.now() - startTs);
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

  function drawUniqueTargets(pool, count) {
    const validIds = new Set(pool.map((x) => x.id));
    targetQueue = targetQueue.filter((x) => validIds.has(x.id));

    const picked = targetQueue.splice(0, count);
    if (picked.length < count) {
      const pickedIds = new Set(picked.map((x) => x.id));
      const fresh = shuffle(pool).filter((x) => !pickedIds.has(x.id));
      const needed = count - picked.length;
      picked.push(...fresh.slice(0, needed));
      targetQueue = fresh.slice(needed);
    }
    return picked;
  }

  function buildRound(onscrit) {
    const pool = getItems().filter((x) => x.photo && (onscrit ? x.nom : x.buque));
    const chosen = drawUniqueTargets(pool, Math.min(TOTAL_QUESTIONS, pool.length));
    const targetIds = new Set(chosen.map((x) => x.id));
    const distractorPool = shuffle(pool.filter((x) => !targetIds.has(x.id)));
    const uniqueDistractors = distractorPool.length >= chosen.length * 3;

    const built = chosen.map((target, idx) => {
      const preload = new Image();
      preload.src = `./${target.photo}`;
      const distractors = uniqueDistractors
        ? distractorPool.slice(idx * 3, idx * 3 + 3)
        : shuffle(pool.filter((x) => x.id !== target.id)).slice(0, 3);
      return {
        target,
        options: shuffle([target, ...distractors]),
      };
    });
    return { onscrit, questions: built };
  }

  function prepareNextRound() {
    const onscrit = isOnscritMode();
    if (getItems().length === 0) return;
    preparedRound = buildRound(onscrit);
  }

  function showReady() {
    stopTimer();
    clearAdvanceTimer();
    questions = [];
    qIndex = 0;
    score = 0;
    startTs = null;
    locked = false;
    progressEl.textContent = `0 / ${TOTAL_QUESTIONS}`;
    timerEl.textContent = '0.00s';
    restartBtn.hidden = true;

    const onscrit = isOnscritMode();
    if (!preparedRound || preparedRound.onscrit !== onscrit) {
      prepareNextRound();
    }

    stage.innerHTML = `
      <div class="result-card">
        <button type="button" class="btn btn-primary" id="quiz-launch">Lancer</button>
      </div>
    `;
    stage.querySelector('#quiz-launch').addEventListener('click', startNewQuiz);
  }

  function startNewQuiz() {
    stopTimer();
    clearAdvanceTimer();
    const onscrit = isOnscritMode();
    const round =
      preparedRound && preparedRound.onscrit === onscrit ? preparedRound : buildRound(onscrit);
    preparedRound = null;
    questions = round.questions;

    qIndex = 0;
    score = 0;
    locked = false;
    restartBtn.hidden = false;
    startTimer();
    renderQuestion();
  }

  function renderQuestion() {
    if (qIndex >= questions.length) {
      finishQuiz();
      return;
    }

    const q = questions[qIndex];
    progressEl.textContent = `${qIndex + 1} / ${questions.length}`;

    const onscrit = isOnscritMode();
    stage.innerHTML = `
      <div class="quiz-photo-box">
        <img src="./${escapeHtml(q.target.photo)}" alt="" draggable="false">
      </div>
      <div class="quiz-options">
        ${q.options
          .map((opt, idx) => {
            if (onscrit) {
              return `
                <button type="button" class="quiz-opt" data-opt="${idx}">
                  <span class="quiz-opt-famss">.onscrit/.onscrite</span>
                  <span class="quiz-opt-buque">${escapeHtml(opt.nom)}</span>
                </button>
              `;
            }
            const fam = opt.famss ? `<span class="quiz-opt-famss">${escapeHtml(opt.famss)}</span>` : '';
            return `
              <button type="button" class="quiz-opt" data-opt="${idx}">
                <span class="quiz-opt-buque">${escapeHtml(opt.buque)}</span>
                ${fam}
              </button>
            `;
          })
          .join('')}
      </div>
    `;

    stage.querySelectorAll('.quiz-opt').forEach((btn) => {
      onFastTap(btn, () => chooseOption(Number(btn.dataset.opt)));
    });
  }

  function advanceNow() {
    clearAdvanceTimer();
    qIndex += 1;
    locked = false;
    renderQuestion();
  }

  function chooseOption(optIdx) {
    if (qIndex >= questions.length) return;
    if (locked) {
      if (advanceTimer) advanceNow();
      return;
    }
    locked = true;

    const q = questions[qIndex];
    const buttons = stage.querySelectorAll('.quiz-opt');
    buttons.forEach((b) => {
      b.disabled = true;
    });

    const chosen = q.options[optIdx];
    const isCorrect = chosen.id === q.target.id;
    if (isCorrect) {
      score += 1;
      buttons[optIdx].classList.add('is-correct');
    } else {
      buttons[optIdx].classList.add('is-wrong');
      const correctIdx = q.options.findIndex((o) => o.id === q.target.id);
      if (correctIdx >= 0) buttons[correctIdx].classList.add('is-correct');
      if (!isOnscritMode()) {
        onWrongAnswer(q.target);
      }
    }

    advanceTimer = setTimeout(advanceNow, NEXT_QUESTION_DELAY_MS);
  }

  async function finishQuiz() {
    clearAdvanceTimer();
    const finalMs = Math.round(performance.now() - startTs);
    stopTimer();
    timerEl.textContent = formatTime(finalMs);
    progressEl.textContent = `${questions.length} / ${questions.length}`;
    restartBtn.hidden = true;
    prepareNextRound();

    stage.innerHTML = `
      <div class="result-card">
        <div class="result-score">${score} / ${questions.length} · ${formatTime(finalMs)}</div>
        <div class="result-badge" id="quiz-badge" hidden>Record !</div>
        <div class="result-standing" id="quiz-standing" hidden></div>
        <button type="button" class="btn btn-primary" id="quiz-again">Relancer</button>
      </div>
    `;
    stage.querySelector('#quiz-again').addEventListener('click', startNewQuiz);

    const res = await onGameFinish('quiz', { score, total: questions.length, timeMs: finalMs });
    if (res && res.isNewBest) {
      const badge = stage.querySelector('#quiz-badge');
      if (badge) badge.hidden = false;
    }
    if (res && res.standing) {
      const standingEl = stage.querySelector('#quiz-standing');
      const html = renderMiniLeaderboard(res.standing, 'quiz');
      if (standingEl && html) {
        standingEl.innerHTML = html;
        standingEl.hidden = false;
        centerMiniLeaderboard(standingEl);
      }
    }
  }

  restartBtn.addEventListener('click', startNewQuiz);

  document.addEventListener('keydown', (e) => {
    if (!isActive()) return;
    if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (['1', '2', '3', '4'].includes(e.key)) {
      chooseOption(Number(e.key) - 1);
    }
  });

  return {
    start() {
      showReady();
    },
    stop() {
      stopTimer();
      clearAdvanceTimer();
    },
  };
}
