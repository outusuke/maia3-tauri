const els = {
  board: document.getElementById("board"),
  status: document.getElementById("status-line"),
  moveList: document.getElementById("move-list"),
  movesToggle: document.getElementById("moves-toggle"),
  startBtn: document.getElementById("start-btn"),
  flipBtn: document.getElementById("flip-btn"),
  resignBtn: document.getElementById("resign-btn"),
  drawBtn: document.getElementById("draw-btn"),
  offerBar: document.getElementById("offer-bar"),
  offerText: document.getElementById("offer-text"),
  offerYes: document.getElementById("offer-yes"),
  offerNo: document.getElementById("offer-no"),
  analyzeThisBtn: document.getElementById("analyze-this-btn"),
  sideSelect: document.getElementById("side-select"),
  timeSelect: document.getElementById("time-select"),
  activeModelName: document.getElementById("active-model-name"),
  noModelHint: document.getElementById("no-model-hint"),
  modelSelect: document.getElementById("model-select"),
  eloSlider: document.getElementById("elo-slider"),
  eloValue: document.getElementById("elo-value"),
  eloBlackSlider: document.getElementById("elo-black-slider"),
  eloBlackValue: document.getElementById("elo-black-value"),
  blackField: document.getElementById("black-field"),
  oppoField: document.getElementById("oppo-field"),
  pauseBtn: document.getElementById("pause-btn"),
  oppoAuto: document.getElementById("oppo-auto"),
  oppoSlider: document.getElementById("oppo-slider"),
  oppoValue: document.getElementById("oppo-value"),
  temperatureSlider: document.getElementById("temperature-slider"),
  temperatureValue: document.getElementById("temperature-value"),
  topPSlider: document.getElementById("top-p-slider"),
  topPValue: document.getElementById("top-p-value"),
  openingCheckbox: document.getElementById("opening-checkbox"),
  slipsCheckbox: document.getElementById("slips-checkbox"),
  helpToast: document.getElementById("help-toast"),
  promoPicker: document.getElementById("promo-picker"),
  startFenInput: document.getElementById("start-fen-input"),
  clearFenBtn: document.getElementById("clear-fen-btn"),
  fenError: document.getElementById("fen-error"),
  openSetupBtn: document.getElementById("open-setup-btn"),
  undoBtn: document.getElementById("undo-btn"),
  copyPgnBtn: document.getElementById("copy-pgn-btn"),
  historyNotice: document.getElementById("history-notice"),
  goLiveBtn: document.getElementById("go-live-btn"),
  navStart: document.getElementById("nav-start"),
  navPrev: document.getElementById("nav-prev"),
  navNext: document.getElementById("nav-next"),
  navEnd: document.getElementById("nav-end"),
  materialTop: document.getElementById("materialTop"),
  materialBottom: document.getElementById("materialBottom"),
  setupPanel: document.getElementById("setup-panel"),
  advanced: document.getElementById("advanced-settings"),
  advancedSummary: document.getElementById("advanced-summary"),
};

let state = {
  fen: STANDARD_FEN,
  turn: "white",
  status: "not-started",
  winner: null,
  lastMove: null,
  sanHistory: [],
};

let playerColor = "white";
let flipped = false;
let selected = null;
let legalTargets = [];
let engineBusy = false;
let gameStarted = false;
let startFen = STANDARD_FEN;

let selfPlay = false;
let selfPlayPaused = false;
let selfPlayRun = 0;
// idle gap between plies so a core isn't pinned all game
const SELFPLAY_MIN_MS = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function eloOf(color) {
  return parseInt((color === "white" ? els.eloSlider : els.eloBlackSlider).value, 10);
}

// One entry per ply (0 = start), mirrors the backend's game state.
let posHistory = [{ fen: STANDARD_FEN, lastMove: null }];
let viewPly = 0; // index into posHistory currently shown; live = length-1

