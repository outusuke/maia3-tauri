use crate::sacrifice::{material_for_side_to_move, qsearch};
use chess::{
    BitBoard, Board, BoardStatus, ChessMove, Color, EMPTY, MoveGen, Piece, Square, get_bishop_moves, get_king_moves,
    get_knight_moves, get_pawn_attacks, get_rook_moves,
};
use std::str::FromStr;

// same scale as sacrifice.rs: at least the exchange or a piece, not just a pawn
const MIN_GAIN: i32 = 200;
const LINE_PLIES: usize = 7;

fn value(piece: Piece) -> i32 {
    match piece {
        Piece::Pawn => 1,
        Piece::Knight | Piece::Bishop => 3,
        Piece::Rook => 5,
        Piece::Queen => 9,
        Piece::King => 100,
    }
}

// includes squares held by own pieces, which is what defending means
fn reach(board: &Board, from: Square) -> BitBoard {
    let (Some(piece), Some(color)) = (board.piece_on(from), board.color_on(from)) else {
        return EMPTY;
    };
    let blockers = *board.combined();
    match piece {
        Piece::Pawn => get_pawn_attacks(from, color, !EMPTY),
        Piece::Knight => get_knight_moves(from),
        Piece::Bishop => get_bishop_moves(from, blockers),
        Piece::Rook => get_rook_moves(from, blockers),
        Piece::Queen => get_bishop_moves(from, blockers) | get_rook_moves(from, blockers),
        Piece::King => get_king_moves(from),
    }
}

fn attacks(board: &Board, from: Square) -> BitBoard {
    board.color_on(from).map_or(EMPTY, |c| reach(board, from) & !*board.color_combined(c))
}

fn guards(board: &Board, from: Square, target: Square) -> bool {
    reach(board, from) & BitBoard::from_square(target) != EMPTY
}

fn defended(board: &Board, square: Square, by: Color) -> bool {
    (*board.color_combined(by)).into_iter().any(|from| guards(board, from, square))
}

fn worth_winning(board: &Board, target: Square, attacker: Piece) -> bool {
    let Some(piece) = board.piece_on(target) else {
        return false;
    };
    piece == Piece::King
        || value(piece) > value(attacker)
        || (piece != Piece::Pawn && !board.color_on(target).is_some_and(|c| defended(board, target, c)))
}

fn fork_targets(after: &Board, at: Square) -> Vec<Square> {
    let Some(piece) = after.piece_on(at) else {
        return Vec::new();
    };
    let targets: Vec<Square> = attacks(after, at).filter(|s| worth_winning(after, *s, piece)).collect();
    if targets.len() >= 2 { targets } else { Vec::new() }
}

fn discovered_targets(before: &Board, after: &Board, mv: ChessMove, us: Color) -> Vec<Square> {
    let mut targets = Vec::new();
    for from in *after.color_combined(us) {
        let Some(piece @ (Piece::Bishop | Piece::Rook | Piece::Queen)) = after.piece_on(from) else {
            continue;
        };
        if from == mv.get_dest() || before.piece_on(from) != Some(piece) {
            continue;
        }
        let opened = attacks(after, from) & !attacks(before, from);
        targets.extend(opened.filter(|s| worth_winning(after, *s, piece)));
    }
    targets
}

/// (front, behind) enemy pairs lined up with the slider on `at`.
fn lined_up(after: &Board, at: Square) -> Vec<(Square, Square)> {
    if !matches!(after.piece_on(at), Some(Piece::Bishop | Piece::Rook | Piece::Queen)) {
        return Vec::new();
    }
    let Some(us) = after.color_on(at) else {
        return Vec::new();
    };
    let slider = after.piece_on(at).unwrap_or(Piece::Queen);
    let ray = |blockers: BitBoard| {
        let mut reach = EMPTY;
        if slider != Piece::Rook {
            reach |= get_bishop_moves(at, blockers);
        }
        if slider != Piece::Bishop {
            reach |= get_rook_moves(at, blockers);
        }
        reach
    };
    let seen = ray(*after.combined());
    let mut pairs = Vec::new();
    for front in seen & *after.color_combined(!us) {
        // lifting the front piece shows what stands behind it on that ray
        let through = ray(*after.combined() ^ BitBoard::from_square(front)) & !seen;
        pairs.extend((through & *after.color_combined(!us)).map(|behind| (front, behind)));
    }
    pairs
}

