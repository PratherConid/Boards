use super::*;
use crate::game::{Game, Sampler};
use crate::go::tests::{play, rules};
use serde_json::{json, Value};

fn setup(stones: &[u64], edges: &[[usize; 2]], players: usize, options: Value) -> Go {
    let turns: Vec<_> = (0..players)
        .map(|i| json!({"player":i,"stones":[i+1]}))
        .collect();
    let palette = ["#101010", "#eeeeee", "#ea5116", "#47a2c4"];
    let mut base = rules(stones.len(), edges);
    base["seatCount"] = json!(players);
    base["scoring"] = json!(crate::go::Scoring::area(players));
    base["stones"] = json!(&palette[..players]);
    base["turns"] = json!(turns);
    base["setup"] = json!(stones);
    base["koRule"] = json!("situational");
    base.as_object_mut()
        .unwrap()
        .extend(options.as_object().unwrap().clone());
    Go::new(base).unwrap()
}

fn cost(stones: &[u64], edges: &[[usize; 2]], site: usize) -> f32 {
    let game = setup(stones, edges, 2, json!({}));
    let p = game.initial().unwrap();
    let (_, at) = position(&game, &p);
    let mut prior = Prior::new(&game, &p, &at);
    let m = *p
        .state
        .legal
        .placements
        .iter()
        .find(|m| m.site() == site)
        .unwrap();
    prior.read(m).eye_cost
}

#[test]
fn an_empty_vertex_shares_one_unit_across_its_neighbors() {
    // The two centers have the same number of liberties. At 0 all neighbors
    // are leaves, while at 3 they divide their credit between two sites.
    let g = setup(
        &[0; 8],
        &[[0, 1], [0, 2], [3, 4], [3, 5], [4, 6], [5, 7]],
        2,
        json!({}),
    );
    let p = g.initial().unwrap();
    let weights = evaluate(&g, &p, &[], &[0, 3]).logits;
    assert!(weights[0] > weights[1]);
}

#[test]
fn preserve_a_rim_but_allow_a_needed_connection() {
    // Two chains both supported by the opposite vacant site.
    assert!(cost(&[1, 0, 1, 0], &[[0, 1], [1, 2], [2, 3], [3, 0]], 1) > 5.);
    // A chain on the end is in atari. Joining it saves it.
    assert_eq!(
        cost(&[1, 0, 1, 0, 0], &[[0, 1], [1, 2], [2, 3], [2, 4]], 1),
        0.
    );
    // The two neighboring stones are connected by a distant route.
    assert!(
        cost(
            &[1, 0, 1, 1, 1, 0, 0],
            &[[0, 1], [1, 2], [2, 3], [3, 4], [4, 0], [4, 5], [2, 6]],
            1
        ) > 6.
    );
    // Two tightly enclosed consecutive empties, then a three-point split.
    assert!(cost(&[1, 0, 0, 0], &[[0, 1], [1, 2], [2, 0], [0, 3]], 1) > 3.);
    assert_eq!(
        cost(&[1, 0, 0, 0], &[[0, 1], [0, 2], [0, 3], [1, 2], [2, 3]], 2),
        0.
    );
}

#[test]
fn distant_capture_opens_the_second_liberty() {
    // The move on 0 joins friendly 1, capturing 2 and 3. Stone 3 only
    // touches 1. Counting the direct opponent at 2 would miss a liberty.
    let g = setup(
        &[0, 1, 2, 2],
        &[[0, 1], [0, 2], [2, 3], [3, 1]],
        2,
        json!({}),
    );
    let p = g.initial().unwrap();
    let (_, at) = position(&g, &p);
    let mut prior = Prior::new(&g, &p, &at);
    let t = prior.read(p.state.legal.placements[0]);
    assert_eq!((t.size, t.saved, t.taken, t.liberties), (2, 1, 2, 2));
}

