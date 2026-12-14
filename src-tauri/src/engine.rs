use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

#[cfg(target_os = "android")]
use crate::native_stockfish::{self, NativeStockfish};
#[cfg(not(target_os = "android"))]
use crate::process_stockfish::{self, ProcessStockfish};
use maia_core::ModelSource;
#[cfg(not(target_os = "android"))]
use std::path::Path;

// scores are from the side to move's perspective
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PvLine {
    pub multipv: u32,
    pub depth: u32,
    pub score_cp: Option<i32>,
    // positive: the side to move mates
    pub mate: Option<i32>,
    pub pv: Vec<String>,
}

fn parse_info_line(line: &str) -> Option<PvLine> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let mut multipv = 1u32;
    let mut depth = 0u32;
    let mut score_cp = None;
    let mut mate = None;
    let mut pv: Vec<String> = Vec::new();

    let mut i = 0;
    while i < tokens.len() {
        match tokens[i] {
            "lowerbound" | "upperbound" => return None,
            "multipv" => {
                multipv = tokens.get(i + 1)?.parse().ok()?;
                i += 2;
            }
            "depth" => {
                depth = tokens.get(i + 1).and_then(|s| s.parse().ok()).unwrap_or(0);
                i += 2;
            }
            "score" => match tokens.get(i + 1).copied() {
                Some("cp") => {
                    score_cp = tokens.get(i + 2).and_then(|s| s.parse().ok());
                    i += 3;
                }
                Some("mate") => {
                    mate = tokens.get(i + 2).and_then(|s| s.parse().ok());
                    i += 3;
                }
                _ => i += 1,
            },
            "pv" => {
                pv = tokens[i + 1..].iter().map(|s| s.to_string()).collect();
                break;
            }
            _ => i += 1,
        }
    }

    // mated/stalemated positions report `depth 0` with a score and no pv
    let terminal = depth == 0 && (score_cp.is_some() || mate.is_some());
    if pv.is_empty() && !terminal {
        None
    } else {
        Some(PvLine {
            multipv,
            depth,
            score_cp,
            mate,
            pv,
        })
    }
}

pub const CANCELLED: &str = "cancelled";

enum Link {
    Local(Sender<String>),
    #[cfg(target_os = "android")]
    Native(NativeStockfish),
    #[cfg(not(target_os = "android"))]
    Process(ProcessStockfish),
}

pub struct Engine {
    link: Link,
    rx: Receiver<String>,
    cancel: Option<Arc<AtomicBool>>,
}

impl Engine {
    pub fn spawn_maia(model: ModelSource, args: &[String]) -> Result<Self, String> {
        log::info!("[engine] starting in-process Maia");
        let (tx, rx) = maia_core::spawn_thread(model, args.to_vec())?;
        Engine { link: Link::Local(tx), rx, cancel: None }.handshake()
    }

    #[cfg(target_os = "android")]
    pub fn spawn_native_stockfish() -> Result<Self, String> {
        let (native, rx) = native_stockfish::start()?;
        Engine { link: Link::Native(native), rx, cancel: None }.handshake()
    }

    #[cfg(not(target_os = "android"))]
    pub fn spawn_process_stockfish(path: &Path) -> Result<Self, String> {
        let (process, rx) = process_stockfish::start(path)?;
        Engine { link: Link::Process(process), rx, cancel: None }.handshake()
    }

    pub fn set_cancel(&mut self, flag: Option<Arc<AtomicBool>>) {
        self.cancel = flag;
    }

    fn handshake(mut self) -> Result<Self, String> {
        let started = Instant::now();
        self.send("uci")?;
        if self.wait_for("uciok", Duration::from_secs(30)).is_none() {
            return Err("engine did not respond to 'uci' (uciok not received)".into());
        }

        self.send("isready")?;
        // model load can be slow
        if self.wait_for("readyok", Duration::from_secs(180)).is_none() {
            return Err(
                "engine did not respond to 'isready' - it may still be loading the model".into(),
            );
        }

        log::debug!("[engine] handshake took {} ms", started.elapsed().as_millis());
        Ok(self)
    }

    pub fn send(&mut self, line: &str) -> Result<(), String> {
        match &mut self.link {
            Link::Local(tx) => tx
                .send(line.to_string())
                .map_err(|_| "the Maia engine thread has stopped".to_string()),
            #[cfg(target_os = "android")]
            Link::Native(sf) => sf.write(line),
            #[cfg(not(target_os = "android"))]
            Link::Process(sf) => sf.write(line),
        }
    }