els.eloSlider.addEventListener("input", () => { els.eloValue.textContent = els.eloSlider.value; });
els.eloBlackSlider.addEventListener("input", () => { els.eloBlackValue.textContent = els.eloBlackSlider.value; });
// null means Maia assumes you are at its own Elo
function oppoElo() { return els.oppoAuto.checked ? null : parseInt(els.oppoSlider.value, 10); }
function syncOppoUI() {
  els.oppoSlider.disabled = els.oppoAuto.checked;
  els.oppoValue.textContent = els.oppoAuto.checked ? "Same as Maia" : els.oppoSlider.value;
}
async function applyEloLive() {
  if (!gameStarted || isGameOver()) return; // pre-game, this just sets the value startGame() will read
  if (selfPlay) return;
  const elo = parseInt(els.eloSlider.value, 10);
  try {
    await invoke("set_engine_elo", { elo, oppoElo: oppoElo() });
    setStatus(`Maia-3 Elo set to ${elo} for the rest of this game.`);
  } catch (err) {
    setStatus(`Could not update Elo: ${err}`);
  }
}
els.eloSlider.addEventListener("change", applyEloLive);
els.oppoSlider.addEventListener("input", syncOppoUI);
els.oppoSlider.addEventListener("change", applyEloLive);
els.oppoAuto.addEventListener("change", () => { syncOppoUI(); applyEloLive(); });
els.temperatureSlider.addEventListener("input", () => { els.temperatureValue.textContent = Number(els.temperatureSlider.value).toFixed(2).replace(/0$/, ""); });
els.topPSlider.addEventListener("input", () => { els.topPValue.textContent = Number(els.topPSlider.value).toFixed(2).replace(/0$/, ""); });
const HELP = {
  temperature: ["Temperature", "How closely Maia sticks to its favorite move. Low plays the top choice almost every time. 1.0 mirrors how real players at this Elo pick moves."],
  topP: ["Top-p", "Drops the least likely moves before Maia picks. Lower cuts obvious blunders. At 1.0 every legal move stays in play."],
  slips: ["Slips under time pressure", "With the clock running down, Maia blunders more often, about 1.5x at half time and over 2x near the end, as real players do. Uses Stockfish while it thinks. Only in timed games."],
  opening: ["Loose opening", "Plays Maia's first 4 moves at temp 1.0 and top-p 1.0, so low temperatures don't open 1.e4 every game. Your settings take over from move 5."],
};
let helpKey = null;
let helpTimer = null;

function hideHelp() {
  helpKey = null;
  els.helpToast.classList.remove("show");
  document.querySelectorAll(".helpBtn").forEach((b) => b.classList.remove("active"));
}

function showHelp(key, ms = 7000) {
  clearTimeout(helpTimer);
  helpKey = key;
  const [title, body] = HELP[key];
  els.helpToast.textContent = `${title}. ${body}`;
  els.helpToast.classList.add("show");
  document.querySelectorAll(".helpBtn").forEach((b) => b.classList.toggle("active", b.dataset.help === key));
  helpTimer = setTimeout(hideHelp, ms);
}

document.querySelectorAll(".helpBtn").forEach((btn) => btn.addEventListener("click", () => {
  if (helpKey === btn.dataset.help) { clearTimeout(helpTimer); hideHelp(); } else showHelp(btn.dataset.help);
}));
[[els.temperatureSlider, "temperature"], [els.topPSlider, "topP"]].forEach(([el, key]) => {
  el.addEventListener("pointerdown", () => showHelp(key, 60000));
  el.addEventListener("pointerup", () => showHelp(key, 2500));
});
els.openingCheckbox.addEventListener("change", () => { if (els.openingCheckbox.checked) showHelp("opening"); });
els.slipsCheckbox.addEventListener("change", () => { if (els.slipsCheckbox.checked) showHelp("slips"); });