fn pin_targets(after: &Board, at: Square) -> Vec<Square> {
    lined_up(after, at)
        .into_iter()
        .filter(|&(front, behind)| {
            let (Some(f), Some(b)) = (after.piece_on(front), after.piece_on(behind)) else {
                return false;
            };
            f != Piece::Pawn && value(b) > value(f)
        })
        .flat_map(|(front, behind)| [front, behind])
        .collect()
}

fn skewer_targets(after: &Board, at: Square) -> Vec<Square> {
    let slider = after.piece_on(at).map_or(0, value);
    lined_up(after, at)
        .into_iter()
        .filter(|&(front, behind)| {
            let (Some(f), Some(b)) = (after.piece_on(front), after.piece_on(behind)) else {
                return false;
            };
            b != Piece::Pawn && value(f) > value(b) && (f == Piece::King || value(f) > slider)
        })
        .map(|(_, behind)| behind)
        .collect()
}

struct Played {
    moves: Vec<ChessMove>,
    /// `boards[i]` is the position before `moves[i]`, plus one for the end.
    boards: Vec<Board>,
    gain: i32,
    /// (ply, square) for the mover's captures after the first move.
    captures: Vec<(usize, Square)>,
}

impl Played {
    fn cashes(&self, targets: &[Square], after_ply: usize) -> bool {
        self.captures.iter().any(|(ply, s)| *ply > after_ply && targets.contains(s))
    }
}

fn play_out(board: &Board, line: &[ChessMove]) -> Played {
    let mut moves = Vec::new();
    let mut boards = vec![board.clone()];
    let mut captures = Vec::new();
    for &mv in line.iter().take(LINE_PLIES) {
        let now = boards[moves.len()];
        if !now.legal(mv) {
            break;
        }
        if !moves.is_empty() && moves.len() % 2 == 0 && now.piece_on(mv.get_dest()).is_some() {
            captures.push((moves.len(), mv.get_dest()));
        }
        boards.push(now.make_move_new(mv));
        moves.push(mv);
    }
    // finish any exchange the line stops in the middle of
    let score = qsearch(&boards[moves.len()], -20_000, 20_000);
    let score = if moves.len() % 2 == 0 { score } else { -score };
    let gain = score - material_for_side_to_move(board);
    Played { moves, boards, gain, captures }
}

fn is_back_rank_mate(after: &Board, loser: Color) -> bool {
    let king = after.king_square(loser);
    king.get_rank() == loser.to_my_backrank()
        && (*after.checkers()).into_iter().any(|c| {
            c.get_rank() == king.get_rank() && matches!(after.piece_on(c), Some(Piece::Rook | Piece::Queen))
        })
}

fn is_smothered_mate(after: &Board, loser: Color) -> bool {
    let king = after.king_square(loser);
    (*after.checkers()).into_iter().all(|c| after.piece_on(c) == Some(Piece::Knight))
        && get_king_moves(king) & !*after.color_combined(loser) == EMPTY
}

fn removes_defender(played: &Played) -> bool {
    let (before, mv) = (&played.boards[0], played.moves[0]);
    let taken = mv.get_dest();
    before.piece_on(taken).is_some()
        && played.captures.iter().any(|&(_, s)| s != taken && guards(before, taken, s))
}

/// The forced reply drags a defender off a piece that then falls.
fn is_deflection(played: &Played) -> bool {
    let (Some(&first), Some(&reply)) = (played.moves.first(), played.moves.get(1)) else {
        return false;
    };
    let after = &played.boards[1];
    let forced = reply.get_dest() == first.get_dest() || *after.checkers() != EMPTY;
    let next = &played.boards[2];
    forced
        && played.captures.iter().any(|&(ply, s)| {
            ply == 2
                && s != reply.get_dest()
                && guards(after, reply.get_source(), s)
                && !guards(next, reply.get_dest(), s)
        })
}

/// A sacrifice lures the king, queen or rook onto a square where it gets hit.
fn is_decoy(played: &Played) -> bool {
    let (Some(&first), Some(&reply), Some(&next)) = (played.moves.first(), played.moves.get(1), played.moves.get(2))
    else {
        return false;
    };
    let lure = first.get_dest();
    if reply.get_dest() != lure
        || !matches!(played.boards[1].piece_on(reply.get_source()), Some(Piece::King | Piece::Queen | Piece::Rook))
    {
        return false;
    }
    let hit = &played.boards[3];
    [fork_targets, skewer_targets, pin_targets].iter().any(|motif| {
        let targets = motif(hit, next.get_dest());
        targets.contains(&lure) && played.cashes(&targets, 2)
    })
}

