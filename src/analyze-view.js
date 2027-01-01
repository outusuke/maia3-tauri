function azFenAt(ply) {
  if (!loadedGame) return STANDARD_FEN;
  return ply === 0 ? loadedGame.startFen : loadedGame.fens[ply - 1];
}
function azLastMoveAt(ply) {
  if (!analysis || ply === 0) return null;
  const m = analysis[ply - 1];
  if (!m || !m.uci) return null;
  return [m.uci.slice(0, 2), m.uci.slice(2, 4)];
}

// moves the player has had a go at, so their answer can be shown
const attemptedMoves = new WeakSet();
function answerHidden(m) {
  return Boolean(m.bestMoveUci) && (!isPositiveGrade(m.grade) || Boolean(m.missedChance)) && !attemptedMoves.has(m);
}

function analysisArrowsAt(ply) {
  const arrows = [];
  if (!analysis || !az.arrowReview.checked) return arrows;
  const m = analysis[ply];
  if (!m) return arrows;
  const played = uciToSquares(m.uci);
  if (played && !isPositiveGrade(m.grade)) arrows.push({ from: played[0], to: played[1], brush: "red", opacity: 0.7 });
  const best = uciToSquares(m.bestMoveUci);
  if (best && !answerHidden(m)) arrows.push({ from: best[0], to: best[1], brush: "blue" });
  return arrows;
}

function azBadgeAt(ply) {
  if (!analysis || ply === 0) return null;
  const m = analysis[ply - 1];
  const sq = m && m.uci ? m.uci.slice(2, 4) : null;
  return sq ? { square: sq, grade: displayGrade(ply - 1) } : null;
}

const variationGrades = new Map();
let gradingVariation = false;

function variationBadge() {
  const { fens, ucis, idx } = variation;
  if (!idx || !(analysis || eng.enable.checked)) return null;
  const uci = ucis[idx - 1];
  const key = `${fens[idx - 1]}|${uci}`;
  const grade = variationGrades.get(key);
  const san = (variation.sans || variation.m?.bestLineSan || [])[idx - 1];
  if (grade === undefined && san) gradeVariationMove(key, san, fens[idx - 1]);
  return grade ? { square: uci.slice(2, 4), grade } : null;
}

// one at a time, and capped lower than a full review so the live lines aren't starved
async function gradeVariationMove(key, san, startFen) {
  if (gradingVariation || analyzingGame) return;
  gradingVariation = true;
  try {
    const [move] = await invoke("analyze_moves", {
      sans: [san],
      startFen,
      depth: Math.min(parseInt(az.depthSelect.value, 10), 16),
      multipv: analyzeOpts.lines,
      moveTimeSecs: 2,
    });
    variationGrades.set(key, move.grade);
  } catch (err) {
    console.warn("Could not grade the variation move:", err);
    variationGrades.set(key, null);
  }
  gradingVariation = false;
  redrawBoardForEngine();
}

function fenKey(fen) { return fen.split(" ").slice(0, 4).join(" "); }

// Blue for the engine; purple belongs to the human-insight arrows.
const ENG_ARROW_OPACITY = [0.85, 0.55, 0.35];
function engineArrow(fen) {
  if (!eng.enable.checked || !eng.arrows.checked) return [];
  if (puzzleMode && !puzzleLocked) return [];
  if (!engLive || engLive.key !== fenKey(fen)) return [];
  const out = [];
  engLive.lines.forEach((line, i) => {
    const sq = uciToSquares(line.ucis && line.ucis[0]);
    if (sq && !out.some((x) => x.from === sq[0] && x.to === sq[1])) {
      out.push({ from: sq[0], to: sq[1], brush: "blue", opacity: ENG_ARROW_OPACITY[i] ?? 0.3 });
    }
  });
  return out;
}

function analyzeView() {
  if (variation) {
    // idx 0 previews the first move; after that the arrow marks the move just played
    const sq = uciToSquares(variation.idx > 0 ? variation.ucis[variation.idx - 1] : variation.ucis[0]);
    const fen = variation.fens[variation.idx];
    return {
      fen,
      lastMove: variation.idx > 0 ? sq : null,
      arrows: (variation.free
        ? engineArrow(fen)
        : sq ? [{ from: sq[0], to: sq[1], brush: "blue" }] : []).concat(hiArrowsAt()),
      badge: variationBadge(),
    };
  }
  const fen = azFenAt(azViewPly);
  const arrows = analysisArrowsAt(azViewPly).concat(hiArrowsAt());
  for (const a of engineArrow(fen)) {
    if (!arrows.some((x) => x.from === a.from && x.to === a.to)) arrows.push(a);
  }
  return {
    fen,
    lastMove: azLastMoveAt(azViewPly),
    arrows,
    badge: azBadgeAt(azViewPly),
  };
}

function renderAnalyzeBoard() {
  const view = analyzeView();
  renderMaterialBars(az.materialTop, az.materialBottom, view.fen, azFlipped);
  if (azSelFen !== view.fen) { azSelected = null; azTargets = []; }
  const mover = sideToMove(view.fen);
  renderChessBoard(az.board, view.fen, {
    interactive: true,
    flipped: azFlipped,
    lastMove: view.lastMove,
    arrows: view.arrows,
    badge: view.badge,
    selected: azSelected,
    legalTargets: azTargets,
    canDrag: (piece) => isPieceOfColor(piece, mover),
    onGrab: onAzSquareClick,
    onSquareClick: onAzSquareClick,
    onDeselect: () => { azSelected = null; azTargets = []; renderAnalyzeBoard(); },
    onDropMove: (from, to) => {
      if (azSelected === from && azTargets.length > 0 && !azTargets.includes(to)) {
        renderAnalyzeBoard();
        return;
      }
      azSelected = null;
      azTargets = [];
      attemptAzMove(from, to);
    },
  });

  let atStart, atEnd;
  if (variation) {
    atStart = variation.idx === 0;
    atEnd = variation.idx >= variation.fens.length - 1;
  } else {
    const maxPly = loadedGame ? loadedGame.sans.length : 0;
    atStart = azViewPly === 0;
    atEnd = azViewPly >= maxPly;
  }
  setBoardNav(atStart, atEnd);
  renderMoveCard();
  highlightCurrentMove();
  drawEvalGraph();
  hiRefresh();
  engRefresh();
}

function azGo(where) {
  if (puzzleMode) return;
  if (variation) {
    const last = variation.fens.length - 1;
    if (where === "start") variation.idx = 0;
    else if (where === "end") variation.idx = last;
    else variation.idx = Math.max(0, Math.min(last, variation.idx + (where === "prev" ? -1 : 1)));
  } else {
    const maxPly = loadedGame ? loadedGame.sans.length : 0;
    if (where === "start") azViewPly = 0;
    else if (where === "end") azViewPly = maxPly;
    else azViewPly = Math.max(0, Math.min(maxPly, azViewPly + (where === "prev" ? -1 : 1)));
  }
  renderAnalyzeBoard();
}

