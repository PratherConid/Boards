use super::{algo::Captured, id_set::IdSet, *};
use crate::{
    ai::{Projection, Utility},
    graph::Graph,
    Id,
};
use std::collections::BTreeSet;

pub(super) fn board(size: usize, edges: &[[usize; 2]]) -> Value {
    let vertices: Vec<_> = (0..size).map(|i| json!({"label":i.to_string()})).collect();
    json!({"vertices":vertices, "edges":edges})
}

#[test]
fn merging_deduplicates_liberties_and_capture_is_simultaneous() {
    // 1 and 2 share both liberties. 4 and 5 would save each other if captured one at a time.
    let graph = Graph::parse(board(
        7,
        &[
            [0, 1],
            [0, 2],
            [1, 3],
            [2, 3],
            [0, 4],
            [4, 5],
            [5, 6],
            [6, 4],
        ],
    ))
    .unwrap();
    let parent = GoAlgoState::new(&graph, &[0, 1, 1, 0, 2, 3, 4]);
    let placed = parent.raw_place(&graph, 0, 1);
    assert_eq!(
        placed.group_at(2).unwrap().liberties,
        BTreeSet::from([3].map(Id::from))
    );
    assert_eq!(placed.group_at(1).unwrap().members.len(), 3);
    let (child, captured) = placed.capture(&graph, |c| [2, 3].contains(&c));
    assert_eq!(
        captured,
        [
            Captured {
                site: Id::from(4),
                color: 2
            },
            Captured {
                site: Id::from(5),
                color: 3
            }
        ]
    );
    assert_eq!(
        child.group_at(0).unwrap().liberties,
        BTreeSet::from([3, 4].map(Id::from))
    );
    assert_eq!(
        child.group_at(6).unwrap().liberties,
        BTreeSet::from([4, 5].map(Id::from))
    );
    assert!(child.group_at(4).is_none());
    assert_eq!(
        parent.group_at(1).unwrap().liberties,
        BTreeSet::from([0, 3].map(Id::from))
    );
    assert_eq!(
        parent.group_at(4).unwrap().liberties,
        BTreeSet::from([0].map(Id::from))
    );
}

// Express the small irregular graphs used by rule and policy tests in Cleg.
pub(super) fn rules(size: usize, edges: &[[usize; 2]]) -> Value {
    let mut neighbors = std::collections::BTreeMap::<usize, Vec<[usize; 1]>>::new();
    for &[a, b] in edges {
        neighbors.entry(a).or_default().push([b]);
    }
    let mut source =
        String::from("bool keep(number[] p) { return true; } number[][] adj(number[] p) {");
    for (a, row) in neighbors {
        source.push_str(&format!("if (p[0] == {a}) {{ return {row:?}; }}"));
    }
    source.push_str(&format!(
        "return [p]; }} subHcublatB([[0, {}]], keep, adj);",
        size - 1
    ));
    let graph = crate::cleg::preset(&source).unwrap();
    json!({
        "board":graph.definition(), "cleg":{"source":source, "seed":0},
        "seatCount":2, "koRule":"positional",
        "stones":["#000000","#ffffff"], "scoring":Scoring::area(2),
        "turns":[{"player":0,"stones":[1]}, {"player":1,"stones":[2]}]
    })
}

pub(super) fn play(go: &Go, p: &Position<State>, prefix: &[usize]) -> Position<State> {
    let choice = go.inspect(p, prefix).complete.unwrap();
    go.play(p, &choice).unwrap()
}

#[test]
fn concrete_go_requires_a_program_and_explicit_scoring() {
    let valid = rules(2, &[[0, 1]]);
    for name in ["cleg", "scoring"] {
        let mut cfg = valid.clone();
        cfg.as_object_mut().unwrap().remove(name);
        assert!(Go::new(cfg.clone()).is_err(), "missing {name}");
        cfg[name] = Value::Null;
        assert!(Go::new(cfg).is_err(), "null {name}");
    }
    let mut cfg = valid;
    cfg["cleg"]["source"] = json!("");
    assert!(Go::new(cfg).is_err());
}

#[test]
fn large_board_preserves_placement_and_group_ids() {
    let site = 1 << 16;
    let go = Go::new(rules(site + 1, &[[site - 1, site]])).unwrap();
    let start = go.initial().unwrap();
    let placed = play(&go, &start, &[site]);
    let group = placed.state.world.board.group_at(site).unwrap();
    assert_eq!(group.root(), Id::from(site));
    assert_eq!(group.liberties, BTreeSet::from([site - 1].map(Id::from)));
}