els.startBtn.addEventListener("click", startGame);
els.flipBtn.addEventListener("click", () => { flipped = !flipped; renderPlayBoard(); });
els.resignBtn.addEventListener("click", resign);
els.pauseBtn.addEventListener("click", () => {
  if (selfPlayPaused) {
    selfPlayPaused = false;
    if (clock) clock.last += Date.now() - pausedAt;
  } else {
    pausedAt = Date.now();
    selfPlayPaused = true;
  }
  syncPauseBtn();
  if (!isGameOver()) setStatus(statusBanner());
  updateControls();
});
// Android drops the lock whenever the app is hidden, so it is re-requested on return
let wakeLock = null;
let wakeLockPending = false;
async function syncWakeLock() {
  const wanted = selfPlay && gameStarted && !selfPlayPaused && !isGameOver() && !document.hidden;
  if (!wanted) {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if ((wakeLock && !wakeLock.released) || wakeLockPending || !navigator.wakeLock) return;
  wakeLockPending = true;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch (err) {
    console.warn("Could not keep the screen on:", err);
  }
  wakeLockPending = false;
  // the game may have been paused or ended while the request was in flight
  if (wakeLock) syncWakeLock();
}
document.addEventListener("visibilitychange", syncWakeLock);
function syncPauseBtn() { els.pauseBtn.textContent = selfPlayPaused ? "Resume" : "Pause"; }
els.clearFenBtn.addEventListener("click", () => { els.startFenInput.value = ""; hideFenError(); updateAdvancedSummary(); });
els.undoBtn.addEventListener("click", doUndo);
els.copyPgnBtn.addEventListener("click", copyPgn);
function viewMove(ply) {
  viewPly = Math.max(0, Math.min(posHistory.length - 1, ply));
  renderPlayBoard();
  renderMoveList();
}

els.goLiveBtn.addEventListener("click", () => viewMove(posHistory.length - 1));
els.movesToggle.addEventListener("click", () => {
  const open = document.getElementById("moves-panel").classList.toggle("open");
  els.movesToggle.setAttribute("aria-expanded", String(open));
  els.movesToggle.setAttribute("aria-label", open ? "Hide all moves" : "Show all moves");
  renderMoveList();
});
document.getElementById("new-game-btn").addEventListener("click", () => {
  els.setupPanel.classList.remove("collapsed");
  document.getElementById("playSide").scrollTo({ top: 0, behavior: "smooth" });
});

els.navStart.addEventListener("click", () => viewMove(0));
els.navPrev.addEventListener("click", () => viewMove(viewPly - 1));
els.navNext.addEventListener("click", () => viewMove(viewPly + 1));
els.navEnd.addEventListener("click", () => viewMove(posHistory.length - 1));

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (!document.getElementById("playTab").classList.contains("active")) return;
  if (document.getElementById("setup-overlay").classList.contains("show")) return;
  if (e.target.closest && e.target.closest("input, textarea, select, summary")) return;
  // while the New game dialog is open only N (and Esc, handled elsewhere) apply
  if (!els.setupPanel.classList.contains("collapsed") && e.key.toLowerCase() !== "n") return;

  const navTargets = { ArrowLeft: viewPly - 1, ArrowRight: viewPly + 1, Home: 0, End: posHistory.length - 1 };
  if (e.key in navTargets) {
    e.preventDefault();
    viewMove(navTargets[e.key]);
    return;
  }
  const key = e.key.toLowerCase();
  if (key === " " && selfPlay && !els.pauseBtn.disabled) {
    e.preventDefault();
    els.pauseBtn.click();
  } else if (key === "f") {
    e.preventDefault();
    els.flipBtn.click();
  } else if (key === "u" && !els.undoBtn.disabled) {
    e.preventDefault();
    els.undoBtn.click();
  } else if (key === "n") {
    e.preventDefault();
    if (els.setupPanel.classList.contains("collapsed")) els.setupPanel.classList.remove("collapsed");
    else if (!els.startBtn.disabled) els.startBtn.click();
  }
});

function selectedSide() {
  return els.sideSelect.querySelector("button.active").dataset.value;
}

els.timeSelect.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-base]");
  if (!btn) return;
  els.timeSelect.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-checked", String(b === btn));
  });
});

// null while untimed. Times are in ms; `last` is when the side to move started its turn.
let clock = null;
let clockTimer = null;
// seconds left after each move, the same numbers a PGN carries as [%clk]
let clockLog = [];

function clockText(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

let pausedAt = 0;
const clockNow = () => (selfPlayPaused ? pausedAt : Date.now());

function clockLeft(color) {
  if (!clock) return 0;
  const running = color === clock.turn && gameStarted && !isGameOver();
  return clock[color] - (running ? clockNow() - clock.last : 0);
}

function renderClocks() {
  document.querySelectorAll("#playTab .clk").forEach((el) => {
    const color = el.dataset.side;
    const text = clock ? clockText(clockLeft(color)) : "";
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle("on", !!clock && color === clock.turn && gameStarted && !isGameOver());
    el.classList.toggle("low", !!clock && clockLeft(color) < 20000);
  });
}

function startClock() {
  clearInterval(clockTimer);
  clockLog = [];
  const b = els.timeSelect.querySelector("button.active");
  const base = Number(b.dataset.base) * 60000;
  clock = base ? { white: base, black: base, base, inc: Number(b.dataset.inc) * 1000, turn: state.turn, last: Date.now() } : null;
  if (clock) clockTimer = setInterval(tickClock, 200);
  renderClocks();
}

// Hands the clock to whoever is on move now; the mover who just played gets the increment.
function syncClockTurn(withIncrement = true) {
  if (!clock || clock.turn === state.turn) return;
  const now = clockNow();
  clock[clock.turn] += (withIncrement ? clock.inc : 0) - (now - clock.last);
  if (withIncrement) clockLog.push(clock[clock.turn] / 1000); // withIncrement is false only when taking back
  clock.turn = state.turn;
  clock.last = now;
}

async function tickClock() {
  if (!clock || !gameStarted || isGameOver()) { clearInterval(clockTimer); renderClocks(); return; }
  if (clockLeft(clock.turn) > 0) { renderClocks(); return; }
  clock[clock.turn] = 0;
  clock.last = clockNow();
  state = { ...state, status: "timeout", winner: clock.turn === "white" ? "black" : "white" };
  gameStarted = false;
  syncWakeLock();
  clearInterval(clockTimer);
  await invoke("stop_engine").catch(() => {});
  renderPlayBoard();
  renderMoveList();
  setStatus(statusBanner());
}

els.sideSelect.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-value]");
  if (!btn) return;
  els.sideSelect.querySelectorAll("button").forEach((b) => {
    b.classList.toggle("active", b === btn);
    b.setAttribute("aria-checked", String(b === btn));
  });
  syncSideFields();
});

