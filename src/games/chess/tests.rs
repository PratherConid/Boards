use super::*;

fn perft(game: &Chess, b: &Board, depth: usize) -> usize {
    if depth == 0 {
        return 1;
    }
    game.legal(b)
        .into_iter()
        .map(|m| perft(game, &game.advance(b, m), depth - 1))
        .sum()
}
#[test]
fn reference_counts() {
    for (fen, depth, count) in [
        (fen::START, 3, 8902),
        (
            "r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1",
            2,
            2039,
        ),
    ] {
        let game = Chess::new(&json!({"fen":fen})).unwrap();
        assert_eq!(perft(&game, &game.start, depth), count);
    }
}
#[test]
fn hexagonal_stalemate() {
    let game = Chess::new(&json!({"variant":"hexagonal"})).unwrap();
    let mut p = game.initial();
    assert_eq!(p.state.moves.len(), 51);
    p.state.moves.clear();
    p.result = game.ending(&p.state);
    assert_eq!(game.view(&p)["scores"], json!([0.25, 0.75]));
}