function azGoToPly(ply) {
  if (puzzleMode) return;
  variation = null;
  azViewPly = ply;
  renderAnalyzeBoard();
}

async function onAzSquareClick(sq) {
  if (puzzleMode) return;
  const fen = analyzeView().fen;
  const mover = sideToMove(fen);
  const isOwn = isPieceOfColor(fenToBoard(fen)[sq], mover);

  if (azSelected && azTargets.includes(sq)) {
    const from = azSelected;
    azSelected = null;
    azTargets = [];
    await attemptAzMove(from, sq);
    return;
  }
  if (isOwn) {
    if (azSelected === sq) return;
    azSelected = sq;
    azTargets = [];
    azSelFen = fen;
    renderAnalyzeBoard();
    let targets = [];
    try { targets = await invoke("scratch_legal_targets", { fen, square: sq }); } catch { targets = []; }
    if (azSelected !== sq || analyzeView().fen !== fen) return;
    azTargets = targets;
    renderAnalyzeBoard();
    return;
  }
  azSelected = null;
  azTargets = [];
  renderAnalyzeBoard();
}

async function attemptAzMove(from, to) {
  const fen = analyzeView().fen;
  let promotion = null;
  if (needsPromotionMove(fen, from, to)) {
    promotion = await askPromotion(az.promo, sideToMove(fen) === "white" ? "w" : "b");
    if (!promotion) { renderAnalyzeBoard(); return; }
  }
  let result;
  try {
    result = await invoke("scratch_try_move", { fen, from, to, promotion });
  } catch {
    renderAnalyzeBoard();
    return;
  }
  if (analyzeView().fen !== fen) return;
  playFreeMove(fen, result);
}

const MAX_SAVED_LINES = 12;
let savedLines = [];

const isPrefix = (a, b) => a.length <= b.length && a.every((u, i) => u === b[i]);

// plies of the game played before this position, or -1
function branchPly(fen) {
  if (!loadedGame) return -1;
  if (fen === loadedGame.startFen) return 0;
  const i = loadedGame.fens.indexOf(fen);
  return i < 0 ? -1 : i + 1;
}

function rememberLine({ fens, ucis, sans }) {
  const at = branchPly(fens[0]);
  if (at < 0) return;
  if (savedLines.some((l) => l.at === at && isPrefix(ucis, l.ucis))) return;
  savedLines = savedLines.filter((l) => !(l.at === at && isPrefix(l.ucis, ucis)));
  savedLines.push({ at, fens: fens.slice(), ucis: ucis.slice(), sans: sans.slice() });
  savedLines = savedLines.slice(-MAX_SAVED_LINES);
}

function renderVariationLines() {
  const list = az.moveList;
  list.querySelectorAll(".varLine").forEach((el) => el.remove());
  if (!loadedGame) return;
  const lines = savedLines.slice();
  // engine and game previews are listed only while they're on the board
  if (variation && !variation.free) {
    const at = branchPly(variation.fens[0]);
    const sans = variation.m?.bestLineSan || [];
    if (at >= 0 && sans.length) lines.push({ at, fens: variation.fens, ucis: variation.ucis, sans, preview: true });
  }
  let active = null;
  if (variation) {
    active = lines.find((l) => l.fens[0] === variation.fens[0] && isPrefix(variation.ucis, l.ucis))
      ?? null;
  }
  // reversed, so lines sharing a branch point stay in the order they were played
  for (const line of lines.slice().reverse()) {
    const li = document.createElement("li");
    li.className = "varLine";
    movePairs(line.sans, line.fens[0]).forEach((row, rowIndex) => {
      [row.white, row.black].forEach((m, side) => {
        if (!m) return;
        if (side === 0 || rowIndex === 0) li.append(Object.assign(document.createElement("span"), {
          className: "move-num", textContent: side === 0 ? `${row.num}.` : `${row.num}…`,
        }));
        const b = document.createElement("button");
        b.type = "button";
        b.className = "varMove";
        b.textContent = m.san;
        b.copyTarget = () => ({ sans: loadedGame.sans.slice(0, line.at).concat(line.sans.slice(0, m.ply)), fen: line.fens[m.ply] });
        if (!line.preview) { b.line = line; b.ply = m.ply; }
        if (line === active && variation.idx === m.ply) b.classList.add("current");
        b.addEventListener("click", () => {
          azViewPly = line.at;
          if (line.preview) { variation.idx = m.ply; renderAnalyzeBoard(); }
          else setFreeVariation({ fens: line.fens.slice(), ucis: line.ucis.slice(), sans: line.sans.slice(), idx: m.ply });
        });
        li.append(b);
      });
    });
    if (!line.preview) {
      const x = document.createElement("button");
      x.type = "button";
      x.className = "varDelete";
      x.textContent = "✕";
      x.setAttribute("aria-label", "Delete this line");
      x.addEventListener("click", () => {
        savedLines = savedLines.filter((l) => l !== line);
        if (line === active) exitVariation();
        else renderAnalyzeBoard();
      });
      li.append(x);
    }
    const replaced = list.querySelector(`.move-san[data-ply="${line.at + 1}"]`)?.closest(".move-row");
    if (replaced) replaced.after(li);
    else list.append(li);
  }
}

function pgnUpTo(sans) {
  const start = loadedGame.startFen;
  const tags = start && start !== STANDARD_FEN ? `[SetUp "1"]\n[FEN "${start}"]\n\n` : "";
  const moves = movePairs(sans, start).map((r) => (r.white ? `${r.num}. ${r.white.san}` : `${r.num}...`)
    + (r.black ? ` ${r.black.san}` : ""));
  return `${tags}${moves.join(" ")} *`;
}

const MENU_ICONS = {
  check: "M5 12l5 5L20 7",
  copy: "M9 5H6v16h12V5h-3M9 3h6v4H9z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
};

// the abandoned game moves become a variation, so nothing is lost
function makeMainLine(line) {
  const game = loadedGame, at = line.at;
  const cut = (k) => ({ sans: game.sans.slice(at, k), ucis: game.ucis.slice(at, k), fens: game.fens.slice(at, k) });
  const old = cut();
  const branch = at ? game.fens[at - 1] : game.startFen;
  const kept = savedLines.filter((l) => l !== line && l.at <= at);
  if (old.sans.length) kept.push({ at, sans: old.sans, ucis: old.ucis, fens: [branch, ...old.fens] });
  for (const l of savedLines.filter((l) => l !== line && l.at > at)) {
    const head = cut(l.at);
    kept.push({ at, sans: head.sans.concat(l.sans), ucis: head.ucis.concat(l.ucis), fens: [branch, ...head.fens, ...l.fens.slice(1)] });
  }
  const sans = game.sans.slice(0, at).concat(line.sans);
  loadAnalysisGame({
    ...game,
    sans,
    ucis: game.ucis.slice(0, at).concat(line.ucis),
    fens: game.fens.slice(0, at).concat(line.fens.slice(1)),
    headers: game.headers?.filter(([k]) => k !== "Result"),
    clocks: null,
  });
  savedLines = kept.slice(-MAX_SAVED_LINES);
  az.pgnInput.value = pgnUpTo(sans);
  az.practiceBtn.style.display = "none";
  azGoToPly(at + 1);
  renderAnalyzeBoard();
  az.moveList.querySelector(".varLine:last-of-type")?.scrollIntoView({ block: "nearest" });
}