function syncSideFields() {
  const watching = selectedSide() === "selfplay";
  els.blackField.hidden = !watching;
  els.oppoField.hidden = watching;
  document.querySelector('label[for="elo-slider"]').textContent = watching ? "White Maia strength" : "Opponent strength";
}
syncSideFields();

function updateAdvancedSummary() {
  els.advancedSummary.textContent = els.startFenInput.value.trim() ? "Starting position · custom" : "Starting position · FEN";
}
els.startFenInput.addEventListener("input", updateAdvancedSummary);
els.analyzeThisBtn.addEventListener("click", sendGameToAnalyze);

function hideFenError() { els.fenError.style.display = "none"; els.fenError.textContent = ""; }
function showFenError(msg) {
  els.fenError.textContent = msg;
  els.fenError.style.display = "block";
  els.advanced.open = true;
}

function modelLabel(model) {
  return model.replace("maia3-", "").toUpperCase();
}

// Wrapped since localStorage can throw (privacy mode, disabled storage); shouldn't take the tab down.
const activeModelStore = {
  get() { try { return localStorage.getItem("maia3.activeModel"); } catch { return null; } },
  set(v) { try { localStorage.setItem("maia3.activeModel", v); } catch {} },
};

let activeModelReady = false;

function syncStartButton() {
  els.startBtn.disabled = !activeModelReady;
  els.startBtn.textContent = startLabel();
}

async function refreshActiveModelUI() {
  let ready = [];
  try {
    ready = await invoke("list_models");
  } catch {
    ready = [];
  }
  const stored = activeModelStore.get();
  const active = (stored && ready.includes(stored)) ? stored : (ready[0] || null);
  if (active) activeModelStore.set(active);

  activeModelReady = !!active;
  els.activeModelName.textContent = active ? modelLabel(active) : "None bundled";
  els.noModelHint.style.display = active ? "none" : "block";

  const picker = els.modelSelect;
  const fixedModel = ready.length <= 1;
  picker.hidden = fixedModel;
  els.activeModelName.hidden = !fixedModel;
  els.activeModelName.classList.toggle("fixedModel", fixedModel);
  picker.replaceChildren(...ready.map((id) => new Option(modelLabel(id), id, false, id === active)));
  syncStartButton();
}

els.modelSelect.addEventListener("change", () => {
  activeModelStore.set(els.modelSelect.value);
});

function getActiveModel() {
  const model = activeModelStore.get();
  if (!model) throw new Error("This build has no Maia-3 model bundled.");
  return model;
}

refreshActiveModelUI();

function startLabel() {
  return gameStarted && !isGameOver() ? "Start new game" : "Start game";
}

async function startGame() {
  els.startBtn.disabled = true;
  els.startBtn.textContent = "Loading model…";
  setStatus("Starting Maia-3…");

  try {
    const fenInput = els.startFenInput.value.trim();
    if (fenInput) {
      try {
        await invoke("validate_fen", { fen: fenInput });
      } catch (err) {
        showFenError(String(err));
        els.startBtn.disabled = false;
        els.startBtn.textContent = startLabel();
        setStatus("Fix the Start FEN before starting.");
        return;
      }
    }
    hideFenError();

    const chosen = selectedSide();
    selfPlayRun += 1;
    selfPlay = chosen === "selfplay";
    selfPlayPaused = false;
    resetOffers();
    syncPauseBtn();
    playerColor = selfPlay ? "white" : chosen === "random" ? (Math.random() < 0.5 ? "white" : "black") : chosen;
    flipped = playerColor === "black";

    const model = getActiveModel();
    const elo = parseInt(els.eloSlider.value, 10);
    const temperature = Number(els.temperatureSlider.value);
    const topP = Number(els.topPSlider.value);
    const openingMoves = els.openingCheckbox.checked ? 4 : 0;

    state = await invoke("new_game", { fen: fenInput || null });
    startFen = state.fen === STANDARD_FEN ? STANDARD_FEN : (fenInput || state.fen);
    posHistory = [{ fen: state.fen, lastMove: null }];
    viewPly = 0;

    await invoke("start_engine", {
      command: model,
      elo,
      oppoElo: selfPlay ? eloOf("black") : oppoElo(),
      extraArgs: [
        "--temperature", String(temperature),
        "--top-p", String(topP),
        "--opening-moves", String(openingMoves),
        // Fresh seed per game so temperature > 0 actually varies between games.
        "--seed", String((Date.now() ^ (Math.random() * 0xffffffff)) >>> 0),
      ],
    });

    gameStarted = true;
    selected = null;
    legalTargets = [];
    startClock();
    els.setupPanel.classList.add("collapsed");
    renderPlayBoard();
    renderMoveList();
    setStatus(statusBanner());

    if (selfPlay) {
      runSelfPlay(); // not awaited, or Start stays disabled for the whole game
    } else if (state.turn !== playerColor) {
      await triggerEngineMove();
    }
  } catch (err) {
    setStatus(`Could not start engine: ${err}`);
  } finally {
    syncStartButton();
  }
}

