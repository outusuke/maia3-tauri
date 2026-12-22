use chess::{Board, ChessMove, Error};
use serde::Serialize;
use std::str::FromStr;

/// Variations are discarded; only the mainline is kept.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedGame {
    pub headers: Vec<(String, String)>,
    /// Always the actual starting FEN, standard or custom, not only when a [FEN] header exists.
    pub start_fen: String,
    pub sans: Vec<String>,
    pub ucis: Vec<String>,
    /// FEN after each ply, so the frontend can browse a loaded game before any engine pass.
    pub fens: Vec<String>,
    pub result: Option<String>,
    /// Games after the first one in the pasted text, which are not loaded.
    pub extra_games: usize,
}

pub fn parse_pgn(pgn: &str) -> Result<ParsedGame, String> {
    let pgn = pgn.trim_start_matches('\u{feff}');
    let mut headers = Vec::new();
    let mut start_fen_header = None;
    let mut movetext = String::new();
    let mut extra_games = 0;
    let mut first_game_done = false;
    let mut in_movetext = false;
    let mut in_brace = false;

    for line in pgn.lines() {
        let line = line.trim();
        if is_tag_pair(line) {
            if in_movetext {
                first_game_done = true;
                extra_games += 1;
                in_movetext = false;
            }
            if first_game_done {
                continue;
            }
            if let Some((key, value)) = parse_header(line) {
                if key.eq_ignore_ascii_case("FEN") {
                    start_fen_header = Some(value.clone());
                }
                headers.push((key, value));
            }
        } else {
            let line = strip_line_comment(line, &mut in_brace);
            if line.trim().is_empty() {
                continue;
            }
            in_movetext = true;
            if !first_game_done {
                movetext.push_str(&line);
                movetext.push(' ');
            }
        }
    }

    let start_board = match &start_fen_header {
        Some(fen) => Board::from_str(fen).map_err(|e| format!("invalid [FEN] header: {e}"))?,
        None => Board::default(),
    };

    let stripped = strip_comments_and_variations(&movetext);
    let tokens = tokenize(&stripped);

    let mut board = start_board;
    let mut sans = Vec::new();
    let mut ucis = Vec::new();
    let mut fens = Vec::new();
    let mut result = None;

    for tok in tokens {
        if matches!(tok.as_str(), "e.p." | "e.p" | "ep") {
            continue;
        }
        if is_result_token(&tok) {
            result = Some(tok);
            break;
        }
        let clean = strip_annotation_glyphs(&normalize_san(&tok));
        if clean.is_empty() {
            continue;
        }
        let mv = san_to_move(&board, &clean).map_err(|_| match sans.last() {
            Some(prev) => format!("Can't play '{tok}' after '{prev}': it isn't a legal move there."),
            None => format!("Can't read '{tok}' as a first move. Is this a PGN?"),
        })?;
        ucis.push(mv.to_string());
        sans.push(clean);
        board = board.make_move_new(mv);
        fens.push(format!("{board}"));
    }

    if sans.is_empty() {
        return Err("No moves found in that PGN.".into());
    }

    Ok(ParsedGame {
        headers,
        start_fen: format!("{start_board}"),
        sans,
        ucis,
        fens,
        result,
        extra_games,
    })
}

/// Used by "Analyze This Game" so a played game skips the PGN text round trip.
pub fn parse_sans(sans_in: &[String], start_fen: Option<&str>) -> Result<ParsedGame, String> {
    let start_board = match start_fen {
        Some(fen) if !fen.trim().is_empty() => {
            Board::from_str(fen).map_err(|e| format!("invalid starting FEN: {e}"))?
        }
        _ => Board::default(),
    };

    let mut board = start_board;
    let mut sans = Vec::new();
    let mut ucis = Vec::new();
    let mut fens = Vec::new();

    for tok in sans_in {
        let clean = strip_annotation_glyphs(tok);
        if clean.is_empty() {
            continue;
        }
        let mv = san_to_move(&board, &clean)
            .map_err(|e| format!("could not replay move '{tok}' (position {}): {e}", board))?;
        ucis.push(mv.to_string());
        sans.push(clean);
        board = board.make_move_new(mv);
        fens.push(format!("{board}"));
    }

    Ok(ParsedGame {
        headers: Vec::new(),
        start_fen: format!("{start_board}"),
        sans,
        ucis,
        fens,
        result: None,
        extra_games: 0,
    })
}

