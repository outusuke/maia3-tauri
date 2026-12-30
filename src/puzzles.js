let puzzleMode = false;
// Flip button inverts the auto orientation for the rest of the run
let puzzleFlipInvert = false;
function puzzleFlip() { return (sideToMove(puzzleFen) === "black") !== puzzleFlipInvert; }
let puzzleIndex = 0;
let puzzleHomeIndex = 0;
let puzzleSolved = 0;
let puzzleMisses = 0;
let puzzleHinted = false;
// per puzzle: "first" (right first try), "retry" (right after wrong tries), "revealed"
let puzzleOutcome = new Map();
const puzzleMissed = (p) => ["retry", "revealed"].includes(puzzleOutcome.get(p));
let puzzleLocked = false;
let puzzleFen = null;
let puzzleSelected = null;
let puzzleLegalTargets = [];
let puzzleViewIdx = 0;
// Line explored after solving: starts as the solution, branches when you move a piece.
let puzzleExp = null;
let puzzleMain = null;
let practicePaused = null;

function puzzleCurFen() {
  return puzzleLocked && puzzleExp ? puzzleExp.fens[puzzleViewIdx] : puzzleFen;
}

function lockPuzzle(puzzle) {
  attemptedMoves.add(puzzle);
  puzzleLocked = true;
  puzzleSelected = null;
  puzzleLegalTargets = [];
  puzzleViewIdx = 0;
  const clickable = hasClickableLine(puzzle);
  if (analysisDepth && puzzle && puzzle.bestLineUci && puzzle.bestLineUci.length &&
      (puzzle.evalBeforeCp !== null && puzzle.evalBeforeCp !== undefined)) {
    engSeedLine(puzzleFen, {
      scoreCp: puzzle.evalBeforeCp, mate: puzzle.mateBefore ?? null,
      sans: puzzle.bestLineSan || [], ucis: puzzle.bestLineUci, fens: puzzle.bestLineFens || [],
    }, analysisDepth);
  }
  puzzleExp = {
    fens: [puzzleFen].concat(clickable ? puzzle.bestLineFens : []),
    ucis: clickable ? puzzle.bestLineUci.slice() : [],
    sans: clickable ? (puzzle.bestLineSan || []).slice() : [],
  };
  puzzleMain = {
    fens: puzzleExp.fens.slice(), ucis: puzzleExp.ucis.slice(), sans: puzzleExp.sans.slice(),
  };
}

function resetPuzzleLine() {
  if (!puzzleLocked || !puzzleMain) return;
  puzzleExp = { fens: puzzleMain.fens.slice(), ucis: puzzleMain.ucis.slice(), sans: puzzleMain.sans.slice() };
  puzzleViewIdx = 0;
  puzzleSelected = null;
  puzzleLegalTargets = [];
  refreshPuzzleChips();
  renderPuzzleBoard(puzzleFlip());
}

function refreshPuzzleChips() {
  const moves = az.puzzleFeedback.querySelector(".puzzleLine .lineMoves");
  if (!moves || !puzzleExp) return;
  renderLineChips(moves, { fenBefore: puzzleFen, bestLineSan: puzzleExp.sans }, (n) => {
    puzzleViewIdx = n;
    renderPuzzleBoard(puzzleFlip());
  });
  setActiveChip(moves, puzzleViewIdx);
  const reset = az.puzzleFeedback.querySelector(".puzzleReset");
  if (reset) reset.style.display = puzzleExp.ucis.join() === puzzleMain.ucis.join() ? "none" : "";
}

function playPuzzleFreeMove(mv) {
  const e = puzzleExp, i = puzzleViewIdx;
  if (e.ucis[i] !== mv.uci) {
    e.fens = e.fens.slice(0, i + 1).concat(mv.fen);
    e.ucis = e.ucis.slice(0, i).concat(mv.uci);
    e.sans = e.sans.slice(0, i).concat(mv.san);
  }
  puzzleViewIdx = i + 1;
  refreshPuzzleChips();
  renderPuzzleBoard(puzzleFlip());
}

function startPuzzleEngineLine(line, n) {
  const e = puzzleExp, i = puzzleViewIdx;
  e.fens = e.fens.slice(0, i + 1).concat(line.fens);
  e.ucis = e.ucis.slice(0, i).concat(line.ucis);
  e.sans = e.sans.slice(0, i).concat(line.sans);
  puzzleViewIdx = i + n;
  refreshPuzzleChips();
  renderPuzzleBoard(puzzleFlip());
}