async function resign() {
  if (!gameStarted || isGameOver() || selfPlay) return;
  gameStarted = false;
  state.status = "resigned";
  state.winner = playerColor === "white" ? "black" : "white";
  await invoke("stop_engine").catch(() => {});
  renderPlayBoard();
  renderMoveList();
  setStatus("You resigned.");
}

const DRAW_MIN_PLIES = 40;
let offer = null;
let lostTurns = 0;
let levelTurns = 0;
let lastDrawOfferPly = 0;

function resetOffers() {
  clearOffer();
  lostTurns = 0;
  levelTurns = 0;
  lastDrawOfferPly = 0;
}

function clearOffer() {
  offer = null;
  els.offerBar.hidden = true;
}

// Maia's expected score, asked on the player's turn
async function botScore() {
  const botColor = playerColor === "white" ? "black" : "white";
  return 1 - await invoke("position_value", { rating: Number(eloOf(botColor)) });
}

async function endByAgreement(status, winner) {
  clearOffer();
  gameStarted = false;
  state = { ...state, status, winner, agreed: true };
  await invoke("stop_engine").catch(() => {});
  renderPlayBoard();
  renderMoveList();
  updateControls();
  setStatus(statusBanner());
}

async function offerDraw() {
  if (!canPlayerMove()) return;
  const ply = posHistory.length;
  els.drawBtn.disabled = true;
  try {
    const score = await botScore();
    if (posHistory.length !== ply || !gameStarted) return;
    // early on only a clearly worse Maia says yes
    const accepts = score <= 0.3 || (ply > DRAW_MIN_PLIES && score <= 0.52);
    if (accepts) await endByAgreement("draw", null);
    else setStatus("Maia-3 declines the draw. Your move.");
  } catch (err) {
    setStatus(`Engine error: ${err}`);
  } finally {
    els.drawBtn.disabled = !canPlayerMove();
  }
}

async function considerOffer() {
  if (selfPlay || !gameStarted || isGameOver() || posHistory.length <= DRAW_MIN_PLIES) return;
  const ply = posHistory.length;
  const score = await botScore().catch(() => null);
  if (score === null || posHistory.length !== ply || !gameStarted || isGameOver()) return;
  lostTurns = score < 0.05 ? lostTurns + 1 : 0;
  levelTurns = Math.abs(score - 0.5) < 0.04 ? levelTurns + 1 : 0;
  let kind = null;
  if (ply > DRAW_MIN_PLIES && lostTurns === 3) kind = "resign";
  else if (ply > 2 * DRAW_MIN_PLIES && levelTurns >= 4 && ply - lastDrawOfferPly > DRAW_MIN_PLIES) kind = "draw";
  if (!kind) return;
  if (kind === "draw") lastDrawOfferPly = ply;
  offer = { kind, ply };
  els.offerText.textContent = kind === "resign" ? "Maia-3 wants to resign." : "Maia-3 offers a draw.";
  els.offerNo.textContent = kind === "resign" ? "Play on" : "Decline";
  els.offerBar.hidden = false;
}

function acceptOffer() {
  if (!offer) return;
  if (offer.kind === "resign") endByAgreement("resigned", playerColor);
  else endByAgreement("draw", null);
}

els.drawBtn.addEventListener("click", offerDraw);
els.offerYes.addEventListener("click", acceptOffer);
els.offerNo.addEventListener("click", clearOffer);

function isGameOver() {
  return ["checkmate", "stalemate", "draw", "resigned", "timeout"].includes(state.status);
}

function setStatus(text) { els.status.textContent = text; }

const sideName = (c) => (c === "white" ? "White" : "Black");

