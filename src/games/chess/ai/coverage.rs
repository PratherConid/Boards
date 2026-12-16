//! Measure both armies on the current board before king-safety filtering.
//! All neighborhoods come from the piece rules, including the royal's.
use super::*;

struct Coverage {
    mobility: usize,
    controlled: Vec<bool>,
    control: usize,
    defended: usize,
    royal_zone: Vec<usize>,
}

impl Coverage {
    fn measure(game: &Chess, board: &Board, side: i8) -> Result<Self> {
        let mut result = Self {
            mobility: 0,
            controlled: vec![false; board.cells.len()],
            control: 0,
            defended: 0,
            royal_zone: vec![],
        };
        game.visit_moves_and_attacks(
            board,
            side,
            |step| {
                // The pawn program emits all four promotions for one destination.
                if step.promote.is_none_or(|kind| kind == PROMOTIONS[0]) {
                    result.mobility += 1;
                }
            },
            |from, to| {
                if pieces::royal(board.cells[from]) {
                    result.royal_zone.push(to);
                }
                if !result.controlled[to] {
                    result.controlled[to] = true;
                    result.control += 1;
                    if board.cells[to] * side > 0 {
                        result.defended += 1;
                    }
                }
            },
        )?;
        Ok(result)
    }

    fn royal_pressure(&self, enemy: &Self) -> f32 {
        let exposed = self
            .royal_zone
            .iter()
            .filter(|&&i| enemy.controlled[i])
            .count();
        exposed as f32 / self.royal_zone.len().max(1) as f32
    }
}

// Use bounded differences so that higher board degree and larger armies
// don't drown out material. Smooth small counts, especially in endgames.
fn balance(white: usize, black: usize) -> f32 {
    let (w, b) = (white as f32, black as f32);
    (w - b) / (w + b + 2.)
}

pub(super) fn score(game: &Chess, board: &Board) -> Result<f32> {
    let white = Coverage::measure(game, board, 1)?;
    let black = Coverage::measure(game, board, -1)?;
    Ok(0.6 * balance(white.mobility, black.mobility)
        + 0.5 * balance(white.control, black.control)
        + 0.4 * balance(white.defended, black.defended)
        + 4.0 * (black.royal_pressure(&white) - white.royal_pressure(&black)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_counts_each_defended_piece_and_controlled_square_once() -> Result<()> {
        let game = Chess::new(json!({}))?;
        let white = Coverage::measure(&game, &game.start, 1)?;
        // White controls b1–g1 and all of ranks 2 and 3, even where
        // multiple pieces defend the same pawn or attack the same square.
        assert_eq!(
            (white.mobility, white.control, white.defended),
            (20, 22, 14)
        );
        assert_eq!(score(&game, &game.start)?, 0.);
        let promotion = Chess::new(json!({"fen":"7k/P7/8/8/8/8/8/K7 w - - 0 1"}))?;
        let white = Coverage::measure(&promotion, &promotion.start, 1)?;
        assert_eq!(white.mobility, 4); // three king steps and one promotion site
        Ok(())
    }

    #[test]
    fn graph_piece_can_threaten_the_royal_zone_without_moving_there() -> Result<()> {
        let vertices: Vec<_> = (0..5).map(|i| json!({"label":format!("V{i}")})).collect();
        let game = Chess::new(json!({
            "variant":"graph",
            "board":{"vertices":vertices,"edges":[[0,1],[1,2],[2,3],[3,4]]},
            "position":"w KV0 JV1 kV4",
            "customPieces":[{"name":"jumper","symbol":"J","program":
                "attacks(A,T) :- source(A), straight(A,B,T).
                 pseudoLegalMove(A,T) :- source(A), adjacent(A,T), available(T)."}]
        }))?;
        let white = Coverage::measure(&game, &game.start, 1)?;
        let black = Coverage::measure(&game, &game.start, -1)?;
        assert_eq!(white.mobility, 1); // J can step to V2 but attacks V3
        assert_eq!(white.controlled, [false, true, false, true, false]);
        assert_eq!(black.mobility, 1); // V3 is pseudo-legal even though attacked
        assert_eq!(black.royal_pressure(&white), 1.);
        assert_eq!(white.royal_pressure(&black), 0.);
        Ok(())
    }
}