function isAcceptable(puzzle, uci) {
  if (Array.isArray(puzzle.acceptableMoves) && puzzle.acceptableMoves.length > 0) {
    return puzzle.acceptableMoves.includes(uci);
  }
  return uci === puzzle.bestMoveUci;
}

function enterPuzzleMode() {
  if (puzzles.length === 0) return;
  clearPracticePause();
  puzzleMode = true;
  puzzleFlipInvert = false;
  variation = null;
  az.variationBar.style.display = "none";
  // A refresh still running from the analysis view would repaint the board over the puzzle.
  hiToken++;
  hi.body.style.display = "none";
  hi.status.textContent = "";
  puzzleIndex = 0;
  puzzleSolved = 0;
  puzzleOutcome = new Map();
  az.puzzlePanel.classList.add("show");
  document.getElementById("analyzeTab").classList.remove("practiceDone");
  document.getElementById("analyzeTab").classList.add("practicing");
  az.side.scrollTo({ top: 0, behavior: "smooth" });
  loadPuzzle();
}

function loadPuzzle(browsing = false) {
  if (!browsing) puzzleHomeIndex = puzzleIndex;
  az.puzzleBackBtn.style.display = puzzleIndex === puzzleHomeIndex ? "none" : "";
  const puzzle = puzzles[puzzleIndex];
  puzzleFen = puzzle.fenBefore;
  puzzleSelected = null;
  puzzleLegalTargets = [];
  puzzleLocked = false;
  puzzleMisses = 0;
  puzzleHinted = false;
  puzzleExp = null;
  puzzleMain = null;
  puzzleViewIdx = 0;
  az.puzzleFeedback.className = "";
  az.puzzleFeedback.textContent = "";
  az.puzzleRevealBtn.style.display = "";
  az.puzzleHintBtn.style.display = "";
  az.puzzleHintBtn.disabled = false;
  az.puzzleNextBtn.style.display = "none";
  az.puzzleAnalyzeBtn.style.display = "none";
  az.puzzleActiveActions.style.display = "flex";
  az.puzzleDoneActions.style.display = "none";
  const mover = sideToMove(puzzleFen);
  setPuzzleProgress(`Puzzle ${puzzleIndex + 1} / ${puzzles.length} — solved ${puzzleSolved}`, puzzleIndex / puzzles.length);
  az.puzzlePrompt.innerHTML = `Find the best move for <b>${mover}</b>.`;
  renderPuzzleBoard(puzzleFlip());
  drawEvalGraph();
}

function renderPuzzleBoard(flip) {
  const puzzle = puzzles[puzzleIndex];
  let fen = puzzleFen, lastMove = null, arrows = [];
  if (puzzleLocked && puzzle && puzzleExp) {
    const idx = puzzleViewIdx;
    fen = puzzleExp.fens[idx];
    const sq = uciToSquares(idx > 0 ? puzzleExp.ucis[idx - 1] : puzzleExp.ucis[0]);
    if (idx > 0) lastMove = sq;
    if (sq) arrows = [{ from: sq[0], to: sq[1], brush: "blue" }];
    if (idx === 0 && hi.enable.checked && hi.arrows.checked) {
      arrows = hiArrowsFrom(hiData.get(`moves:${analysis.indexOf(puzzle)}:${hiRating()}`)).concat(arrows);
    }
  }
  if (puzzleHinted && !puzzleLocked && puzzle && puzzle.bestMoveUci) {
    const sq = uciToSquares(puzzle.bestMoveUci);
    if (sq) arrows.push({ from: sq[0], to: sq[0], brush: "green" });
  }
  for (const a of engineArrow(fen)) {
    if (!arrows.some((x) => x.from === a.from && x.to === a.to)) arrows.push(a);
  }
  syncPuzzleNav();
  renderMaterialBars(az.materialTop, az.materialBottom, fen, flip);
  renderChessBoard(az.board, fen, {
    flipped: flip,
    lastMove,
    arrows,
    selected: puzzleSelected,
    legalTargets: puzzleLegalTargets,
    interactive: true,
    canDrag: (piece) => isPieceOfColor(piece, sideToMove(puzzleCurFen())),
    onGrab: onPuzzleSquareClick,
    onDeselect: () => {
      puzzleSelected = null;
      puzzleLegalTargets = [];
      renderPuzzleBoard(puzzleFlip());
    },
    onSquareClick: onPuzzleSquareClick,
    onDropMove: (from, to) => {
      if (puzzleSelected === from && puzzleLegalTargets.length > 0 && !puzzleLegalTargets.includes(to)) {
        renderPuzzleBoard(puzzleFlip());
        return;
      }
      puzzleSelected = null;
      puzzleLegalTargets = [];
      attemptPuzzleMove(from, to);
    },
  });
  engRefresh();
}