function statusBanner() {
  if (selfPlay) {
    switch (state.status) {
      case "checkmate": return `Checkmate — ${sideName(state.winner)} wins.`;
      case "stalemate": return "Draw by stalemate.";
      case "draw": return "Draw.";
      case "timeout": return `Time out — ${sideName(state.winner)} wins.`;
      default:
        if (selfPlayPaused) return "Paused.";
        return `${sideName(state.turn)} (Maia ${eloOf(state.turn)}) is thinking…`;
    }
  }
  switch (state.status) {
    case "checkmate":
      return `Checkmate — ${state.winner === playerColor ? "you win!" : "Maia-3 wins."}`;
    case "stalemate": return "Draw by stalemate.";
    case "draw": return state.agreed ? "Draw agreed." : "Draw.";
    case "resigned": return state.winner === playerColor ? "Maia-3 resigned — you win!" : "You resigned.";
    case "timeout": return `Time out — ${state.winner === playerColor ? "you win!" : "Maia-3 wins."}`;
    default:
      if (state.turn !== playerColor) return "Maia-3 is thinking…";
      return posHistory.length <= 1 ? "Your move — drag a piece, or tap it and then a square." : "Your move.";
  }
}

async function triggerEngineMove() {
  if (isGameOver()) return;
  engineBusy = true;
  updateControls();
  setStatus("Maia-3 is thinking…");
  try {
    const botColor = selfPlay ? state.turn : playerColor === "white" ? "black" : "white";
    if (selfPlay) {
      await invoke("set_engine_elo", { elo: eloOf(botColor), oppoElo: eloOf(botColor === "white" ? "black" : "white") });
    }
    const botClock = clock && { remainingMs: Math.max(0, clockLeft(botColor)), baseMs: clock.base, incMs: clock.inc };
    const reply = await invoke("engine_move", { clock: botClock, slips: els.slipsCheckbox.checked });
    if (state.status === "timeout") return; // the clock ran out while Maia was thinking
    state = reply;
    syncClockTurn();
    const followLive = isLive() || !selfPlay;
    posHistory.push({ fen: state.fen, lastMove: state.lastMove });
    if (followLive) viewPly = posHistory.length - 1;
    renderPlayBoard();
    renderMoveList();
    considerOffer();
  } catch (err) {
    if (!String(err).includes("game changed")) setStatus(`Engine error: ${err}`);
  } finally {
    engineBusy = false;
    updateControls();
    if (!isGameOver()) setStatus(statusBanner());
  }
}

async function runSelfPlay() {
  const run = ++selfPlayRun;
  const live = () => run === selfPlayRun && selfPlay && gameStarted && !isGameOver();
  while (live()) {
    if (selfPlayPaused) { await sleep(250); continue; }
    // timed games keep going so the clock stays fair
    if (!clock && document.hidden) { await sleep(500); continue; }
    const started = Date.now();
    const plies = posHistory.length;
    await triggerEngineMove();
    if (run === selfPlayRun && isGameOver()) setStatus(statusBanner());
    if (!live()) return;
    if (posHistory.length === plies) {
      pausedAt = Date.now();
      selfPlayPaused = true;
      syncPauseBtn();
      updateControls();
      continue;
    }
    if (!clock) await sleep(Math.max(0, SELFPLAY_MIN_MS - (Date.now() - started)));
  }
}

async function attemptMove(from, to) {
  if (!isLive()) return;
  const promoNeeded = needsPromotionMove(state.fen, from, to);
  let promotion = null;
  if (promoNeeded) {
    const prefix = playerColor === "white" ? "w" : "b";
    promotion = await askPromotion(els.promoPicker, prefix);
    if (!promotion) { clearSelection(); renderPlayBoard(); return; }
  }

  try {
    state = await invoke("make_move", { from, to, promotion });
    syncClockTurn();
    posHistory.push({ fen: state.fen, lastMove: state.lastMove });
    viewPly = posHistory.length - 1;
    clearSelection();
    renderPlayBoard();
    renderMoveList();
    if (isGameOver()) { setStatus(statusBanner()); return; }
    setStatus(statusBanner());
    if (state.turn !== playerColor) {
      await triggerEngineMove();
      if (isGameOver()) setStatus(statusBanner());
    }
  } catch (err) {
    clearSelection();
    renderPlayBoard();
    setStatus(`Move rejected: ${err}`);
  }
}

function clearSelection() { selected = null; legalTargets = []; }

function isLive() { return viewPly === posHistory.length - 1; }
function currentViewFen() { return posHistory[viewPly] ? posHistory[viewPly].fen : state.fen; }

function findKingInCheckSquare(board, turnColor) {
  const kingChar = turnColor === "white" ? "K" : "k";
  for (const [sq, p] of Object.entries(board)) if (p === kingChar) return sq;
  return null;
}

let gameOverHandled = false;