#[test]
fn conditional_actions_use_the_same_best_weight() {
    let game = setup(
        &[0, 0, 0, 0],
        &[[0, 1], [1, 2], [2, 3], [3, 0]],
        2,
        json!({
            "stones":["#000000","#ffffff","#101010"],
            "scoring":[
                {"stones":[1,0],"territory":[1,0],"captures":[[0,0],[0,0]]},
                {"stones":[0,1],"territory":[0,1],"captures":[[0,0],[0,0]]},
                {"stones":[0,0],"territory":[0,0],"captures":[[0,0],[0,0]]}
            ],
            "turns":[{"player":0,"stones":[1,2,3],"protected":[3],"friendly":[3]},{"player":1,"stones":[2]}]
        }),
    );
    let p = game.initial().unwrap();
    for i in 0..4 {
        let actions = game.draft(&p, &[i]).next;
        let colors = evaluate(&game, &p, &[i], &actions);
        assert_eq!(actions.len(), 3);
        assert!(colors.logits[0] > colors.logits[2] && colors.logits[2] > colors.logits[1]);
        assert_eq!(colors.logits[0], evaluate(&game, &p, &[], &[i]).logits[0]);
    }
}

#[test]
fn prospective_liberties_match_played_positions() {
    let mut rng = Sampler(963017);
    let (mut suicide, mut captures) = (false, false);
    for _ in 0..16 {
        let n = 6 + rng.index(25);
        let mut edges = Vec::new();
        let rarity = 2 + rng.index(10);
        for i in 0..n {
            for j in i + 1..n {
                if j == i + 1 || rng.index(rarity) == 0 {
                    edges.push([i, j]);
                }
            }
        }
        let count = 2 + rng.index(3);
        let game = setup(
            &vec![0; n],
            &edges,
            count,
            json!({"allowSuicide":rng.index(2)==0}),
        );
        let mut p = game.initial().unwrap();
        for _ in 0..(2 * n) {
            if p.result.is_some() {
                break;
            }
            let (forecast, at) = position(&game, &p);
            let values = forecast.outcomes;
            assert_eq!(values.len(), count * (count - 1) / 2 * 3);
            crate::ai::check_probabilities(&values, 3).unwrap();
            let mut prior = Prior::new(&game, &p, &at);
            for &m in &p.state.legal.placements {
                let t = prior.read(m);
                let next = game.play(&p, &game.complete_placement(&p, &m)).unwrap();
                let after = next.state.world.board.group_at(m.site());
                assert_eq!(after.is_none(), m.self_capture);
                if let Some(group) = after {
                    assert_eq!(t.liberties, group.liberties.len().min(4));
                    assert_eq!(t.size, group.members.len());
                    assert_eq!(
                        t.taken,
                        p.state.world.board.occupied() + 1 - next.state.world.board.occupied()
                    );
                    captures |= t.taken > 0;
                } else {
                    suicide = true;
                }
                assert!(prior.weight(m).is_finite());
            }
            let choice = game.random_move(&p, &[], &mut rng).unwrap();
            p = game.play(&p, &choice).unwrap();
        }
    }
    assert!(suicide && captures);
}

#[test]
fn the_last_placement_cannot_be_recaptured() {
    // Playing on 1 reduces the opponent's area on the last ply even
    // though the new stone has just one liberty, at 2.
    fn invasion(limit: u64) -> f32 {
        let g = setup(
            &[2, 0, 0, 2, 0],
            &[[0, 1], [1, 2], [2, 3], [3, 4], [4, 0]],
            2,
            json!({"maxPlies":limit}),
        );
        let p = g.initial().unwrap();
        let (_, at) = position(&g, &p);
        let mut prior = Prior::new(&g, &p, &at);
        let m = *p
            .state
            .legal
            .placements
            .iter()
            .find(|m| m.site() == 1)
            .unwrap();
        let t = prior.read(m);
        assert_eq!((t.liberties, t.taken), (1, 0));
        prior.weight(m)
    }
    assert!(invasion(1) > invasion(2));
}

#[test]
fn simple_ko_discourages_a_cycle_without_forbidding_its_moves() {
    // Three independent captures rotate back to the same board after six moves.
    let g = setup(
        &[0, 2, 1, 0, 0, 2],
        &[[0, 1], [2, 3], [4, 5]],
        2,
        json!({"koRule":"simple"}),
    );
    let start = g.initial().unwrap();
    let mut p = start.clone();
    for site in [0, 3, 4, 1, 2, 5] {
        p = play(&g, &p, &[site]);
    }
    assert_eq!(p.state.world.cells(), start.state.world.cells());
    assert_eq!(g.draft(&p, &[]).next, [0]); // Immediate recapture on 4 remains illegal.
    let weight = |p| evaluate(&g, p, &[], &[0]).logits[0];
    assert!(weight(&p) < weight(&start));
    assert_eq!(weight(&g.initial().unwrap()), weight(&start));
}