    pub fn wait_for(&self, prefix: &str, timeout: Duration) -> Option<String> {
        let deadline = Instant::now() + timeout;
        loop {
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            match self.rx.recv_timeout(deadline - now) {
                Ok(line) => {
                    if line.starts_with(prefix) {
                        return Some(line);
                    }
                }
                Err(RecvTimeoutError::Timeout) => return None,
                Err(RecvTimeoutError::Disconnected) => {
                    log::warn!("[engine] output closed while waiting for '{prefix}'");
                    return None;
                }
            }
        }
    }

    // Elo sets both sides; oppo_elo then overrides the rating Maia-3 assumes for the other player
    pub fn set_elo(&mut self, elo: u32, oppo_elo: Option<u32>) -> Result<(), String> {
        self.send(&format!("setoption name Elo value {elo}"))?;
        if let Some(oppo) = oppo_elo {
            self.send(&format!("setoption name OppoElo value {oppo}"))?;
        }
        Ok(())
    }

    pub fn set_threads_and_hash(&mut self, threads: u32, hash_mb: u32) -> Result<(), String> {
        self.send(&format!("setoption name Threads value {threads}"))?;
        self.send(&format!("setoption name Hash value {hash_mb}"))
    }

    // nodes 1: Maia is one forward pass, search depth changes nothing; full move list feeds --use-uci-history
    pub fn best_move(&mut self, start_fen: &str, moves: &[String], timeout: Duration) -> Result<String, String> {
        let started = Instant::now();
        self.send(&position_command(start_fen, moves))?;
        self.send("go nodes 1")?;
        let Some(line) = self.wait_for("bestmove", timeout) else {
            log::warn!(
                "[engine] no bestmove after {}s (start {start_fen}, {} moves)",
                timeout.as_secs(),
                moves.len()
            );
            self.resync();
            return Err("timed out waiting for bestmove".into());
        };
        log::debug!("[engine] {line} ({} moves, {} ms)", moves.len(), started.elapsed().as_millis());
        line.split_whitespace()
            .nth(1)
            .map(|s| s.to_string())
            .ok_or_else(|| format!("could not parse bestmove line: {line}"))
    }

    pub fn set_multipv(&mut self, n: u32) -> Result<(), String> {
        self.send(&format!("setoption name MultiPV value {n}"))
    }

    pub fn analyze(
        &mut self,
        fen: &str,
        depth: u32,
        multipv: u32,
        timeout: Duration,
    ) -> Result<Vec<PvLine>, String> {
        self.set_multipv(multipv.max(1))?;
        self.send(&format!("position fen {}", uci_fen(fen)))?;
        // movetime makes Stockfish return its best-so-far instead of tripping the hard timeout below
        self.send(&format!("go depth {depth} movetime {}", timeout.as_millis()))?;
        self.read_search(timeout + Duration::from_secs(5))
    }

    // searchmoves, so a likely human blunder still gets a real eval instead of falling off the top-N
    pub fn analyze_candidates(
        &mut self,
        fen: &str,
        depth: u32,
        candidates: &[String],
        timeout: Duration,
    ) -> Result<Vec<PvLine>, String> {
        if candidates.is_empty() {
            return Ok(Vec::new());
        }
        self.set_multipv(candidates.len() as u32)?;
        self.send(&format!("position fen {}", uci_fen(fen)))?;
        self.send(&format!(
            "go depth {depth} searchmoves {}",
            candidates.join(" ")
        ))?;
        self.read_search(timeout)
    }

    // Wipes Stockfish's hash so a re-analysis doesn't lean on the previous run's entries
    pub fn new_game(&mut self) -> Result<(), String> {
        self.send("ucinewgame")?;
        self.send("isready")?;
        self.wait_for("readyok", Duration::from_secs(10))
            .map(|_| ())
            .ok_or_else(|| "engine did not answer isready".to_string())
    }

    // a search that outlived its timeout would otherwise leave a stray `bestmove` for the next request to pick up
    fn resync(&mut self) {
        if self.send("stop").is_ok()
            && self.send("isready").is_ok()
            && self.wait_for("readyok", Duration::from_secs(5)).is_none()
        {
            log::warn!("[engine] no readyok after stop, the engine may be stuck");
        }
    }

