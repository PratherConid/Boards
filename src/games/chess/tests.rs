use super::*;

fn perft(game: &Chess, b: &Board, depth: usize) -> usize {
    if depth == 0 {
        return 1;
    }
    game.legal(b, &mut b.budget())
        .unwrap()
        .into_iter()
        .map(|m| perft(game, &game.advance(b, m), depth - 1))
        .sum()
}
#[test]
fn reference_counts() {
    for (config, depth, count) in [
        (json!({}), 4, 197_281),
        (
            json!({"fen":"r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"}),
            3,
            97_862,
        ),
    ] {
        let game = Chess::new(config).unwrap();
        assert_eq!(perft(&game, &game.start, depth), count);
    }
}
#[test]
fn stalemate_depends_on_adjudication() {
    let standard = Chess::new(json!({"fen":"8/8/8/8/8/k7/2q5/K7 w - - 0 1"})).unwrap();
    let p = standard.initial().unwrap();
    let result = p.result.unwrap();
    assert_eq!(result.kind, "stalemate");
    assert!(result.winners.is_empty());

    let hex = |position: &str| {
        Chess::new(json!({"variant":"hexagonal", "size":6, "position":position})).unwrap()
    };
    let game = hex("w Ka1 ka3 qd2");
    let p = game.initial().unwrap();
    let result = p.result.as_ref().unwrap();
    assert_eq!(result.kind, "stalemate");
    assert_eq!(result.winners, [Id::from(1)]);
    assert_eq!(game.view(&p)["scores"], json!([0.25, 0.75]));

    let kings = hex("w Ka1 ka3").initial().unwrap();
    assert_eq!(kings.result.unwrap().kind, "dead-position");
}

#[test]
fn hex_openings_fit_and_reopen_without_the_seed() {
    for size in 3..=13 {
        for seed in [None, Some(7), Some(42)] {
            let mut start = json!({"variant":"hexagonal","size":size,"seed":seed});
            // In rank order the 19-cell ordinary opening leaves White checkmated.
            if size == 3 && seed.is_none() {
                let game = Chess::new(start.clone()).unwrap();
                let result = game.initial().unwrap().result.unwrap();
                assert_eq!(result.kind, "checkmate");
                assert_eq!(result.winners, [Id::from(1)]);
                start["checkAttackOnKing"] = json!(false);
            }
            let game = Chess::new(start).unwrap();
            if seed.is_none() {
                assert_eq!(
                    game.start.cells.iter().filter(|p| p.abs() > PAWN).count(),
                    16
                );
            }
            assert_eq!(game.start.cells.len(), 3 * size * (size - 1) + 1);
            assert!(game.initial().unwrap().result.is_none());
            let config = &game.info.extra["resolved"];
            assert!(config.get("seed").is_none());
            assert_eq!(
                Chess::new(config.clone()).unwrap().start.cells,
                game.start.cells
            );
        }
    }
    for position in ["w Kg1 kg1", "b Ka1 kg12", "w Ka1 Kc3", "w Ka1 kg10 Pf11"] {
        assert!(Chess::new(json!({"variant":"hexagonal","size":6,"position":position})).is_err());
    }
}

#[test]
fn king_safety_filters_the_compiled_candidates() {
    for (fen, from, to) in [
        // A knight pinned to e8 still defends d5.
        ("4k3/4n3/8/2K5/8/8/8/4R3 w - - 0 1", 34, 35),
        // A pawn attacks the empty transit square f1. Neither endpoint is attacked.
        ("k7/8/8/8/8/8/4p3/4K2R w K - 0 1", 4, 6),
        // Capturing en passant uncovers the e-file.
        ("4r2k/8/8/3pP3/8/8/8/4K3 w - d6 0 2", 36, 43),
    ] {
        let game = Chess::new(json!({"fen":fen})).unwrap();
        let b = &game.start;
        let matches = |m: &Step| m.from.index() == from && m.to.index() == to;
        assert!(
            game.pseudo_legal(b, &mut b.budget())
                .unwrap()
                .iter()
                .any(matches),
            "{fen}"
        );
        let legal = game.legal(b, &mut b.budget()).unwrap();
        assert!(!legal.iter().any(matches), "{fen}");
        if b.ep.is_some() {
            let mut without_ep = b.clone();
            without_ep.ep = None;
            assert!(b.key(&legal) == without_ep.key(&legal));
        }
        let unchecked = Chess::new(json!({"fen":fen, "checkAttackOnKing":false})).unwrap();
        let b = &unchecked.start;
        let moves = unchecked.legal(b, &mut b.budget()).unwrap();
        assert!(moves.iter().any(matches), "{fen}");
        assert!(moves == unchecked.pseudo_legal(b, &mut b.budget()).unwrap());
    }
}