async function onPuzzleSquareClick(sq) {
  const curFen = puzzleCurFen();
  const board = fenToBoard(curFen);
  const mover = sideToMove(curFen);
  const piece = board[sq];
  const isOwn = piece && ((mover === "white" && piece === piece.toUpperCase()) ||
                           (mover === "black" && piece === piece.toLowerCase()));

  if (puzzleSelected && puzzleLegalTargets.includes(sq)) {
    const from = puzzleSelected;
    puzzleSelected = null;
    puzzleLegalTargets = [];
    await attemptPuzzleMove(from, sq);
    return;
  }
  if (isOwn) {
    if (puzzleSelected === sq) return;
    puzzleSelected = sq;
    puzzleLegalTargets = [];
    renderPuzzleBoard(puzzleFlip());
    const fenAtPress = curFen;
    let targets = [];
    try { targets = await invoke("scratch_legal_targets", { fen: curFen, square: sq }); } catch { targets = []; }
    if (puzzleSelected !== sq || puzzleCurFen() !== fenAtPress) return;
    puzzleLegalTargets = targets;
    renderPuzzleBoard(puzzleFlip());
    return;
  }
  puzzleSelected = null;
  puzzleLegalTargets = [];
  renderPuzzleBoard(puzzleFlip());
}

async function attemptPuzzleMove(from, to) {
  const puzzle = puzzles[puzzleIndex];
  const curFen = puzzleCurFen();
  let promotion = null;
  if (needsPromotionMove(curFen, from, to)) {
    const mover = sideToMove(curFen);
    promotion = await askPromotion(az.promo, mover === "white" ? "w" : "b");
    if (!promotion) { renderPuzzleBoard(puzzleFlip()); return; }
  }
  let result;
  try {
    result = await invoke("scratch_try_move", { fen: curFen, from, to, promotion });
  } catch {
    renderPuzzleBoard(puzzleFlip());
    return;
  }
  if (puzzleLocked) {
    if (puzzleCurFen() === curFen) playPuzzleFreeMove(result);
    return;
  }
  if (isAcceptable(puzzle, result.uci)) {
    handlePuzzleCorrect(puzzle);
  } else {
    az.puzzleFeedback.className = "show wrong";
    puzzleMisses += 1;
    attemptedMoves.add(puzzle);
    az.puzzleFeedback.textContent = puzzleMisses === 1 ? "Not quite — try again." : `Not quite — try again. (${puzzleMisses} wrong tries)`;
    renderPuzzleBoard(puzzleFlip());
  }
}

function fillPuzzleFeedback(prefix, puzzle) {
  const box = az.puzzleFeedback;
  box.textContent = prefix;
  const line = document.createElement("div");
  line.className = "lineMoves puzzleLine";
  const label = document.createElement("span");
  label.className = "lineLabel";
  label.textContent = "Line:";
  const moves = document.createElement("span");
  moves.className = "lineMoves";
  line.append(label, moves);
  box.appendChild(line);
  const reset = document.createElement("button");
  reset.className = "small puzzleReset";
  reset.textContent = "↺ Back to solution line";
  reset.style.display = "none";
  reset.addEventListener("click", resetPuzzleLine);
  box.appendChild(reset);
  const hint = document.createElement("div");
  hint.className = "hint";
  hint.textContent = "Move pieces to explore other lines. Turn on the Engine panel to see what else was possible.";
  box.appendChild(hint);
  refreshPuzzleChips();
}

for (const btn of document.querySelectorAll("#boardNav .navBtn")) {
  btn.addEventListener("click", () => (puzzleMode ? goPuzzleLine(btn.dataset.nav) : azGo(btn.dataset.nav)));
}

function setBoardNav(atStart, atEnd) {
  const nav = document.getElementById("boardNav");
  nav.querySelector('[data-nav="start"]').disabled = atStart;
  nav.querySelector('[data-nav="prev"]').disabled = atStart;
  nav.querySelector('[data-nav="next"]').disabled = atEnd;
  nav.querySelector('[data-nav="end"]').disabled = atEnd;
}

function syncPuzzleNav() {
  const active = puzzleLocked && puzzleExp;
  setBoardNav(!active || puzzleViewIdx === 0, !active || puzzleViewIdx >= puzzleExp.ucis.length);
}