function deleteFrom(line, ply) {
  const gone = line.ucis.slice(0, ply);
  const onBoard = variation && branchPly(variation.fens[0]) === line.at && isPrefix(gone, variation.ucis);
  const trimmed = savedLines.map((l) => (l.at === line.at && isPrefix(gone, l.ucis)
    ? { at: l.at, sans: l.sans.slice(0, ply - 1), ucis: l.ucis.slice(0, ply - 1), fens: l.fens.slice(0, ply) }
    : l));
  savedLines = [];
  trimmed.filter((l) => l.sans.length).forEach((l) => {
    if (savedLines.some((k) => k.at === l.at && isPrefix(l.ucis, k.ucis))) return;
    savedLines = savedLines.filter((k) => !(k.at === l.at && isPrefix(k.ucis, l.ucis)));
    savedLines.push(l);
  });
  if (onBoard) exitVariation();
  else renderAnalyzeBoard();
}

let moveMenu = null;
function closeMoveMenu() {
  moveMenu?.remove();
  moveMenu = null;
}

function menuItem(icon, label, onClick) {
  const b = Object.assign(document.createElement("button"), { type: "button" });
  b.setAttribute("role", "menuitem");
  b.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${MENU_ICONS[icon]}"/></svg><span>${label}</span>`;
  b.addEventListener("click", () => onClick(b));
  return b;
}

function copyItem(label, text) {
  return menuItem("copy", label, async (b) => {
    try {
      await clip.write(text);
      b.lastChild.textContent = "Copied!";
      setTimeout(closeMoveMenu, 700);
    } catch {
      closeMoveMenu();
      window.prompt(label, text);
    }
  });
}

function openMoveMenu(x, y, { sans, fen, line, ply }) {
  closeMoveMenu();
  moveMenu = Object.assign(document.createElement("div"), { className: "moveMenu" });
  moveMenu.setAttribute("role", "menu");
  const last = movePairs(sans, loadedGame.startFen).at(-1);
  const title = last.black ? `${last.num}… ${last.black.san}` : `${last.num}. ${last.white.san}`;
  moveMenu.append(Object.assign(document.createElement("div"), { className: "moveMenuTitle", textContent: title }));
  const run = (fn) => () => { closeMoveMenu(); fn(); };
  if (line && !analyzingGame) moveMenu.append(menuItem("check", "Make main line", run(() => makeMainLine(line))));
  moveMenu.append(copyItem(line ? "Copy variation PGN" : "Copy PGN to here", pgnUpTo(sans)), copyItem("Copy FEN", fen));
  if (line) moveMenu.append(menuItem("trash", "Delete from here", run(() => deleteFrom(line, ply))));
  document.body.append(moveMenu);
  const { offsetWidth: w, offsetHeight: h } = moveMenu;
  moveMenu.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`;
  moveMenu.style.top = `${Math.max(8, y + h > innerHeight - 8 ? y - h : y)}px`;
  moveMenu.querySelector("button").focus();
}

// long-press on Android fires contextmenu too
az.moveList.addEventListener("contextmenu", (e) => {
  const el = e.target.closest(".varMove, .move-san[data-ply]");
  if (!el || !loadedGame) return;
  e.preventDefault();
  const ply = Number(el.dataset.ply);
  openMoveMenu(e.clientX, e.clientY, el.copyTarget
    ? { ...el.copyTarget(), line: el.line, ply: el.ply }
    : { sans: loadedGame.sans.slice(0, ply), fen: loadedGame.fens[ply - 1] });
});
document.addEventListener("pointerdown", (e) => { if (moveMenu && !moveMenu.contains(e.target)) closeMoveMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMoveMenu(); });
window.addEventListener("resize", closeMoveMenu);

function setFreeVariation(v) {
  v.free = true;
  v.ply = -1;
  v.m = { fenBefore: v.fens[0], bestLineSan: v.sans };
  variation = v;
  rememberLine(v);
  renderAnalyzeBoard();
}

function playFreeMove(fen, mv) {
  // replaying the game move stays on the main line instead of branching
  if (!variation && loadedGame?.ucis[azViewPly] === mv.uci) {
    azGoToPly(azViewPly + 1);
    return;
  }
  let v;
  if (!variation) {
    v = { fens: [fen], ucis: [], sans: [], idx: 0 };
  } else {
    // an engine-line preview becomes the user's own line from the current point
    const sans = variation.sans || (variation.m && variation.m.bestLineSan) || [];
    v = {
      fens: variation.fens.slice(0, variation.idx + 1),
      ucis: variation.ucis.slice(0, variation.idx),
      sans: sans.slice(0, variation.idx),
      idx: variation.idx,
    };
    // playing the move already on the board just steps forward
    if (variation.ucis[variation.idx] === mv.uci) {
      v = { fens: variation.fens.slice(), ucis: variation.ucis.slice(), sans: sans.slice(), idx: variation.idx + 1 };
      setFreeVariation(v);
      return;
    }
  }
  v.fens.push(mv.fen);
  v.ucis.push(mv.uci);
  v.sans.push(mv.san);
  v.idx = v.fens.length - 1;
  setFreeVariation(v);
}

function startEngineLine(fen, line, n) {
  setFreeVariation({ fens: [fen].concat(line.fens), ucis: line.ucis.slice(), sans: line.sans.slice(), idx: n });
}

function formatEngineEval(line) {
  if (line.mate !== null && line.mate !== undefined) return line.mate === 0 ? "#" : `#${line.mate}`;
  const pawns = (line.scoreCp || 0) / 100;
  return (pawns > 0 ? "+" : "") + pawns.toFixed(2);
}

function engineSideAhead(line) {
  if (line.mate !== null && line.mate !== undefined) return line.mate >= 0 ? "white" : "black";
  return (line.scoreCp || 0) >= 0 ? "white" : "black";
}

// Share of the bar given to White, using the same curve as the grading.
function engineWhiteShare(line) {
  if (line.mate !== null && line.mate !== undefined) return line.mate >= 0 ? 100 : 0;
  return 100 / (1 + Math.exp(-0.004 * (line.scoreCp || 0)));
}

// The position the board is showing right now, in analysis or practice mode.
function engPosition() {
  if (!puzzleMode) return analyzeView().fen;
  return puzzleCurFen();
}

function redrawBoardForEngine() {
  if (puzzleMode) renderPuzzleBoard(puzzleFlip());
  else renderAnalyzeBoard();
}

function engMessage(text) {
  eng.note.textContent = text;
}