function updateControls() {
  syncWakeLock();
  if (offer && (!gameStarted || isGameOver() || posHistory.length !== offer.ply)) clearOffer();
  els.drawBtn.disabled = !canPlayerMove();
  if (isGameOver()) {
    if (!gameOverHandled) {
      saveRecentGame();
    }
    gameOverHandled = true;
  } else {
    gameOverHandled = false;
  }
  els.historyNotice.classList.toggle("show", !isLive());
  els.navStart.disabled = viewPly === 0;
  els.navPrev.disabled = viewPly === 0;
  els.navNext.disabled = viewPly >= posHistory.length - 1;
  els.navEnd.disabled = viewPly >= posHistory.length - 1;
  els.undoBtn.disabled = !gameStarted || posHistory.length <= 1 || engineBusy || selfPlay;
  els.copyPgnBtn.disabled = posHistory.length <= 1;
  els.analyzeThisBtn.disabled = posHistory.length <= 1;
}

function renderPlayBoard() {
  const viewingLive = isLive();
  const fen = currentViewFen();
  const entry = posHistory[viewPly] || { lastMove: null };

  updateControls();

  const board = fenToBoard(fen);
  const checkSquare = (viewingLive && state.inCheck) ? findKingInCheckSquare(board, sideToMove(fen)) : null;

  renderMaterialBars(els.materialTop, els.materialBottom, fen, flipped);
  renderClocks();
  renderChessBoard(els.board, fen, {
    flipped,
    selected: viewingLive ? selected : null,
    legalTargets: viewingLive ? legalTargets : [],
    lastMove: entry.lastMove,
    checkSquare,
    interactive: viewingLive,
    canDrag: (piece) => canPlayerMove() && isPieceOfColor(piece, playerColor),
    onGrab: onPlaySquareClick,
    onDeselect: () => { clearSelection(); renderPlayBoard(); },
    onSquareClick: onPlaySquareClick,
    onDropMove: (from, to) => {
      if (selected === from && legalTargets.length > 0 && !legalTargets.includes(to)) {
        renderPlayBoard();
        return;
      }
      clearSelection();
      attemptMove(from, to);
    },
  });
}

function canPlayerMove() {
  return gameStarted && !isGameOver() && !engineBusy && isLive() && !selfPlay && state.turn === playerColor;
}

async function onPlaySquareClick(sq) {
  if (!gameStarted || isGameOver() || engineBusy || !isLive() || selfPlay) return;
  if (state.turn !== playerColor) return;

  const board = fenToBoard(state.fen);
  const piece = board[sq];
  const isOwnPiece = piece && ((playerColor === "white" && piece === piece.toUpperCase()) ||
                                (playerColor === "black" && piece === piece.toLowerCase()));

  if (selected && legalTargets.includes(sq)) {
    const from = selected;
    clearSelection();
    await attemptMove(from, sq);
    return;
  }

  if (isOwnPiece) {
    if (selected === sq) return;
    selected = sq;
    legalTargets = [];
    renderPlayBoard();
    let targets = [];
    try { targets = await invoke("legal_targets", { square: sq }); } catch { targets = []; }
    // piece was dropped or another one picked while this was in flight
    if (selected !== sq) return;
    legalTargets = targets;
    renderPlayBoard();
    return;
  }

  clearSelection();
  renderPlayBoard();
}

// Numbering follows the start position, which can be Black to move or mid-game.
function movePairs(sans, fen) {
  const parts = (fen || STANDARD_FEN).split(" ");
  let isWhite = parts[1] !== "b";
  let num = parseInt(parts[5], 10) || 1;
  const rows = [];
  let row = null;
  sans.forEach((san, i) => {
    if (!row || isWhite) {
      row = { num, white: null, black: null };
      rows.push(row);
    }
    row[isWhite ? "white" : "black"] = { san, ply: i + 1 };
    if (!isWhite) num += 1;
    isWhite = !isWhite;
  });
  return rows;
}

function gameResult(st) {
  if (st.status === "checkmate" || st.status === "resigned" || st.status === "timeout") return st.winner === "white" ? "1-0" : "0-1";
  if (st.status === "stalemate" || st.status === "draw") return "1/2-1/2";
  return null;
}

const RESULT_REASON = { checkmate: "checkmate", resigned: "resignation", timeout: "on time", stalemate: "stalemate", draw: "draw" };

