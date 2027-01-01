use crate::brilliant::{is_brilliant, BrilliantInput, Eval};
use crate::engine::{Engine, PvLine};
use crate::game::move_to_san;
use crate::pgn::ParsedGame;
use crate::sacrifice::is_sacrifice;
use crate::tactics;
use chess::{Board, ChessMove, Color, MoveGen, Piece, Square};
use serde::Serialize;
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MoveGrade {
    Brilliant,
    OnlyMove,
    Best,
    Good,
    Inaccuracy,
    Mistake,
    Blunder,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveAnalysis {
    pub ply: usize,
    pub san: String,
    pub uci: String,
    pub fen_before: String,
    pub fen_after: String,
    pub grade: MoveGrade,
    /// Winning chances the played move gave up against the best move, 0..2.
    pub loss_wc: f64,
    /// The opponent's last move was a mistake or blunder and this move didn't make them pay for it.
    pub missed_chance: bool,
    /// White's perspective so signs compare across plies; None for mate scores (see the mate fields).
    pub eval_before_cp: Option<i32>,
    pub eval_after_cp: Option<i32>,
    pub mate_before: Option<i32>,
    pub mate_after: Option<i32>,
    pub best_move_uci: Option<String>,
    pub best_move_san: Option<String>,
    pub best_line_san: Vec<String>,
    /// UCI form of `best_line_san`, used for arrows.
    pub best_line_uci: Vec<String>,
    /// Position after each line move, so the UI can step through it.
    pub best_line_fens: Vec<String>,
    /// Opponent's reply to the played move and what follows; empty unless it was a mistake or blunder.
    pub played_line_san: Vec<String>,
    pub played_line_uci: Vec<String>,
    pub played_line_fens: Vec<String>,
    /// UCI moves within the "good" eval window of the best move; any of them solves the puzzle.
    pub acceptable_moves: Vec<String>,
    pub best_tactic: Vec<&'static str>,
    /// Motifs the opponent's reply uses; only set for mistakes and blunders.
    pub reply_tactic: Vec<&'static str>,
}

#[derive(Debug, Clone)]
pub struct AnalysisConfig {
    pub depth: u32,
    pub multipv: u32,
    // Winning-chances units (-1..1), same scale and constants Lichess grades moves on.
    pub inaccuracy_wc: f64,
    pub mistake_wc: f64,
    pub blunder_wc: f64,
    pub acceptable_cp: i32,
    pub move_timeout: Duration,
    // Max winning-chances loss for a non-top move to still count as Best.
    pub best_loss_wc: f64,
    // Min winning-chances gap to the second-best line for a top move to count as an only move.
    pub only_move_gap_wc: f64,
    // Winning-chances level that separates winning / equal / losing for the outcome-change check.
    pub outcome_wc: f64,
    // Min gap to the second-best line for an outcome change to count, so straddling the cutoff doesn't.
    pub outcome_gap_wc: f64,
}

impl Default for AnalysisConfig {
    fn default() -> Self {
        AnalysisConfig {
            depth: 14,
            multipv: 3,
            inaccuracy_wc: 0.1,
            mistake_wc: 0.2,
            blunder_wc: 0.3,
            acceptable_cp: 20,
            move_timeout: Duration::from_secs(8),
            best_loss_wc: 0.01,
            only_move_gap_wc: 0.2,
            outcome_wc: 0.3,
            outcome_gap_wc: 0.15,
        }
    }
}

// kept short because the cached analysis lives in localStorage
const PLAYED_LINE_PLIES: usize = 6;
const SACRIFICE_DEPTH: u32 = 18;
const SACRIFICE_TIMEOUT: Duration = Duration::from_secs(10);

/// Stand-in magnitude so mate scores compare sensibly against centipawns.
const MATE_CP_MAGNITUDE: i32 = 100_000;

pub(crate) fn effective_cp(cp: Option<i32>, mate: Option<i32>) -> i32 {
    match mate {
        Some(m) if m > 0 => MATE_CP_MAGNITUDE - m,
        Some(m) => -MATE_CP_MAGNITUDE - m,
        None => cp.unwrap_or(0),
    }
}

// lichess's cp->winning-chances curve; saturates near the edges so a shuffle in a won endgame isn't a "blunder"
pub(crate) fn winning_chances(effective_cp: i32) -> f64 {
    2.0 / (1.0 + (-0.004 * effective_cp as f64).exp()) - 1.0
}

fn outcome_bucket(wc: f64, line: f64) -> i32 {
    if wc >= line {
        1
    } else if wc <= -line {
        -1
    } else {
        0
    }
}

fn to_eval(cp: Option<i32>, mate: Option<i32>, sign: i32) -> Eval {
    match mate {
        Some(m) => Eval { mate: true, value: m * sign },
        None => Eval { mate: false, value: cp.unwrap_or(0) * sign },
    }
}

fn flip_if_black(value: i32, side_to_move: Color) -> i32 {
    if side_to_move == Color::White {
        value
    } else {
        -value
    }
}

fn piece_value(p: Piece) -> i32 {
    match p {
        Piece::Pawn => 1,
        Piece::Knight | Piece::Bishop => 3,
        Piece::Rook => 5,
        Piece::Queen => 9,
        Piece::King => 100,
    }
}

// Free or favourable captures are too natural to call only moves.
fn is_obvious_capture(board: &Board, mv: ChessMove, board_after: &Board) -> bool {
    let victim = board.piece_on(mv.get_dest()).or_else(|| {
        (board.piece_on(mv.get_source()) == Some(Piece::Pawn)
            && mv.get_source().get_file() != mv.get_dest().get_file())
        .then_some(Piece::Pawn)
    });
    let Some(victim) = victim else {
        return false;
    };
    let mover = board.piece_on(mv.get_source()).unwrap_or(Piece::Pawn);
    let can_retake = MoveGen::new_legal(board_after).any(|m| m.get_dest() == mv.get_dest());
    !can_retake || piece_value(victim) >= piece_value(mover)
}

/// Finished searches kept between runs, so a cancelled or repeated analysis skips positions it already searched.
pub type SearchCache = HashMap<String, Vec<PvLine>>;
const MAX_CACHED_SEARCHES: usize = 6000;

fn search(
    engine: &mut Engine,
    cache: &mut SearchCache,
    fen: &str,
    config: &AnalysisConfig,
) -> Result<Vec<PvLine>, String> {
    let position = fen.split(' ').take(4).collect::<Vec<_>>().join(" ");
    let key = format!("{position}|{}|{}|{}", config.depth, config.multipv, config.move_timeout.as_secs());
    if let Some(lines) = cache.get(&key) {
        return Ok(lines.clone());
    }
    let lines = engine.analyze(fen, config.depth, config.multipv, config.move_timeout)?;
    cache.insert(key, lines.clone());
    Ok(lines)
}

fn passes_deep_check(
    engine: &mut Engine,
    cache: &mut SearchCache,
    fen_before: &str,
    board_after: &Board,
    uci: &str,
    config: &AnalysisConfig,
) -> Result<bool, String> {
    let lines = search(engine, cache, fen_before, config)?;
    let Some(best) = lines.iter().find(|l| l.multipv == 1) else {
        return Ok(false);
    };
    let top_move_played = best.pv.first().map(|m| m.as_str()) == Some(uci);
    let current = if top_move_played {
        to_eval(best.score_cp, best.mate, 1)
    } else {
        let after = search(engine, cache, &format!("{board_after}"), config)?;
        let Some(reply) = after.iter().find(|l| l.multipv == 1) else {
            return Ok(false);
        };
        to_eval(reply.score_cp, reply.mate, -1)
    };
    Ok(is_brilliant(&BrilliantInput {
        fen_before,
        uci,
        top_move_played,
        prev_top: to_eval(best.score_cp, best.mate, 1),
        prev_second: lines.iter().find(|l| l.multipv == 2).map(|l| to_eval(l.score_cp, l.mate, 1)),
        current,
    }))
}

/// Reuses the top-line search for the played move's eval when it matches; otherwise searches the position after it,
/// and that search doubles as the next move's before-position search.
pub fn analyze_game(
    engine: &mut Engine,
    parsed: &ParsedGame,
    start_board: Board,
    config: &AnalysisConfig,
    done: &AtomicUsize,
    cache: &mut SearchCache,
) -> Result<Vec<MoveAnalysis>, String> {
    if cache.len() >= MAX_CACHED_SEARCHES {
        cache.clear();
    }
    let mut board = start_board;
    let mut out: Vec<MoveAnalysis> = Vec::with_capacity(parsed.ucis.len());
    let mut capture_squares: Vec<Option<Square>> = Vec::new();
    let mut carried: Option<Vec<PvLine>> = None;

    for (ply, (uci, san)) in parsed.ucis.iter().zip(parsed.sans.iter()).enumerate() {
        let fen_before = format!("{board}");
        let side_to_move = board.side_to_move();

        let lines = match carried.take() {
            Some(lines) => lines,
            None => search(engine, cache, &fen_before, config)?,
        };
        let best = lines
            .iter()
            .find(|l| l.multipv == 1)
            .ok_or("engine returned no best line")?;
        let best_effective = effective_cp(best.score_cp, best.mate);

        let mv = ChessMove::from_str(uci).map_err(|e| format!("bad uci '{uci}': {e}"))?;
        let board_after = board.make_move_new(mv);
        let is_capture = board.piece_on(mv.get_dest()).is_some()
            || (board.piece_on(mv.get_source()) == Some(Piece::Pawn)
                && mv.get_source().get_file() != mv.get_dest().get_file());
        // Opponent's captures 1 and 3 plies back, so a recapture after one in-between move still counts.
        let is_recapture = is_capture
            && capture_squares
                .iter()
                .rev()
                .step_by(2)
                .take(2)
                .any(|s| *s == Some(mv.get_dest()));
        let obvious_capture = is_capture && is_obvious_capture(&board, mv, &board_after);
        let played_is_best = best.pv.first().map(|m| m.as_str()) == Some(uci.as_str());

        // Scores from the mover's perspective; the after-move search reports the opponent's.
        let (played_effective, played_pv) = if played_is_best {
            (best_effective, Vec::new())
        } else {
            let after_fen = format!("{board_after}");
            let after_lines = search(engine, cache, &after_fen, config)?;
            let after_best = after_lines
                .iter()
                .find(|l| l.multipv == 1)
                .ok_or("engine returned no line for the played move")?;
            let scored = (
                -effective_cp(after_best.score_cp, after_best.mate),
                after_best.pv.clone(),
            );
            carried = Some(after_lines);
            scored
        };

        let loss = (winning_chances(best_effective) - winning_chances(played_effective)).max(0.0);
        let mut grade = if loss < config.inaccuracy_wc {
            MoveGrade::Good
        } else if loss < config.mistake_wc {
            MoveGrade::Inaccuracy
        } else if loss < config.blunder_wc {
            MoveGrade::Mistake
        } else {
            MoveGrade::Blunder
        };

        let second = lines.iter().find(|l| l.multipv == 2);
        let second_effective = second.map(|l| effective_cp(l.score_cp, l.mate));
        let best_wc = winning_chances(best_effective);
        let gap_wc = second_effective.map_or(0.0, |e| best_wc - winning_chances(e));
        let changes_outcome = second_effective.map_or(false, |e| {
            gap_wc >= config.outcome_gap_wc
                && outcome_bucket(best_wc, config.outcome_wc)
                    > outcome_bucket(winning_chances(e), config.outcome_wc)
        });
        // Same cutoff WintrChess uses for "already winning anyway"; a second-best mate clears it too.
        let second_still_winning = second_effective.map_or(false, |e| e >= 700);

        if played_is_best
            && (gap_wc >= config.only_move_gap_wc || changes_outcome)
            && !second_still_winning
            && best_wc > -config.outcome_wc
            && !is_recapture
            && !obvious_capture
            && MoveGen::new_legal(&board).len() > 1
        {
            grade = MoveGrade::OnlyMove;
        } else if played_is_best || loss < config.best_loss_wc {
            grade = MoveGrade::Best;
        }

        // Either check alone over-awards brilliants compared to chess.com.
        if loss < config.inaccuracy_wc && is_sacrifice(&board, &board_after) {
            // shallow scores are too noisy here, so only sacrifices get a deeper look
            let deep = AnalysisConfig {
                depth: config.depth.max(SACRIFICE_DEPTH),
                move_timeout: config.move_timeout.max(SACRIFICE_TIMEOUT),
                ..config.clone()
            };
            if passes_deep_check(engine, cache, &fen_before, &board_after, uci, &deep)? {
                grade = MoveGrade::Brilliant;
            }
        }

        let eval_before_cp = best.score_cp.map(|cp| flip_if_black(cp, side_to_move));
        let mate_before = best.mate.map(|m| flip_if_black(m, side_to_move));
        // Sign flips only when Black was the mover.
        let eval_after_cp = if played_is_best {
            eval_before_cp
        } else {
            Some(flip_if_black(played_effective, side_to_move))
        };
        let mate_after = if played_is_best { mate_before } else { None };

        let best_move_uci = best.pv.first().cloned();
        let best_move_san = best_move_uci.as_ref().and_then(|u| {
            ChessMove::from_str(u)
                .ok()
                .filter(|m| board.legal(*m))
                .map(|m| move_to_san(&board, m))
        });
        let (best_line_san, best_line_uci, best_line_fens) = sanify_line(&board, &best.pv);

        let (played_line_san, played_line_uci, played_line_fens) =
            if matches!(grade, MoveGrade::Mistake | MoveGrade::Blunder) {
                sanify_line(&board_after, &played_pv[..played_pv.len().min(PLAYED_LINE_PLIES)])
            } else {
                Default::default()
            };

        let acceptable_moves: Vec<String> = lines
            .iter()
            .filter(|l| {
                let eff = effective_cp(l.score_cp, l.mate);
                (best_effective - eff).max(0) < config.acceptable_cp
            })
            .filter_map(|l| l.pv.first().cloned())
            .collect();

        let missed_chance = loss >= config.inaccuracy_wc
            && out.last().is_some_and(|prev| matches!(prev.grade, MoveGrade::Mistake | MoveGrade::Blunder));

        let last_capture = capture_squares.last().copied().flatten();
        let mating = |eff: i32| eff > MATE_CP_MAGNITUDE / 2;
        let best_tactic = tactics::find(&board, &best.pv, mating(best_effective), last_capture);
        let reply_tactic = if matches!(grade, MoveGrade::Mistake | MoveGrade::Blunder) {
            tactics::find(&board_after, &played_pv, mating(-played_effective), is_capture.then(|| mv.get_dest()))
        } else {
            Vec::new()
        };

        out.push(MoveAnalysis {
            ply,
            san: san.clone(),
            uci: uci.clone(),
            fen_before: fen_before.clone(),
            fen_after: format!("{board_after}"),
            grade,
            loss_wc: loss,
            missed_chance,
            eval_before_cp,
            eval_after_cp,
            mate_before,
            mate_after,
            best_move_uci,
            best_move_san,
            best_line_san,
            best_line_uci,
            best_line_fens,
            played_line_san,
            played_line_uci,
            played_line_fens,
            acceptable_moves,
            best_tactic,
            reply_tactic,
        });

        capture_squares.push(is_capture.then(|| mv.get_dest()));
        board = board_after;
        done.store(ply + 1, Ordering::Relaxed);
    }

    Ok(out)
}

/// (SAN, UCI, FEN after) per move; stops early if the PV goes illegal, which can happen right at mate.
pub(crate) fn sanify_line(start: &Board, ucis: &[String]) -> (Vec<String>, Vec<String>, Vec<String>) {
    let mut board = start.clone();
    let mut sans = Vec::new();
    let mut moves = Vec::new();
    let mut fens = Vec::new();
    for u in ucis.iter().take(8) {
        let Ok(mv) = ChessMove::from_str(u) else {
            break;
        };
        if !board.legal(mv) {
            break;
        }
        sans.push(move_to_san(&board, mv));
        moves.push(u.clone());
        board = board.make_move_new(mv);
        fens.push(format!("{board}"));
    }
    (sans, moves, fens)
}