function renderEngineLines(fen, lines) {
  eng.list.textContent = "";
  lines.forEach((line) => {
    const row = document.createElement("div");
    row.className = "engLine";
    const chip = document.createElement("span");
    chip.className = `engChip ${engineSideAhead(line)}`;
    chip.textContent = formatEngineEval(line);
    const moves = document.createElement("span");
    moves.className = "lineMoves";
    renderLineChips(moves, { fenBefore: fen, bestLineSan: line.sans }, (n) => {
      if (puzzleMode) startPuzzleEngineLine(line, n);
      else startEngineLine(fen, line, n);
    });
    row.appendChild(chip);
    row.appendChild(moves);
    eng.list.appendChild(row);
  });

  const top = lines[0];
  eng.score.textContent = formatEngineEval(top);
  eng.score.className = `engChip engScore ${engineSideAhead(top)}`;
  eng.barFill.style.width = `${engineWhiteShare(top).toFixed(1)}%`;
}

function engSetStatus(depth, searching) {
  eng.status.textContent = searching ? `depth ${depth}…` : `depth ${depth}`;
  eng.body.classList.toggle("busy", searching);
}

async function engRefresh() {
  if (!eng.enable.checked) {
    engToken++;
    engKey = null;
    engLive = null;
    eng.body.style.display = "none";
    engMessage("");
    return;
  }
  if (puzzleMode && !puzzleLocked) {
    // keeps the answer hidden until the puzzle is solved or revealed
    engToken++;
    engKey = null;
    engLive = null;
    eng.body.style.display = "none";
    engMessage("The engine unlocks once you solve the puzzle or reveal the answer.");
    return;
  }
  if (analyzingGame) {
    engToken++;
    engKey = null;
    engMessage("Waiting for the game analysis to finish…");
    return;
  }

  const fen = engPosition();
  const target = ENG_DEPTH;
  const count = parseInt(eng.lines.value, 10);
  const key = `${fenKey(fen)}|${target}|${count}`;
  if (key === engKey) return;
  engKey = key;
  const token = ++engToken;

  const cached = engCache.get(key);
  if (cached) {
    engLive = { key: fenKey(fen), lines: cached };
    showEngineResult(fen, cached, target, target, token);
    return;
  }

  const seed = engSeed.get(fenKey(fen));
  if (seed && seed.depth >= target && seed.lines.length >= count) {
    engCache.set(key, seed.lines);
    engLive = { key: fenKey(fen), lines: seed.lines };
    showEngineResult(fen, seed.lines, target, target, token);
    return;
  }
  if (seed) {
    engLive = { key: fenKey(fen), lines: seed.lines };
    showEngineResult(fen, seed.lines, seed.depth, target, token);
  } else if (eng.body.style.display === "none") engMessage("Thinking…");
  else eng.body.classList.add("busy");
  await new Promise((r) => setTimeout(r, ENG_DEBOUNCE_MS));
  if (token !== engToken) return;

  if (!(await ensureStockfish())) {
    if (token === engToken) engMessage(az.analyzeStatus.textContent);
    return;
  }

  const depths = target > 10 && !(seed && seed.depth >= 10) ? [10, target] : [target];
  for (const depth of depths) {
    if (token !== engToken) return;
    let lines;
    try {
      lines = await invoke("engine_lines", { fen, depth, multipv: count });
    } catch (err) {
      if (token === engToken) {
        eng.body.style.display = "none";
        engMessage("Engine failed: " + err);
      }
      return;
    }
    if (token !== engToken) return;
    engLive = { key: fenKey(fen), lines };
    if (depth === target) engCache.set(key, lines);
    lines.forEach((l) => engSeedLine(fen, l, depth));
    showEngineResult(fen, lines, depth, target, token);
  }
}

function showEngineResult(fen, lines, depth, target, token) {
  if (token !== engToken) return;
  if (!lines.length || !lines[0].ucis.length) {
    eng.body.style.display = "none";
    engMessage("No moves to analyze here — the game is over.");
    return;
  }
  engMessage("");
  eng.body.style.display = "block";
  renderEngineLines(fen, lines);
  engSetStatus(depth, depth < target);
  // arrows depend on the result; the key guard stops this from restarting the search
  redrawBoardForEngine();
}

eng.enable.addEventListener("change", () => {
  engKey = null;
  engRefresh();
  if (!eng.enable.checked) {
    redrawBoardForEngine();
    invoke("release_stockfish").catch(() => {});
  }
});
eng.lines.addEventListener("change", () => { engKey = null; engRefresh(); });
eng.arrows.addEventListener("change", redrawBoardForEngine);

// engEnable / hiEnable are hidden inputs other code still reads, so the chips drive them.
const ARROW_PREF_KEY = "maia3.arrows"; // only Review is saved; the engines start off
const arrowChips = [
  { input: eng.arrows, feature: eng.enable },
  { input: hi.arrows, feature: hi.enable },
  { input: az.arrowReview, feature: null },
];
function syncArrowChips() {
  for (const c of arrowChips) if (c.feature) c.input.checked = c.feature.checked;
}
try {
  const saved = JSON.parse(localStorage.getItem(ARROW_PREF_KEY));
  if (saved && typeof saved.review === "boolean") az.arrowReview.checked = saved.review;
} catch {}
for (const c of arrowChips) {
  c.input.addEventListener("change", () => {
    if (c.feature) {
      c.feature.checked = c.input.checked;
      c.feature.dispatchEvent(new Event("change"));
      syncArrowChips();
      return;
    }
    try { localStorage.setItem(ARROW_PREF_KEY, JSON.stringify({ review: az.arrowReview.checked })); } catch {}
    if (!puzzleMode) renderAnalyzeBoard();
  });
}
syncArrowChips();
function exitVariation() {
  // engine and game lines go back to the reviewed move, not the position before it
  if (variation.ply >= 0) azViewPly = variation.ply + 1;
  variation = null;
  renderAnalyzeBoard();
}
az.variationExitBtn.addEventListener("click", exitVariation);

function reviewedPly() {
  if (variation) return variation.ply;
  return analysis ? azViewPly - 1 : -1;
}
az.bestLineBtn.addEventListener("click", () => startVariation(reviewedPly(), 1));
// idx 2 lands on the reply to the game move
az.playedLineBtn.addEventListener("click", () => startPlayedVariation(reviewedPly(), 2));
az.moveRetryBtn.addEventListener("click", () => startRetry(analysis[reviewedPly()]));

