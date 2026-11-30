import { formatTime } from './data.js';
import { getLeaderboard } from './firebase.js';

export function createLeaderboardView(container, { getUser }) {
  let mode = 'match';

  container.innerHTML = `
    <div class="bar">
      <div class="segmented" role="group" aria-label="Classement">
        <button type="button" class="seg-btn is-active" data-lb="match">Match</button>
        <button type="button" class="seg-btn" data-lb="quiz">Quiz</button>
      </div>
      <button type="button" class="icon-btn" id="lb-refresh" title="Actualiser" aria-label="Actualiser">↻</button>
    </div>
    <div class="lb-card" id="lb-body"></div>
  `;

  const bodyEl = container.querySelector('#lb-body');
  const modeBtns = container.querySelectorAll('[data-lb]');

  async function render() {
    bodyEl.innerHTML = `<div class="empty-box" style="border:none;max-width:none;">Chargement...</div>`;
    let rows = [];
    try {
      rows = await getLeaderboard(mode);
    } catch (err) {
      bodyEl.innerHTML = `<div class="empty-box" style="border:none;max-width:none;">Erreur de chargement.</div>`;
      return;
    }

    if (rows.length === 0) {
      bodyEl.innerHTML = `<div class="empty-box" style="border:none;max-width:none;">Aucun score enregistré.</div>`;
      return;
    }

    const me = getUser();
    const scoreHeader = mode === 'quiz' ? 'Score' : 'Temps';

    bodyEl.innerHTML = `
      <table class="lb-table">
        <thead>
          <tr>
            <th class="lb-rank">#</th>
            <th>Buque</th>
            <th>Fam'ss</th>
            <th class="lb-score-cell">${scoreHeader}</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map((r, i) => {
              const isMe = me && me.key === r.key;
              const rankClass = i < 3 ? 'lb-rank lb-rank-top' : 'lb-rank';
              const val =
                mode === 'quiz'
                  ? `${r.score}/${r.total || 10} · ${formatTime(r.timeMs)}`
                  : formatTime(r.timeMs);
              return `
                <tr class="${isMe ? 'is-me' : ''}">
                  <td class="${rankClass}">${i + 1}</td>
                  <td>${escapeHtml(r.buque)}</td>
                  <td>${escapeHtml(r.famss)}</td>
                  <td class="lb-score-cell">${val}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;
  }

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = btn.dataset.lb;
      modeBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
      render();
    });
  });

  container.querySelector('#lb-refresh').addEventListener('click', render);

  return {
    refresh: render,
    setMode(nextMode) {
      mode = nextMode;
      modeBtns.forEach((b) => b.classList.toggle('is-active', b.dataset.lb === mode));
      render();
    },
  };
}

export function renderMiniLeaderboard(standing, mode) {
  if (!standing || !standing.rank || !standing.entries || standing.entries.length === 0) {
    return '';
  }
  return `
    <div class="result-rank">Classement : #${standing.rank} / ${standing.total}</div>
    <div class="mini-lb-scroll">
      <table class="lb-table mini-lb">
        <tbody>
          ${standing.entries
            .map((r) => {
              const rankClass = r.rank <= 3 ? 'lb-rank lb-rank-top' : 'lb-rank';
              const val =
                mode === 'quiz'
                  ? `${r.score}/${r.total || 10} · ${formatTime(r.timeMs)}`
                  : formatTime(r.timeMs);
              return `
                <tr class="${r.isMe ? 'is-me' : ''}">
                  <td class="${rankClass}">${r.rank}</td>
                  <td>${escapeHtml(r.buque)}</td>
                  <td>${escapeHtml(r.famss)}</td>
                  <td class="lb-score-cell">${val}</td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function centerMiniLeaderboard(containerEl) {
  const box = containerEl.querySelector('.mini-lb-scroll');
  const meRow = containerEl.querySelector('.mini-lb tr.is-me');
  if (!box || !meRow) return;
  const boxRect = box.getBoundingClientRect();
  const rowRect = meRow.getBoundingClientRect();
  const offset = rowRect.top - boxRect.top - (box.clientHeight - meRow.offsetHeight) / 2;
  box.scrollTop = Math.max(0, box.scrollTop + offset);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