fn is_trapped_piece(played: &Played) -> bool {
    let (after, mv) = (&played.boards[1], played.moves[0]);
    if *after.checkers() != EMPTY {
        return false;
    }
    let us = played.boards[0].side_to_move();
    attacks(after, mv.get_dest()).any(|target| {
        if matches!(after.piece_on(target), Some(Piece::Pawn | Piece::King) | None) {
            return false;
        }
        let worth = after.piece_on(target).map_or(0, value);
        let no_escape = MoveGen::new_legal(after).filter(|m| m.get_source() == target).all(|m| {
            let traded = after.piece_on(m.get_dest()).map_or(0, value);
            traded < worth && defended(&after.make_move_new(m), m.get_dest(), us)
        });
        let fled_to = played.moves.get(1).filter(|r| r.get_source() == target).map(|r| r.get_dest());
        no_escape && played.cashes(&[fled_to.unwrap_or(target)], 0)
    })
}

/// A forcing move played before a recapture that was available straight away.
fn is_in_between(played: &Played, last_capture: Option<Square>) -> bool {
    let Some(square) = last_capture else {
        return false;
    };
    let (before, after, mv) = (&played.boards[0], &played.boards[1], played.moves[0]);
    let moved = after.piece_on(mv.get_dest()).map_or(0, value);
    let forcing = *after.checkers() != EMPTY
        || attacks(after, mv.get_dest()).any(|s| after.piece_on(s).map_or(0, value) > moved);
    forcing
        && mv.get_dest() != square
        && MoveGen::new_legal(before).any(|m| m.get_dest() == square)
        && played.cashes(&[square], 0)
}

fn setup_motif(played: &Played) -> Option<&'static str> {
    let first = played.moves[0];
    let forcing = played.boards[0].piece_on(first.get_dest()).is_some() || *played.boards[1].checkers() != EMPTY;
    let next = *played.moves.get(2)?;
    if !forcing {
        return None;
    }
    let (before, after) = (&played.boards[2], &played.boards[3]);
    let us = played.boards[0].side_to_move();
    if played.cashes(&fork_targets(after, next.get_dest()), 2) {
        Some("fork setup")
    } else if played.cashes(&discovered_targets(before, after, next, us), 2) {
        Some("discovered attack setup")
    } else if played.cashes(&skewer_targets(after, next.get_dest()), 2) {
        Some("skewer setup")
    } else {
        None
    }
}