function renderMoveCard() {
  const i = reviewedPly();
  const m = i >= 0 ? analysis[i] : null;
  az.variationBar.style.display = variation || m ? "flex" : "none";
  az.variationExitBtn.hidden = !variation;
  az.variationActions.hidden = !m;
  az.variationLine.hidden = !variation;

  az.variationTitle.textContent = m ? "" : "Your line — move a piece to branch off";
  az.variationNote.textContent = "";
  if (m) {
    const grade = displayGrade(i);
    const chip = document.createElement("span");
    chip.className = `gradeChip ${gradeClass(grade)}`;
    const name = document.createElement("span");
    name.className = gradeClass(grade);
    name.textContent = EVAL_GRADE_NAME[grade];
    const swing = document.createElement("span");
    swing.className = "evalMuted";
    swing.textContent = ` ${evalLabel(m.evalBeforeCp, m.mateBefore)} → ${evalLabel(m.evalAfterCp, m.mateAfter)}`;
    az.variationTitle.append(chip, `${moveLabel(i)} `, name, swing);

    const otherBest = Boolean(m.bestMoveSan) && m.bestMoveSan !== m.san && !answerHidden(m);
    // the move is only spelled out when there is no line to play
    if (otherBest && !hasClickableLine(m)) az.variationNote.textContent = `Best was ${m.bestMoveSan}`;
    az.variationNote.append(...tacticTags(m, answerHidden(m)));
    az.bestLineBtn.textContent = "Show answer";
    az.bestLineBtn.hidden = !m.bestMoveSan || m.bestMoveSan === m.san || !hasClickableLine(m);
    az.bestLineBtn.classList.toggle("active", Boolean(variation && !variation.played));
    az.playedLineBtn.hidden = !hasPlayedLine(m);
    az.playedLineBtn.textContent = "See reply";
    az.playedLineBtn.classList.toggle("active", Boolean(variation && variation.played));
    az.moveRetryBtn.hidden = !m.bestMoveUci || (isPositiveGrade(m.grade) && !m.missedChance);
  }
  az.variationNote.hidden = !az.variationNote.textContent;

  if (variation) {
    renderLineChips(az.variationLine, variation.m, (n) => { variation.idx = n; renderAnalyzeBoard(); });
    setActiveChip(az.variationLine, variation.idx);
  }
}

function tacticTags(m, hideMissed) {
  const tags = [];
  const add = (text) => {
    const tag = document.createElement("span");
    tag.className = "tacticTag";
    tag.textContent = text[0].toUpperCase() + text.slice(1);
    tags.push(tag);
  };
  // analyses saved before tactics existed have neither field
  const best = (m.bestTactic || []).join(" + ");
  const reply = (m.replyTactic || []).join(" + ");
  if (best && m.san === m.bestMoveSan) add(best);
  // naming the motif would give away a hidden answer
  else if (best && !hideMissed && (!isPositiveGrade(m.grade) || m.missedChance)) add(`Missed ${best}`);
  if (reply) add(`Allows ${reply}`);
  return tags;
}

function setPane(name) {
  az.tab.dataset.pane = name;
  for (const b of az.paneTabs.querySelectorAll("button")) {
    const on = b.dataset.pane === name;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  }
  az.side.scrollTo({ top: 0 });
}
az.paneTabs.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-pane]");
  if (b) setPane(b.dataset.pane);
});

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (!document.getElementById("analyzeTab").classList.contains("active")) return;
  if (e.target.closest && e.target.closest("input, textarea, select, summary")) return;

  const navTargets = { ArrowLeft: "prev", ArrowRight: "next", Home: "start", End: "end" };
  if (e.key in navTargets) {
    e.preventDefault();
    if (puzzleMode) goPuzzleLine(navTargets[e.key]);
    else azGo(navTargets[e.key]);
    return;
  }
  if (e.key === "Enter" && puzzleMode && puzzleLocked && !e.target.closest("button, a")) {
    e.preventDefault();
    az.puzzleNextBtn.click();
    return;
  }
  if (e.key === "Escape") {
    if (variation) {
      e.preventDefault();
      exitVariation();
    } else if (puzzleMode) {
      e.preventDefault();
      if (puzzleSelected) {
        puzzleSelected = null;
        puzzleLegalTargets = [];
        renderPuzzleBoard(puzzleFlip());
      } else {
        leavePuzzleAtMistake();
      }
    }
    return;
  }
  if (e.key.toLowerCase() === "f") {
    e.preventDefault();
    az.flipBtn.click();
  }
});

// onPick(n): n = moves played from the start of the line
function renderLineChips(container, entry, onPick) {
  container.textContent = "";
  const parts = entry.fenBefore.split(" ");
  let white = parts[1] !== "b";
  let num = parseInt(parts[5], 10) || 1;
  (entry.bestLineSan || []).forEach((san, i) => {
    if (white || i === 0) {
      const n = document.createElement("span");
      n.className = "lineNum";
      n.textContent = white ? `${num}.` : `${num}...`;
      container.appendChild(n);
    }
    const chip = document.createElement("span");
    chip.className = "lineMove";
    chip.dataset.idx = String(i + 1);
    chip.textContent = san;
    chip.title = "Show this position on the board";
    chip.addEventListener("click", (e) => { e.stopPropagation(); onPick(i + 1); });
    container.appendChild(chip);
    if (!white) num += 1;
    white = !white;
  });
}

function setActiveChip(container, idx) {
  container.querySelectorAll(".lineMove[data-idx]").forEach((c) => {
    c.classList.toggle("active", c.dataset.idx === String(idx));
  });
}

function hasClickableLine(m) {
  return !!(m && m.bestLineFens && m.bestLineFens.length && m.bestLineUci && m.bestLineUci.length);
}

function startRetry(m) {
  if (!analysis) return;
  puzzles = [m];
  enterPuzzleMode();
}

function hasPlayedLine(m) {
  return !!(m && m.playedLineFens && m.playedLineFens.length && m.playedLineUci && m.playedLineUci.length);
}

function startPlayedVariation(i, idx) {
  if (puzzleMode || !analysis) return;
  const m = analysis[i];
  if (!hasPlayedLine(m)) return;
  const line = { fenBefore: m.fenBefore, bestLineSan: [m.san].concat(m.playedLineSan) };
  variation = {
    ply: i,
    played: true,
    m: line,
    fens: [m.fenBefore, m.fenAfter].concat(m.playedLineFens),
    ucis: [m.uci].concat(m.playedLineUci),
    idx: Math.max(0, Math.min(idx, m.playedLineFens.length + 1)),
  };
  azViewPly = i;
  renderAnalyzeBoard();
}

function startVariation(i, idx) {
  if (puzzleMode || !analysis) return;
  const m = analysis[i];
  if (!hasClickableLine(m)) return;
  variation = {
    ply: i,
    m,
    fens: [m.fenBefore].concat(m.bestLineFens),
    ucis: m.bestLineUci,
    idx: Math.max(0, Math.min(idx, m.bestLineFens.length)),
  };
  azViewPly = i;
  renderAnalyzeBoard();
}

// In practice, flip inverts the side-to-move orientation instead of touching the review board
az.flipBtn.addEventListener("click", () => {
  if (puzzleMode) {
    puzzleFlipInvert = !puzzleFlipInvert;
    renderPuzzleBoard(puzzleFlip());
    return;
  }
  azFlipped = !azFlipped;
  azFlippedByUser = true;
  renderAnalyzeBoard();
  if (analysis) { renderAccuracy(); renderReviewHints(); }
});

function orientAnalyzeBoardForSide() {
  const side = az.sideSelect.value;
  if (side === "white") azFlipped = false;
  else if (side === "black") azFlipped = true;
}