/// chess's `from_san` only takes en passant captures written with an " e.p." suffix, which PGN doesn't use.
// also strips "=" since this crate wants "a8Q", not "a8=Q", for promotions
fn san_to_move(board: &Board, san: &str) -> Result<ChessMove, Error> {
    // from_san rejects castling written with a check/mate suffix, e.g. "O-O-O+"
    let normalized = san
        .replace('=', "")
        .trim_end_matches(|c| c == '+' || c == '#')
        .to_string();
    ChessMove::from_san(board, &normalized)
        .or_else(|first| ChessMove::from_san(board, &format!("{normalized} e.p.")).map_err(|_| first))
}

fn parse_header(line: &str) -> Option<(String, String)> {
    let inner = line.strip_prefix('[')?.strip_suffix(']')?;
    let sp = inner.find(' ')?;
    let key = inner[..sp].to_string();
    let value = inner[sp + 1..].trim().trim_matches('"').to_string();
    Some((key, value))
}

/// Tracks paren depth because variations can nest and contain {comments}.
fn strip_comments_and_variations(movetext: &str) -> String {
    let mut out = String::new();
    let mut paren_depth = 0i32;
    let mut in_comment = false;

    for ch in movetext.chars() {
        match ch {
            '{' => in_comment = true,
            '}' => in_comment = false,
            '(' if !in_comment => paren_depth += 1,
            ')' if !in_comment => paren_depth = (paren_depth - 1).max(0),
            _ if in_comment || paren_depth > 0 => {}
            other => out.push(other),
        }
    }
    out
}

/// Handles "1.e4" as well as "1. e4", and drops NAGs like $1.
fn tokenize(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw in text.split_whitespace() {
        let digits_end = raw
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(raw.len());
        let mut s = raw;
        if digits_end > 0 {
            let rest = &raw[digits_end..];
            if let Some(after_dots) = rest.strip_prefix('.') {
                let dots_end = after_dots
                    .find(|c: char| c != '.')
                    .map(|i| i + 1)
                    .unwrap_or(rest.len());
                s = &rest[dots_end..];
            }
        }
        if s.is_empty() || s.starts_with('$') {
            continue;
        }
        out.push(s.to_string());
    }
    out
}

/// A real tag pair like [Event "x"]; a wrapped comment line such as [%clk 0:10:00] is not one.
fn is_tag_pair(line: &str) -> bool {
    line.len() > 2
        && line.starts_with('[')
        && line.ends_with(']')
        && line[1..].starts_with(|c: char| c.is_ascii_alphabetic())
        && line.contains(" \"")
}

/// `;` starts a comment that runs to the end of the line, unless it sits inside a {comment}.
fn strip_line_comment(line: &str, in_brace: &mut bool) -> String {
    let mut out = String::new();
    for ch in line.chars() {
        match ch {
            '{' => *in_brace = true,
            '}' => *in_brace = false,
            ';' if !*in_brace => break,
            _ => {}
        }
        out.push(ch);
    }
    out
}

/// Accepts figurine pieces (♘) and zero castling (0-0) alongside standard SAN.
fn normalize_san(tok: &str) -> String {
    let t: String = tok
        .chars()
        .map(|c| match c {
            '♔' | '♚' => 'K',
            '♕' | '♛' => 'Q',
            '♖' | '♜' => 'R',
            '♗' | '♝' => 'B',
            '♘' | '♞' => 'N',
            other => other,
        })
        .collect();
    let bare = t.trim_end_matches(|c| matches!(c, '+' | '#' | '!' | '?'));
    if bare == "0-0" || bare == "0-0-0" {
        return t.replace('0', "O");
    }
    t
}