function renderMoveList() {
  const list = els.moveList;
  list.innerHTML = "";
  const history = state.sanHistory || [];
  if (history.length === 0) {
    const empty = document.createElement("li");
    empty.className = "move-empty";
    empty.textContent = "Moves will appear here as the game goes on.";
    list.appendChild(empty);
    return;
  }

  movePairs(history, startFen).forEach((row) => {
    const li = document.createElement("li");
    li.className = "move-row";
    const numEl = document.createElement("span");
    numEl.className = "move-num";
    numEl.textContent = `${row.num}.`;
    li.appendChild(numEl);

    [row.white, row.black].forEach((m, side) => {
      const cell = document.createElement("span");
      cell.className = "move-san";
      if (m) {
        cell.textContent = m.san;
        if (m.ply === viewPly) cell.classList.add("current");
        cell.addEventListener("click", () => viewMove(m.ply));
      } else {
        cell.classList.add("empty");
        // A missing White move only happens when the game starts with Black to move.
        cell.textContent = side === 0 ? "…" : "";
      }
      li.appendChild(cell);
    });
    list.appendChild(li);
  });

  const result = gameResult(state);
  if (result) {
    const li = document.createElement("li");
    li.className = "move-result";
    li.textContent = result;
    const why = document.createElement("small");
    why.textContent = RESULT_REASON[state.status] || "";
    li.appendChild(why);
    list.appendChild(li);
  }

  // Keep the current move in view without scrolling anything outside the list.
  const cur = list.querySelector(".current");
  const strip = getComputedStyle(list).display === "flex"; // phone layout lays the list out as one scrolling row
  if (!cur) {
    if (strip) list.scrollLeft = viewPly === 0 ? 0 : list.scrollWidth;
    else list.scrollTop = viewPly === 0 ? 0 : list.scrollHeight;
    return;
  }
  const lr = list.getBoundingClientRect();
  const cr = cur.getBoundingClientRect();
  if (strip) {
    list.scrollLeft += cr.left - lr.left - (lr.width - cr.width) / 2;
    return;
  }
  if (cr.top < lr.top) list.scrollTop -= lr.top - cr.top;
  else if (cr.bottom > lr.bottom) list.scrollTop += cr.bottom - lr.bottom;
}

async function doUndo() {
  if (!gameStarted || posHistory.length <= 1 || engineBusy) return;
  // A fixed 2 plies left the engine on move (board dead) whenever its last reply had failed, so go back to the player's turn instead.
  let removed = 0;
  while (posHistory.length > 1) {
    try {
      state = await invoke("undo_move");
      posHistory.pop();
      removed += 1;
    } catch { break; }
    if (state.turn === playerColor) break;
  }
  if (removed === 0) return;
  clockLog.length = Math.max(0, clockLog.length - removed);
  syncClockTurn(false);
  viewPly = posHistory.length - 1;
  clearSelection();
  renderPlayBoard();
  renderMoveList();
  setStatus(statusBanner());
  if (!isGameOver() && state.turn !== playerColor) triggerEngineMove();
}

function clkText(sec) {
  const s = Math.max(0, sec);
  const secs = (Math.floor((s % 60) * 10) / 10).toFixed(1).padStart(4, "0");
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${secs}`;
}

function pgnTiming() {
  return clock && clockLog.length ? { clocks: clockLog.slice(), base: clock.base / 1000, inc: clock.inc / 1000 } : null;
}

function sanHistoryToPgn(sanHistory, fenForHeader, result, timing = null) {
  const lines = [];
  const timed = timing && timing.clocks.length === sanHistory.length;
  if (timed) lines.push(`[TimeControl "${timing.base}+${timing.inc}"]`);
  let ply = 0;
  const withClock = (san) => (timed ? `${san} { [%clk ${clkText(timing.clocks[ply++])}] }` : san);
  if (fenForHeader && fenForHeader !== STANDARD_FEN) {
    lines.push('[SetUp "1"]');
    lines.push(`[FEN "${fenForHeader}"]`);
  }
  const parts = movePairs(sanHistory, fenForHeader).map((row) => {
    if (row.white) return `${row.num}. ${withClock(row.white.san)}${row.black ? " " + withClock(row.black.san) : ""}`;
    return `${row.num}... ${withClock(row.black.san)}`;
  });
  if (result) parts.push(result);
  lines.push(parts.join(" "));
  return lines.join("\n");
}

async function copyPgn() {
  const pgn = sanHistoryToPgn(state.sanHistory, startFen, gameResult(state), pgnTiming());
  try {
    await clip.write(pgn);
    const original = els.copyPgnBtn.textContent;
    els.copyPgnBtn.textContent = "Copied!";
    setTimeout(() => { els.copyPgnBtn.textContent = original; }, 1200);
  } catch {
    window.prompt("Copy PGN:", pgn);
  }
}

function sendGameToAnalyze() {
  if (posHistory.length <= 1) return;
  const fens = posHistory.slice(1).map((p) => p.fen);
  loadAnalysisGame({
    startFen: startFen,
    sans: state.sanHistory.slice(),
    fens,
    myColor: selfPlay ? "both" : playerColor,
    elo: els.eloSlider.value,
    clocks: clock && clockLog.length === state.sanHistory.length ? clockLog.slice() : null,
    timeControl: clock ? { base: clock.base / 1000, inc: clock.inc / 1000 } : null,
  });
  switchTab("analyze");
}

renderPlayBoard();