    fn read_search(&mut self, timeout: Duration) -> Result<Vec<PvLine>, String> {
        let deadline = Instant::now() + timeout;
        let mut lines: HashMap<u32, PvLine> = HashMap::new();

        loop {
            if self.cancel.as_ref().is_some_and(|c| c.load(Ordering::SeqCst)) {
                self.resync();
                return Err(CANCELLED.into());
            }
            let now = Instant::now();
            if now >= deadline {
                log::warn!("[engine] analysis timed out after {}s", timeout.as_secs());
                self.resync();
                return Err("timed out waiting for analysis".into());
            }
            // short slices so a cancel lands even when Stockfish is quiet between depths
            match self.rx.recv_timeout((deadline - now).min(Duration::from_millis(200))) {
                Ok(line) => {
                    if line.starts_with("bestmove") {
                        break;
                    } else if line.starts_with("info") {
                        if let Some(pv) = parse_info_line(&line) {
                            lines.insert(pv.multipv, pv);
                        }
                    }
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    log::error!("[engine] output closed mid-search, the process likely died");
                    return Err("engine closed unexpectedly during analysis".into());
                }
            }
        }

        if lines.is_empty() {
            return Err("engine returned no analysis lines".into());
        }
        let mut result: Vec<PvLine> = lines.into_values().collect();
        result.sort_by_key(|l| l.multipv);
        Ok(result)
    }

    pub fn maia_insights(
        &mut self,
        start_fen: &str,
        moves: &[String],
        ratings: &[u32],
        timeout: Duration,
    ) -> Result<MaiaInsights, String> {
        self.send(&position_command(start_fen, moves))?;
        let list: Vec<String> = ratings.iter().map(|r| r.to_string()).collect();
        self.send(&format!("insights {}", list.join(" ")))?;
        let line = self
            .wait_for("insights ", timeout)
            .ok_or("timed out waiting for Maia insights (is the engine out of date?)")?;
        serde_json::from_str(&line["insights ".len()..])
            .map_err(|e| format!("could not parse Maia insights: {e}"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaiaInsights {
    pub ratings: Vec<u32>,
    pub policies: Vec<HashMap<String, f64>>,
    /// Side to move's expected score (win + draw/2).
    pub win_prob: Vec<f64>,
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.send("quit");
    }
}

// the chess crate writes the ep square as the pawn's square (d4); UCI wants the target (d3)
fn uci_fen(fen: &str) -> String {
    let mut fields: Vec<String> = fen.split_whitespace().map(String::from).collect();
    if fields.len() >= 4 && fields[3].len() == 2 {
        let rank = if fields[1] == "w" { '6' } else { '3' };
        fields[3] = format!("{}{}", &fields[3][..1], rank);
    }
    fields.join(" ")
}

fn position_command(start_fen: &str, moves: &[String]) -> String {
    let fen = uci_fen(start_fen);
    if moves.is_empty() {
        format!("position fen {fen}")
    } else {
        format!("position fen {fen} moves {}", moves.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_centipawn_line() {
        let l = parse_info_line("info depth 12 multipv 2 score cp -35 nodes 1 pv e7e5 g1f3").unwrap();
        assert_eq!((l.multipv, l.depth, l.score_cp, l.mate), (2, 12, Some(-35), None));
        assert_eq!(l.pv, ["e7e5", "g1f3"]);
    }

    #[test]
    fn parses_a_mate_line() {
        let l = parse_info_line("info depth 5 score mate 3 pv d1h5").unwrap();
        assert_eq!(l.mate, Some(3));
    }

    #[test]
    fn ignores_bound_lines() {
        assert!(parse_info_line("info depth 9 score cp 40 lowerbound pv e2e4").is_none());
        assert!(parse_info_line("info depth 9 score cp 40 upperbound pv e2e4").is_none());
    }

    #[test]
    fn keeps_terminal_positions_without_a_pv() {
        assert!(parse_info_line("info depth 0 score mate 0").is_some());
        assert!(parse_info_line("info string hello").is_none());
    }

    #[test]
    fn en_passant_square_is_converted_for_uci() {
        let fen = uci_fen("4k3/8/8/3pP3/8/8/8/4K3 w - d5 0 1");
        assert_eq!(fen.split_whitespace().nth(3), Some("d6"));
    }
}