fn is_result_token(tok: &str) -> bool {
    matches!(tok, "1-0" | "0-1" | "1/2-1/2" | "*")
}

/// Leaves +/# alone; `san_to_move` strips them.
fn strip_annotation_glyphs(tok: &str) -> String {
    tok.trim_end_matches(|c| c == '!' || c == '?').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn castles_with_check_suffix() {
        let fen = "rnbk3r/ppp2ppp/5n2/4p3/1b2P3/2N1B3/PPP2PPP/R3KBNR w KQ - 0 1";
        let game = parse_sans(&["O-O-O+".to_string()], Some(fen)).unwrap();
        assert_eq!(game.ucis, vec!["e1c1"]);
    }

    #[test]
    fn illegal_move_error_names_both_moves_and_no_fen() {
        let err = parse_pgn("1. e4 e5 2. Nf6").unwrap_err();
        assert!(err.contains("'Nf6'") && err.contains("'e5'"), "{err}");
        assert!(!err.contains('/'), "{err}");
    }

    #[test]
    fn only_the_first_game_of_a_multi_game_file_is_loaded() {
        let two = "[Event \"A\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 1-0\n\n[Event \"B\"]\n[Result \"0-1\"]\n\n1. d4 d5 2. c4 e6 0-1\n";
        let game = parse_pgn(two).unwrap();
        assert_eq!(game.sans, vec!["e4", "e5", "Nf3", "Nc6"]);
        assert_eq!(game.extra_games, 1);
        assert_eq!(game.result.as_deref(), Some("1-0"));
        assert!(game.headers.iter().all(|(_, v)| v != "B"));
        let three = format!("{two}\n[Event \"C\"]\n\n1. c4 *\n");
        assert_eq!(parse_pgn(&three).unwrap().extra_games, 2);
        assert_eq!(parse_pgn("1. e4 e5 *").unwrap().extra_games, 0);
    }

    #[test]
    fn wrapped_comment_lines_do_not_end_the_game() {
        let wrapped = "[Event \"x\"]\n\n1. e4 {\n[%clk 0:10:00]\n} e5 2. Nf3 Nc6 *";
        let game = parse_pgn(wrapped).unwrap();
        assert_eq!(game.sans.len(), 4);
        assert_eq!(game.extra_games, 0);
        assert_eq!(game.headers.len(), 1);
    }

    #[test]
    fn common_spellings_load() {
        let setup = "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. d3 Bc5 ";
        assert_eq!(parse_pgn(&format!("{setup}5. 0-0 d6")).unwrap().sans[8], "O-O");
        assert_eq!(parse_pgn("1. d4 d5 2. Nc3 Nc6 3. Bf4 Bf5 4. Qd2 Qd7 5. 0-0-0 0-0-0").unwrap().sans.len(), 10);
        assert_eq!(parse_pgn("1. e4 a6 2. e5 d5 3. exd6 e.p. Qxd6").unwrap().sans.len(), 6);
        assert_eq!(parse_pgn("1. e4 e5 2. \u{265e}f3 \u{2658}c6").unwrap().sans.len(), 4);
        assert_eq!(parse_pgn("1. e4 e5 ; to the end of the line\n2. Nf3 Nc6").unwrap().sans.len(), 4);
        assert_eq!(parse_pgn("1. e4 { a; b } e5").unwrap().sans.len(), 2);
        let bom = parse_pgn("\u{feff}[Event \"x\"]\r\n\r\n1. e4 e5\r\n").unwrap();
        assert_eq!((bom.headers.len(), bom.sans.len()), (1, 2));
    }

    #[test]
    fn first_move_error_asks_if_it_is_a_pgn() {
        let err = parse_pgn("hello world").unwrap_err();
        assert!(err.contains("'hello'") && err.contains("PGN"), "{err}");
    }
}