// same as azGo(), but for the solution line shown once a puzzle is solved/revealed
function goPuzzleLine(where) {
  const puzzle = puzzles[puzzleIndex];
  if (!puzzleLocked || !puzzleExp) return;
  const last = puzzleExp.ucis.length;
  if (where === "start") puzzleViewIdx = 0;
  else if (where === "end") puzzleViewIdx = last;
  else puzzleViewIdx = Math.max(0, Math.min(last, puzzleViewIdx + (where === "prev" ? -1 : 1)));
  const moves = az.puzzleFeedback.querySelector(".puzzleLine .lineMoves");
  if (moves) setActiveChip(moves, puzzleViewIdx);
  renderPuzzleBoard(puzzleFlip());
}

function hiSyncPuzzle() {
  const stale = az.puzzleFeedback.querySelector(".puzzleHuman");
  if (stale) stale.remove();
  if (!puzzleLocked || !puzzles[puzzleIndex]) return;
  renderPuzzleBoard(puzzleFlip());
  puzzleShowHuman(puzzles[puzzleIndex]);
}

// Needs Human insights enabled; only Maia is used here, not Stockfish.
async function puzzleShowHuman(puzzle) {
  const ply = analysis.indexOf(puzzle);
  if (!hi.enable.checked || ply < 0 || !loadedGame) return;
  const rating = hiRating();
  let data;
  try {
    await hiEnsureMaia();
    data = await hiFetchMoves(hiGameSlot(ply), rating);
  } catch (_) {
    return;
  }
  if (!hi.enable.checked || !puzzleMode || !puzzleLocked || puzzles[puzzleIndex] !== puzzle || !data.moves.length) return;

  renderPuzzleBoard(puzzleFlip());

  const previous = az.puzzleFeedback.querySelector(".puzzleHuman");
  if (previous) previous.remove();
  const line = document.createElement("div");
  line.className = "puzzleHuman";
  const swatch = document.createElement("i");
  swatch.className = "hiSwatch";
  const top = data.moves.slice(0, 3).map((m) => `${m.san} ${hiPct(m.prob)}`).join(" · ");
  const mistake = data.moves.find((m) => m.played);
  line.append(swatch, ` Maia ${rating}: ${top}`);
  if (mistake) line.append(` — the mistake (${mistake.san}) is chosen ${hiPct(mistake.prob)}`);
  az.puzzleFeedback.appendChild(line);
}

function showPuzzleNext() {
  az.puzzleRevealBtn.style.display = "none";
  az.puzzleHintBtn.style.display = "none";
  az.puzzleNextBtn.style.display = "";
  az.puzzleAnalyzeBtn.style.display = "";
  az.puzzleNextBtn.textContent = puzzleIndex + 1 < puzzles.length ? "Next puzzle →" : "Finish";
}

function handlePuzzleCorrect(puzzle) {
  lockPuzzle(puzzle);
  if (!puzzleOutcome.has(puzzle)) {
    puzzleOutcome.set(puzzle, puzzleMisses === 0 && !puzzleHinted ? "first" : "retry");
    puzzleSolved += 1;
  }
  az.puzzleFeedback.className = "show correct";
  fillPuzzleFeedback("Correct!", puzzle);
  setPuzzleProgress(`Puzzle ${puzzleIndex + 1} / ${puzzles.length} — solved ${puzzleSolved}`, (puzzleIndex + 1) / puzzles.length);
  showPuzzleNext();
  renderPuzzleBoard(puzzleFlip());
  puzzleShowHuman(puzzle);
}

// no auto-advance, so the solution line can be clicked through
az.puzzleNextBtn.addEventListener("click", () => {
  if (!puzzleLocked) return;
  if (puzzleIndex + 1 < puzzles.length) {
    puzzleIndex += 1;
    loadPuzzle();
  } else {
    finishPuzzles();
  }
});

az.puzzleHintBtn.addEventListener("click", () => {
  if (puzzleLocked) return;
  puzzleHinted = true;
  az.puzzleHintBtn.disabled = true;
  az.puzzleFeedback.className = "show reveal";
  az.puzzleFeedback.textContent = "Hint: move the piece on the circled square.";
  renderPuzzleBoard(puzzleFlip());
});

az.puzzleRevealBtn.addEventListener("click", () => {
  if (puzzleLocked) return;
  const puzzle = puzzles[puzzleIndex];
  lockPuzzle(puzzle);
  if (!puzzleOutcome.has(puzzle)) puzzleOutcome.set(puzzle, "revealed");
  az.puzzleFeedback.className = "show reveal";
  fillPuzzleFeedback(`Answer: ${puzzle.bestMoveSan || "(no line available)"}`, puzzle);
  showPuzzleNext();
  renderPuzzleBoard(puzzleFlip());
  puzzleShowHuman(puzzle);
});