#[test]
fn equal_positions_share_ids_but_only_the_played_line_forbids_recapture() {
    let go = Go::new(rules(2, &[[0, 1]])).unwrap();
    let root = go.initial().unwrap();
    assert_eq!(root.state.legal.placements.len(), 2);
    assert_eq!(go.core.history.len(), 1);
    let black = play(&go, &root, &[0]);
    let captured = play(&go, &black, &[1]);
    let passed = play(&go, &root, &[]);
    let direct = play(&go, &passed, &[1]);
    assert_eq!(go.core.history.len(), 3);
    assert_eq!(captured.state.world.cells(), direct.state.world.cells());
    assert_eq!(go.inspect(&direct, &[]).next, [0]);
    assert!(go.inspect(&captured, &[]).next.is_empty());
    assert_eq!(root.state.legal.placements.len(), 2);
    go.after_rollback(std::slice::from_ref(&root));
    assert_eq!(go.core.history.len(), 1);
    assert_eq!(play(&go, &root, &[1]).state.world.cells(), [0, 1]);
}

#[test]
fn hypothetical_histories_share_ancestors_and_only_intern_within_their_batch() {
    let go = Go::new(rules(2, &[[0, 1]])).unwrap();
    let start = go.initial().unwrap();
    let root = go.simulation_root(&start);
    let black = play(&go, &root, &[0]);
    let capture = play(&go, &black, &[1]);
    let direct = play(&go, &play(&go, &root, &[]), &[1]);
    let boards = |p: &Position<State>| {
        p.state
            .world
            .history
            .boards()
            .map(<[u64]>::to_vec)
            .collect::<Vec<_>>()
    };
    assert_eq!(boards(&capture), [[0, 2], [1, 0], [0, 0]]);
    assert_eq!(boards(&direct), [[0, 2], [0, 0], [0, 0]]);
    assert!(go.inspect(&capture, &[]).next.is_empty());
    assert_eq!(go.inspect(&direct, &[]).next, [0]);
    assert_eq!(go.core.history.len(), 1);

    // Record a distinct position while the fork is still alive. Its IDs are
    // private to that fork, even if the real game now assigns the same number.
    let real = play(&go, &start, &[1]);
    assert_eq!(go.core.history.len(), 2);
    assert_eq!(boards(&real), [[0, 1], [0, 0]]);
    assert!(go.inspect(&play(&go, &black, &[1]), &[]).next.is_empty());
}

#[test]
fn passing_advances_simple_ko_but_preserves_superko_history() {
    for (rule, allowed) in [
        ("simple", true),
        ("positional", false),
        ("situational", false),
    ] {
        let mut config = rules(2, &[[0, 1]]);
        config["koRule"] = json!(rule);
        // The fourth turn returns to the same slot as the first placement.
        config["turns"] = json!([
            {"player":0,"stones":[1]}, {"player":1,"stones":[2]}, {"player":0,"stones":[1]}
        ]);
        let go = Go::new(config).unwrap();
        let black = play(&go, &go.initial().unwrap(), &[0]);
        let white = play(&go, &black, &[1]);
        let passed = play(&go, &white, &[]);
        assert_eq!(
            go.inspect(&passed, &[]).next.contains(&0),
            allowed,
            "{rule}"
        );
    }
}

#[test]
fn scoring_combines_color_counts_with_the_capturing_seats_row() {
    let mut config = rules(3, &[[0, 1], [1, 2]]);
    config["setup"] = json!([2, 0, 0]);
    config["komi"] = json!([1, 2]);
    config["maxPlies"] = json!(1);
    config["scoring"] = json!([
        {"territory":[2.5,-0.5], "stones":[-1,2], "captures":[[4,0],[0,4]]},
        {"territory":[0,0], "stones":[0,1], "captures":[[0.25,3],[-2,0]]}
    ]);
    let go = Go::new(config.clone()).unwrap();
    let end = play(&go, &go.initial().unwrap(), &[1]);
    // One black stone, two points of black territory, one white stone taken by seat 0.
    assert_eq!(end.state.world.captures, [[0, 0], [1, 0]]);
    let result = end.result.as_ref().unwrap();
    assert_eq!(result.winners, [Id::from(1usize)]);
    let target = GoUtility::default().base(&go).terminal(&go, &end, result);
    assert_eq!(target.scores, Some(vec![5.25, 6.]));

    config["scoring"][1]["captures"][0] = json!([1]);
    assert!(Go::new(config).is_err());
    let mut invalid = rules(1, &[]);
    invalid["scoreRule"] = json!("stone");
    assert!(Go::new(invalid).is_err());
}