function loadAnalysisGame(game, useSaved = true) {
  loadedGame = game;
  azFlippedByUser = false;
  hiResetForGame();
  analysis = null;
  savedLines = [];
  evalHoverPly = null; // pointerleave doesn't fire while the graph is hidden
  variation = null;
  gradeFilter = null;
  // Games sent from the Play tab know which side the person played; a pasted PGN doesn't, so leave "Both" then.
  az.practiceSideSelect.value = game.myColor === "white" || game.myColor === "black" ? game.myColor : "both";
  azViewPly = game.sans.length;
  az.analyzeBtn.disabled = game.sans.length === 0;
  az.flaggedPanel.style.display = "none";
  az.accuracyPanel.style.display = "none";
  az.controlsPanel.classList.remove("collapsed");
  az.analyzeStatus.textContent = `Loaded ${Math.ceil(game.sans.length / 2)} moves. Tap Analyze to grade them.`;
  az.moveListPanel.style.display = "block";
  renderAnalyzeMoveList();
  az.tab.classList.add("hasGame");
  setPane("moves");
  azFlipped = game.myColor === "white" || game.myColor === "black" ? game.myColor === "black" : az.sideSelect.value === "black";
  renderAnalyzeBoard();
  drawEvalGraph();
  exitPuzzleMode();
  if (useSaved) applyCachedAnalysis(game);
}

[az.loadPanel, az.controlsPanel].forEach((panel) => {
  panel.querySelector("h2").addEventListener("click", () => panel.classList.toggle("collapsed"));
});

// One [%clk] per ply or nothing, so a PGN with variations or missing clocks can't misalign
function parseClocks(pgn, plies) {
  const clocks = [];
  const re = /\[%clk\s+(\d+):(\d+):(\d+(?:\.\d+)?)\]/g;
  let m;
  while ((m = re.exec(pgn))) clocks.push(+m[1] * 3600 + +m[2] * 60 + +m[3]);
  return clocks.length === plies ? clocks : null;
}

function sideFromHeaders(headers) {
  const names = namesPref.value.split(",").map((n) => n.trim().toLowerCase()).filter(Boolean);
  const sides = ["white", "black"].filter((side) => {
    const header = headers.find(([k]) => k.toLowerCase() === side);
    return header && names.includes(header[1].trim().toLowerCase());
  });
  // both names matching means you played yourself, so there's no side to pick
  return sides.length === 1 ? sides[0] : null;
}

function parseTimeControl(headers) {
  const h = headers.find(([k]) => k === "TimeControl");
  const m = h && /^(\d+)(?:\+(\d+))?$/.exec(h[1]);
  return m ? { base: +m[1], inc: +(m[2] || 0) } : null;
}

function fmtSecs(s) {
  s = Math.round(s);
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
}

function moveTimeNote(i) {
  const clocks = loadedGame && loadedGame.clocks;
  if (!clocks) return null;
  const tc = loadedGame.timeControl;
  const prev = i >= 2 ? clocks[i - 2] : tc ? tc.base : null;
  const parts = [];
  if (prev !== null) parts.push(`${fmtSecs(Math.max(0, prev + (tc ? tc.inc : 0) - clocks[i]))} spent`);
  parts.push(`${fmtSecs(clocks[i])} left`);
  return parts.join(" · ");
}

az.loadBtn.addEventListener("click", async () => {
  az.loadError.textContent = "";
  const text = az.pgnInput.value.trim();
  if (!text) { az.loadError.textContent = "Paste a PGN first."; return; }
  try {
    const parsed = await invoke("parse_pgn", { pgnText: text });
    loadAnalysisGame({
      startFen: parsed.startFen, sans: parsed.sans, fens: parsed.fens, ucis: parsed.ucis,
      myColor: sideFromHeaders(parsed.headers), headers: parsed.headers, extraGames: parsed.extraGames,
      clocks: parseClocks(text, parsed.sans.length), timeControl: parseTimeControl(parsed.headers),
    });
    saveImportedGame(text, parsed);
  } catch (err) {
    az.loadError.textContent = String(err);
  }
});

async function ensureStockfish() {
  if (stockfishStarted) return true;
  try {
    if (!(await invoke("stockfish_running"))) await invoke("start_stockfish");
    stockfishStarted = true;
    return true;
  } catch (err) {
    az.analyzeStatus.textContent = "Stockfish isn't available: " + err;
    return false;
  }
}

az.analyzeBtn.addEventListener("click", async () => {
  if (analyzingGame) {
    az.analyzeBtn.disabled = true;
    invoke("cancel_analysis").catch(() => {});
    return;
  }
  if (!loadedGame || loadedGame.sans.length === 0) return;
  az.analyzeBtn.disabled = true;
  az.analyzeStatus.textContent = "Checking Stockfish…";
  const ok = await ensureStockfish();
  if (!ok) { az.analyzeBtn.disabled = false; return; }

  az.analyzeStatus.textContent = "Analyzing… this can take a while at higher depth.";
  analyzingGame = true;
  az.analyzeBtn.textContent = "Cancel";
  az.analyzeBtn.disabled = false;
  engRefresh();
  const analysisDepthUsed = parseInt(az.depthSelect.value, 10);
  const total = loadedGame.sans.length, startedAt = Date.now();
  const poll = setInterval(async () => {
    try {
      const done = await invoke("analysis_progress");
      if (!analyzingGame || done === 0) return;
      const left = done >= 3 ? ` · about ${fmtSecs((((Date.now() - startedAt) / done) * (total - done)) / 1000)} left` : "";
      az.analyzeStatus.textContent = `Analyzing… move ${Math.ceil(done / 2)} of ${Math.ceil(total / 2)}${left}`;
    } catch {}
  }, 500);
  try {
    analysis = await invoke("analyze_moves", {
      sans: loadedGame.sans,
      startFen: loadedGame.startFen,
      depth: analysisDepthUsed,
      multipv: analyzeOpts.lines,
      moveTimeSecs: analyzeOpts.capSecs,
    });
    analysisDepth = analysisDepthUsed;
    analysisLines = analyzeOpts.lines;
    cacheAnalysis(loadedGame, analysis, analysisDepthUsed, analysisLines);
    az.analyzeStatus.textContent = analyzedStatus();
    renderAnalyzeMoveList();
    renderFlaggedList();
    renderAccuracy();
    drawEvalGraph();
    az.moveListPanel.style.display = "block";
    az.flaggedPanel.style.display = "block";
    az.controlsPanel.classList.add("collapsed");
    if (!puzzleMode) openAtFirstMistake();
  } catch (err) {
    az.analyzeStatus.textContent = String(err) === "cancelled" ? "Analysis cancelled." : "Analysis failed: " + err;
    applyCachedAnalysis(loadedGame);
  } finally {
    clearInterval(poll);
    analyzingGame = false;
    az.analyzeBtn.textContent = "Analyze game";
    az.analyzeBtn.disabled = false;
    engRefresh();
  }
});

function gradeClass(grade) { return "grade-" + grade; }
// no "better move" hint for either — both are already the top choice
function isPositiveGrade(grade) { return ["good", "best", "onlymove", "brilliant"].includes(grade); }