/// Names the motifs in an engine line, strongest first, only when the line actually profits from them.
pub(crate) fn find(board: &Board, ucis: &[String], mating: bool, last_capture: Option<Square>) -> Vec<&'static str> {
    let line: Vec<ChessMove> = ucis.iter().map_while(|u| ChessMove::from_str(u).ok()).collect();
    let Some(&mv) = line.first().filter(|m| board.legal(**m)) else {
        return Vec::new();
    };
    let after = board.make_move_new(mv);
    let us = board.side_to_move();
    if after.status() == BoardStatus::Checkmate {
        return vec![if is_smothered_mate(&after, !us) {
            "smothered mate"
        } else if is_back_rank_mate(&after, !us) {
            "back-rank mate"
        } else {
            "checkmate"
        }];
    }

    let played = play_out(board, &line);
    let mut found = Vec::new();
    if mating {
        found.push("forced mate");
    } else if played.gain < MIN_GAIN {
        return found;
    }

    let dest = mv.get_dest();
    let cashed = |targets: Vec<Square>| played.cashes(&targets, 0);
    if after.checkers().popcnt() > 1 {
        found.push("double check");
    }
    if is_decoy(&played) {
        found.push("decoy");
    } else if is_deflection(&played) {
        found.push("deflection");
    }
    if is_in_between(&played, last_capture) {
        found.push("in-between move");
    }
    if cashed(fork_targets(&after, dest)) {
        found.push("fork");
    }
    if cashed(discovered_targets(board, &after, mv, us)) {
        found.push("discovered attack");
    }
    if cashed(skewer_targets(&after, dest)) {
        found.push("skewer");
    }
    if cashed(pin_targets(&after, dest)) {
        found.push("pin");
    }
    if removes_defender(&played) {
        found.push("removing the defender");
    }
    if played.moves.iter().step_by(2).any(|m| m.get_promotion().is_some()) {
        found.push("promotion");
    }
    if found.is_empty() && is_trapped_piece(&played) {
        found.push("trapped piece");
    }
    if found.is_empty()
        && board.piece_on(dest).is_some_and(|p| p != Piece::Pawn)
        && last_capture != Some(dest)
        && !defended(board, dest, !us)
    {
        found.push("free piece");
    }
    if found.is_empty() {
        found.extend(setup_motif(&played));
    }
    found.truncate(2);
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(fen: &str, line: &str) -> Vec<&'static str> {
        let board = Board::from_str(fen).unwrap();
        let ucis: Vec<String> = line.split(' ').map(String::from).collect();
        find(&board, &ucis, false, None)
    }

    #[test]
    fn knight_fork() {
        assert_eq!(name("r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "d5c7 e8d7 c7a8"), ["fork"]);
    }

    #[test]
    fn rook_skewer() {
        assert_eq!(name("4q3/8/8/4k3/8/8/8/R6K w - - 0 1", "a1e1 e5d5 e1e8"), ["skewer"]);
    }

    #[test]
    fn bishop_pin() {
        assert_eq!(name("4k3/8/2r5/8/8/8/6K1/5B2 w - - 0 1", "f1b5 e8d7 b5c6"), ["pin"]);
    }

    #[test]
    fn discovered_attack_on_the_queen() {
        assert_eq!(name("3q2k1/7p/8/8/8/3B4/8/3R2K1 w - - 0 1", "d3h7 g8h7 d1d8"), ["discovered attack"]);
    }

    #[test]
    fn undefended_piece() {
        assert_eq!(name("4k3/8/8/3n4/8/8/8/3RK3 w - - 0 1", "d1d5"), ["free piece"]);
    }

    #[test]
    fn back_rank_mate() {
        assert_eq!(name("6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1", "a1a8"), ["back-rank mate"]);
    }

    #[test]
    fn double_attack_that_wins_nothing_is_not_named() {
        assert_eq!(name("r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1", "d5c7 e8d7 c7b5"), Vec::<&str>::new());
    }

    #[test]
    fn smothered_mate() {
        assert_eq!(name("6rk/6pp/8/6N1/8/8/8/6K1 w - - 0 1", "g5f7"), ["smothered mate"]);
    }

    #[test]
    fn double_check() {
        assert!(name("4k3/7q/8/8/4N3/8/8/4R1K1 w - - 0 1", "e4f6 e8d8 f6h7").contains(&"double check"));
    }

    #[test]
    fn promotion() {
        assert_eq!(name("7k/1P6/8/8/8/8/8/6K1 w - - 0 1", "b7b8q"), ["promotion"]);
    }

    #[test]
    fn removing_the_defender() {
        let found = name("7k/1p6/2n5/1B2b3/8/8/8/4R1K1 w - - 0 1", "b5c6 b7c6 e1e5");
        assert_eq!(found, ["removing the defender"]);
    }

    #[test]
    fn deflecting_the_king() {
        let found = name("8/6k1/5q2/8/8/8/8/2B2QK1 w - - 0 1", "c1h6 g7h6 f1f6");
        assert!(found.contains(&"deflection"), "{found:?}");
    }

    #[test]
    fn decoy_into_a_fork() {
        let found = name("3q4/6k1/8/6N1/8/8/8/6KR w - - 0 1", "h1h8 g7h8 g5f7 h8g7 f7d8");
        assert!(found.contains(&"decoy"), "{found:?}");
    }

    #[test]
    fn trapped_knight() {
        assert_eq!(name("n6k/8/3P4/P7/8/8/4B3/6K1 w - - 0 1", "e2f3 h8g8 f3a8"), ["trapped piece"]);
    }

    #[test]
    fn check_before_recapturing() {
        let board = Board::from_str("4k3/8/8/8/3n4/8/8/3QKB2 w - - 0 1").unwrap();
        let line = ["f1b5", "e8f8", "d1d4"].map(String::from);
        let found = find(&board, &line, false, Some(Square::D4));
        assert!(found.contains(&"in-between move"), "{found:?}");
    }
}