#[test]
fn ko_allows_self_capture_when_cleanup_changes_the_position() {
    let mut config = rules(3, &[]);
    config["setup"] = json!([2, 0, 1]);
    config["allowSuicide"] = json!(true);
    // Give the opponent credit when seat 0 removes one of its own stones.
    let mut scoring = Scoring::area(2);
    scoring[0].captures[0][1] = 1.;
    config["scoring"] = json!(scoring);
    let go = Go::new(config).unwrap();
    let root = go.initial().unwrap();
    // Self-capture alone would repeat the root. Both isolated groups also disappear.
    let placed = play(&go, &root, &[1]);
    assert_eq!(placed.state.world.cells(), [0, 0, 0]);
    assert_eq!(placed.state.world.captures, [[2, 0], [1, 0]]);
    assert_eq!(go.core.score(&placed.state.world).seats, [0., 2.]);
    let passed = play(&go, &root, &[]);
    assert_eq!(passed.state.world.cells(), placed.state.world.cells());
    assert_eq!(passed.state.world.captures, [[1, 0], [1, 0]]);
    assert_eq!(go.core.score(&passed.state.world).seats, [0., 1.]);
    assert_eq!(root.state.world.captures, [[0; 2]; 2]);
    assert_eq!(go.core.history.len(), 2);
    let end = play(&go, &passed, &[]);
    assert!(end.result.is_some() && !end.state.legal.pass_allowed);
    assert!(end.state.legal.placements.is_empty());
}

#[test]
fn ko_rejects_repetition_created_by_expiring_protection() {
    for rule in ["simple", "positional", "situational"] {
        let mut config = rules(2, &[]);
        config["koRule"] = json!(rule);
        config["turns"][0]["protected"] = json!([1]);
        config["allowSuicide"] = json!(true);
        let go = Go::new(config).unwrap();
        let black = play(&go, &go.initial().unwrap(), &[0]);
        // White at 1 self-captures and Black loses protection, restoring the empty root.
        assert!(go.inspect(&black, &[1]).complete.is_none(), "{rule}");
        assert_eq!(play(&go, &black, &[]).state.world.cells(), [0, 0]);
    }
}

#[test]
fn ko_counts_a_group_rescued_by_recapture() {
    // On 3–0–1–2, color 3 grants Black at 0 a liberty only on White's turn.
    let mut config = rules(4, &[[3, 0], [0, 1], [1, 2]]);
    config["stones"]
        .as_array_mut()
        .unwrap()
        .push(json!("#ff0000"));
    config["scoring"]
        .as_array_mut()
        .unwrap()
        .push(json!(Scoring::area(2)[0]));
    config["setup"] = json!([1, 0, 1, 3]);
    config["turns"] = json!([
        {"player":1,"stones":[2],"friendly":[3],"protected":[3]},
        {"player":0,"stones":[1],"protected":[3]}
    ]);
    let go = Go::new(config).unwrap();
    let white = play(&go, &go.initial().unwrap(), &[1]);
    assert_eq!(white.state.world.cells(), [1, 2, 0, 3]);
    // Removing White at 1 saves Black at 0, so playing at 2 would restore the root.
    assert!(go.inspect(&white, &[2]).complete.is_none());
}

#[test]
fn joining_a_group_does_not_grant_a_friendly_liberty_from_the_new_stone() {
    let mut config = rules(3, &[[0, 1], [1, 2]]);
    config["setup"] = json!([1, 0, 2]);
    config["turns"][0]["friendly"] = json!([2]);
    config["turns"][0]["protected"] = json!([2]);
    config["allowSuicide"] = json!(true);
    let go = Go::new(config).unwrap();
    let child = play(&go, &go.initial().unwrap(), &[1]);
    assert_eq!(child.state.world.cells(), [0, 0, 2]);
    assert_eq!(child.state.world.captures, [[2, 0], [0, 0]]);
}

#[test]
fn branch_ids_can_span_sparse_words_and_reuse_earlier_ids() {
    let mut parent = IdSet::default();
    for id in [0, 63, 64, 129, 10240] {
        parent.insert(id);
    }
    let mut child = parent.clone();
    child.insert(10240);
    child.insert(128);
    child.insert(255);
    for high in [1 << 32, 1 << 53, u64::MAX] {
        child.insert(high);
        assert!(child.contains(high));
        assert!(!child.contains(high - 1));
        assert!(!parent.contains(high));
    }
    for id in 0..=10241 {
        let shared = [0, 63, 64, 129, 10240].contains(&id);
        assert_eq!(parent.contains(id), shared);
        assert_eq!(child.contains(id), shared || id == 128 || id == 255);
    }
}