function renderAnalyzeMoveList() {
  const list = az.moveList;
  list.innerHTML = "";
  if (loadedGame.sans.length === 0) {
    const empty = document.createElement("li");
    empty.className = "move-empty";
    empty.textContent = "No moves.";
    list.appendChild(empty);
    return;
  }
  const side = az.sideSelect.value;
  movePairs(loadedGame.sans, loadedGame.startFen).forEach((row) => {
    const li = document.createElement("li");
    li.className = "move-row";
    const numEl = document.createElement("span");
    numEl.className = "move-num";
    numEl.textContent = `${row.num}.`;
    li.appendChild(numEl);
    [row.white, row.black].forEach((m, i) => {
      const cell = document.createElement("span");
      cell.className = "move-san";
      if (!m) {
        cell.classList.add("empty");
        cell.textContent = i === 0 ? "…" : "";
      } else {
        const graded = analysis && analysis[m.ply - 1];
        if (graded && (side === "both" || side === sideToMove(graded.fenBefore))) {
          const shown = displayGrade(m.ply - 1);
          // symbols, not just colour, for the moves worth stopping at
          const notable = !["good", "best", "book"].includes(shown);
          const chip = document.createElement(notable ? "img" : "span");
          chip.className = notable ? "moveGradeIcon" : `gradeChip ${gradeClass(shown)}`;
          if (notable) { chip.src = GRADE_BADGE_ICON[shown]; chip.alt = EVAL_GRADE_NAME[shown]; }
          chip.title = EVAL_GRADE_NAME[shown] ?? shown;
          cell.appendChild(chip);
        }
        cell.append(m.san);
        const tags = graded && (side === "both" || side === sideToMove(graded.fenBefore)) ? tacticTags(graded, answerHidden(graded)) : [];
        if (tags.length) {
          const name = document.createElement("small");
          name.className = "moveTactic";
          name.textContent = tags.map((t) => t.textContent).join(", ");
          cell.append(name);
        }
        cell.dataset.ply = String(m.ply);
        cell.addEventListener("click", () => azGoToPly(m.ply));
      }
      li.appendChild(cell);
    });
    list.appendChild(li);
  });
  highlightCurrentMove();
}
az.sideSelect.addEventListener("change", () => {
  orientAnalyzeBoardForSide();
  azFlippedByUser = az.sideSelect.value !== "both";
  if (analysis) { az.practiceSideSelect.value = az.sideSelect.value; renderAnalyzeMoveList(); renderAccuracy(); renderFlaggedList(); }
  if (!puzzleMode) renderAnalyzeBoard();
});

function highlightCurrentMove() {
  renderVariationLines();
  az.moveList.querySelectorAll(".move-san[data-ply]").forEach((cell) => {
    cell.classList.toggle("current", !variation && cell.dataset.ply === String(azViewPly));
  });
  const cur = az.moveList.querySelector(".move-san.current, .varMove.current");
  if (!cur) return;
  const lr = az.moveList.getBoundingClientRect();
  const cr = cur.getBoundingClientRect();
  if (getComputedStyle(az.moveList).display === "flex") az.moveList.scrollLeft += cr.left - lr.left - (lr.width - cr.width) / 2;
  else if (cr.top < lr.top) az.moveList.scrollTop -= lr.top - cr.top;
  else if (cr.bottom > lr.bottom) az.moveList.scrollTop += cr.bottom - lr.bottom;
}

az.evalToggle.addEventListener("click", () => {
  const folded = az.evalBox.classList.toggle("folded");
  az.evalToggle.setAttribute("aria-expanded", String(!folded));
  az.evalToggle.setAttribute("aria-label", folded ? "Show evaluation graph" : "Hide evaluation graph");
});

az.movesToggle.addEventListener("click", () => {
  const open = az.moveListPanel.classList.toggle("open");
  az.movesToggle.setAttribute("aria-expanded", String(open));
  az.movesToggle.setAttribute("aria-label", open ? "Hide all moves" : "Show all moves");
  highlightCurrentMove();
});

az.flaggedHeading.addEventListener("click", () => az.flaggedPanel.classList.toggle("listCollapsed"));

// the rest sit behind a button so a game with many mistakes doesn't bury the big ones
const KEY_MOMENT_LIMIT = 3;