az.puzzleBackBtn.addEventListener("click", () => {
  puzzleIndex = puzzleHomeIndex;
  loadPuzzle();
});

az.puzzleExitBtn.addEventListener("click", leavePuzzleAtMistake);
az.puzzleExitBtn2.addEventListener("click", leavePuzzleAtMistake);
az.puzzleAnalyzeBtn.addEventListener("click", () => {
  const puzzle = puzzles[puzzleIndex];
  leavePuzzleAtMistake();
  practicePaused = puzzle;
  az.practiceResumeBar.style.display = "flex";
  setPane("engine");
  if (!eng.enable.checked) {
    eng.arrows.checked = true;
    eng.arrows.dispatchEvent(new Event("change"));
  }
});
az.practiceResumeBtn.addEventListener("click", () => resumePractice());
az.puzzleRestartBtn.addEventListener("click", enterPuzzleMode);
az.puzzleRetryBtn.addEventListener("click", () => {
  puzzles = puzzles.filter(puzzleMissed);
  enterPuzzleMode();
});

// --pp drives the progress bar in style.css
function setPuzzleProgress(text, fraction) {
  az.puzzleProgress.textContent = text;
  az.puzzleProgress.style.setProperty("--pp", String(fraction));
}

const PUZZLE_RESULT_TEXT = { first: "first try", retry: "needed help", revealed: "revealed" };

function showPuzzleResults() {
  const list = document.createElement("ul");
  list.className = "puzzleResults";
  for (const p of puzzles) {
    const outcome = puzzleOutcome.get(p);
    if (!outcome) continue;
    const num = Math.floor(analysis.indexOf(p) / 2) + 1;
    const row = document.createElement("li");
    row.className = outcome;
    const move = document.createElement("span");
    move.textContent = `${sideToMove(p.fenBefore) === "white" ? `${num}.` : `${num}...`} ${p.san}`;
    const result = document.createElement("span");
    result.textContent = PUZZLE_RESULT_TEXT[outcome];
    row.append(move, result);
    list.appendChild(row);
  }
  az.puzzleFeedback.textContent = "";
  az.puzzleFeedback.className = list.children.length ? "show reveal" : "";
  az.puzzleFeedback.appendChild(list);
}

function finishPuzzles() {
  az.puzzleActiveActions.style.display = "none";
  az.puzzleDoneActions.style.display = "flex";
  const first = puzzles.filter((p) => puzzleOutcome.get(p) === "first").length;
  const missed = puzzles.filter(puzzleMissed).length;
  setPuzzleProgress(`Done! Solved ${puzzleSolved} / ${puzzles.length}, ${first} on the first try.`, 1);
  az.puzzlePrompt.textContent = "";
  showPuzzleResults();
  az.puzzleRetryBtn.style.display = missed ? "" : "none";
  az.puzzleRetryBtn.textContent = `Retry ${missed} missed`;
  document.getElementById("analyzeTab").classList.add("practiceDone");
  az.flaggedPanel.classList.remove("listCollapsed");
}

function leavePuzzleAtMistake() {
  const i = analysis ? analysis.indexOf(puzzles[puzzleIndex]) : -1;
  if (i >= 0) azViewPly = i + 1; // same ply the Mistakes list opens on
  exitPuzzleMode();
}

function resumePractice() {
  const puzzle = practicePaused;
  clearPracticePause();
  if (!puzzle || puzzles[puzzleIndex] !== puzzle) {
    enterPuzzleMode();
    return;
  }
  puzzleMode = true;
  variation = null;
  az.variationBar.style.display = "none";
  hiToken++;
  hi.body.style.display = "none";
  hi.status.textContent = "";
  az.puzzlePanel.classList.add("show");
  document.getElementById("analyzeTab").classList.add("practicing");
  az.side.scrollTo({ top: 0, behavior: "smooth" });
  renderPuzzleBoard(puzzleFlip());
}

function clearPracticePause() {
  practicePaused = null;
  az.practiceResumeBar.style.display = "none";
}

function exitPuzzleMode() {
  clearPracticePause();
  puzzleMode = false;
  // a single-move retry replaced the list
  if (analysis) updatePracticeControls();
  az.puzzlePanel.classList.remove("show");
  document.getElementById("analyzeTab").classList.remove("practicing", "practiceDone");
  renderAnalyzeBoard();
}

renderAnalyzeBoard();