// Rule of thumb, not measured: a long think is 3x the median move time and at least 20s.
// Quiet: several moves within the engine's margin, nothing went wrong, and no capture or check on either side.
function timeSummary() {
  const clocks = loadedGame && loadedGame.clocks;
  if (!clocks) return [];
  const tc = loadedGame.timeControl;
  const want = az.sideSelect.value;
  const mine = mySide();
  const lines = [];
  for (const [side, parity] of [["White", 0], ["Black", 1]]) {
    if (want !== "both" && want !== side.toLowerCase()) continue;
    const moves = [];
    for (let i = parity; i < clocks.length; i += 2) {
      const prev = i >= 2 ? clocks[i - 2] : tc ? tc.base : null;
      if (prev !== null) moves.push({ i, t: Math.max(0, prev + (tc ? tc.inc : 0) - clocks[i]) });
    }
    if (moves.length < 8) continue;
    const sorted = moves.map((x) => x.t).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const total = sorted.reduce((a, b) => a + b, 0);
    const sharp = (i) => /[x+#]/.test(analysis[i].san) || (i > 0 && /[x+#]/.test(analysis[i - 1].san));
    const burned = moves.filter(({ i, t }) => {
      const m = analysis[i];
      return t >= Math.max(20, 3 * median) && !sharp(i) && !["onlymove", "mistake", "blunder"].includes(m.grade)
        && (m.acceptableMoves || []).length >= 2;
    });
    if (burned.length === 0) continue;
    const used = burned.reduce((a, b) => a + b.t, 0);
    const nums = burned.slice(0, 5).map(({ i }) => Math.floor(i / 2) + 1).join(", ");
    const own = mine === side.toLowerCase();
    let line = `${burned.length} long think${burned.length === 1 ? "" : "s"} in quiet positions `
      + `(moves ${nums}) took ${fmtSecs(used)}, ${Math.round((100 * used) / total)}% of ${own ? "your" : "their"} time.`;
    const bad = analysis.filter((m, i) => i % 2 === parity && (m.grade === "mistake" || m.grade === "blunder"));
    if (bad.length) {
      const left = bad.reduce((a, m) => a + clocks[m.ply], 0) / bad.length;
      line += ` ${own ? "Your" : "Their"} ${bad.length} mistake${bad.length === 1 ? "" : "s"} came with ${fmtSecs(left)} left on average.`;
    }
    lines.push({ tag: `Clock · ${side}`, text: line });
  }
  return lines;
}

let openingCache = { game: null, found: null };
function openingFound() {
  if (openingCache.game !== loadedGame) {
    const found = loadedGame.startFen === STANDARD_FEN ? findOpening(loadedGame.fens) : null;
    openingCache = { game: loadedGame, found };
  }
  return openingCache.found;
}

// Moves up to the last named position are theory; only the unremarkable grades give way to "book".
function displayGrade(i) {
  const m = analysis[i];
  const found = loadedGame && openingFound();
  return found && i < found.book && ["good", "best", "onlymove", "brilliant"].includes(m.grade) ? "book" : m.grade;
}

function moveLabel(i) {
  return `${Math.floor(i / 2) + 1}${i % 2 === 0 ? "." : "..."} ${analysis[i].san}`;
}

function analyzedStatus(suffix = "") {
  const found = loadedGame && openingFound();
  return found ? `${found.name} (${found.eco})` : `Analyzed ${Math.ceil(analysis.length / 2)} moves${suffix}.`;
}

function renderReviewHints() {
  az.reviewHints.textContent = "";
  for (const { tag, text } of timeSummary().filter(Boolean)) {
    const note = document.createElement("div");
    note.className = "reviewNote";
    const label = document.createElement("span");
    label.className = "reviewTag";
    label.textContent = tag;
    note.append(label, text);
    az.reviewHints.appendChild(note);
  }
}

function openAtFirstMistake() {
  const first = analysis.findIndex((m) => (m.grade === "mistake" || m.grade === "blunder" || m.missedChance)
    && (az.sideSelect.value === "both" || sideToMove(m.fenBefore) === az.sideSelect.value));
  variation = null;
  azViewPly = first + 1;
  renderAnalyzeBoard();
}

function renderFlaggedList() {
  az.flaggedList.innerHTML = "";
  renderReviewHints();
  const want = az.sideSelect.value;
  const flagged = analysis
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => (m.grade === "mistake" || m.grade === "blunder" || m.missedChance)
      && (want === "both" || sideToMove(m.fenBefore) === want))
    .sort((a, b) => (b.m.lossWc || 0) - (a.m.lossWc || 0));
    az.flaggedPanel.classList.remove("listCollapsed");
  az.flaggedCount.textContent = flagged.length > KEY_MOMENT_LIMIT
    ? `(top ${KEY_MOMENT_LIMIT} of ${flagged.length})`
    : flagged.length ? `(${flagged.length})` : "";

  if (flagged.length === 0) {
    az.flaggedList.innerHTML = `<div class="emptyHint">No mistakes or blunders flagged${want === "both" ? "" : ` for ${want}`} — nice game!</div>`;
    updatePracticeControls();
    return;
  }

  const extra = [];
  for (const [rank, { m, i }] of flagged.entries()) {
    const num = Math.floor(i / 2) + 1;
    const mover = sideToMove(m.fenBefore);
    const label = mover === "white" ? `${num}.` : `${num}...`;
    const clickable = hasClickableLine(m);
    const div = document.createElement("div");
    div.className = "flaggedItem";
    // ranked by severity for the cutoff, shown in game order like Previous/Next
    div.style.order = i;

    const head = document.createElement("div");
    head.className = "head";
    const tag = document.createElement("span");
    tag.className = `sideTag ${mover}`;
    tag.textContent = mover === "white" ? "White" : "Black";
    const moveText = document.createElement("span");
    moveText.textContent = `${label} ${m.san}`;
    const pill = document.createElement("span");
    pill.className = `pill ${gradeClass(m.grade)}`;
    pill.textContent = m.grade[0].toUpperCase() + m.grade.slice(1);
    head.append(tag, " ", moveText, pill);
    if (m.missedChance) {
      const miss = document.createElement("span");
      miss.className = `pill ${gradeClass(m.grade)}`;
      miss.textContent = "Missed chance";
      miss.title = "The opponent's last move was a mistake and this move didn't take advantage of it";
      head.append(miss);
    }
    if (m.bestMoveUci) {
      const retry = document.createElement("button");
      retry.className = "small";
      retry.style.marginLeft = "8px";
      retry.textContent = "Retry";
      retry.addEventListener("click", (e) => {
        e.stopPropagation();
        startRetry(m);
      });
      head.append(retry);
    }
    div.appendChild(head);
    const timeNote = moveTimeNote(i);
    if (timeNote) {
      const timeLine = document.createElement("div");
      timeLine.textContent = `— ${timeNote}`;
      div.appendChild(timeLine);
    }

    const better = document.createElement("div");
    better.className = "better";
    if (m.bestMoveSan) {
      better.appendChild(document.createTextNode("— better was "));
      const b = document.createElement(clickable ? "span" : "b");
      b.textContent = m.bestMoveSan;
      if (clickable) {
        b.className = "lineMove bestMove";
        b.title = "Show the better move on the board";
        b.addEventListener("click", (e) => { e.stopPropagation(); startVariation(i, 1); });
      }
      better.appendChild(b);
    }
    div.appendChild(better);
    const tags = tacticTags(m);
    if (tags.length) {
      const tacticLine = document.createElement("div");
      tacticLine.className = "tactics";
      tacticLine.append(...tags);
      div.appendChild(tacticLine);
    }

    div.addEventListener("click", () => azGoToPly(i + 1));
    if (rank >= KEY_MOMENT_LIMIT) {
      div.hidden = true;
      extra.push(div);
    }
    az.flaggedList.appendChild(div);
  }

  if (extra.length) {
    const more = document.createElement("button");
    more.className = "small wide";
    more.style.order = analysis.length;
    more.textContent = `Show ${extra.length} smaller mistakes`;
    more.addEventListener("click", () => {
      extra.forEach((d) => { d.hidden = false; });
      more.remove();
    });
    az.flaggedList.appendChild(more);
  }

  updatePracticeControls();
}

let allPuzzles = [];
let puzzles = [];
function updatePracticeControls() {
  allPuzzles = analysis
    .filter((m) => (m.grade === "mistake" || m.grade === "blunder") && m.bestMoveUci);
  for (const opt of az.practiceSideSelect.options) {
    opt.disabled = opt.value !== "both" && !allPuzzles.some((m) => sideToMove(m.fenBefore) === opt.value);
  }
  if (az.practiceSideSelect.selectedOptions[0]?.disabled) az.practiceSideSelect.value = "both";
  const side = az.practiceSideSelect.value;
  puzzles = allPuzzles.filter((m) => side === "both" || sideToMove(m.fenBefore) === side);
  if (allPuzzles.length === 0) {
    az.practiceSideRow.style.display = "none";
    az.practiceBtn.style.display = "none";
    return;
  }
  az.practiceSideRow.style.display = "flex";
  az.practiceBtn.style.display = "inline-block";
  az.practiceBtn.disabled = puzzles.length === 0;
  az.practiceBtn.textContent = puzzles.length > 0
    ? `Practice ${puzzles.length} mistake${puzzles.length === 1 ? "" : "s"}` : "No mistakes for this side";
}
az.practiceSideSelect.addEventListener("change", () => {
  updatePracticeControls();
  if (!puzzleMode) return;
  if (puzzles.length > 0) enterPuzzleMode(); else exitPuzzleMode();
});
az.practiceBtn.addEventListener("click", () => enterPuzzleMode());
