use super::{
    Evaluate, PlayerSearch, Puct, PuctMode, Rollouts, RootPolicy, Search, Selection, Tree,
};
use crate::{
    ai::{
        task::Task,
        tree::{Edge, Node},
        Budget, Estimate, Registry,
    },
    frontier::{ActionPoint, Frontier},
    game::{Chance, Sampler},
    sampling::ChanceTable,
};
use serde_json::json;

fn decision(actor: usize, priors: [f32; 2], value: f32) -> Node {
    let mut node = Node::decision(
        ActionPoint::new(actor.into(), vec![]),
        vec![0, 1],
        priors.into(),
        Estimate::projected(vec![-value, value], vec![]),
    );
    node.visits = 1;
    node
}

#[test]
fn a_site_splits_into_joint_actions_after_one_evaluation() {
    struct ForceSite;
    impl RootPolicy for ForceSite {
        fn forced_slot(&self, _: &[Node], _: &mut Sampler) -> Option<usize> {
            Some(0)
        }
    }
    let mut tree = Tree::default();
    tree.puct.mode = PuctMode::Flat;
    tree.nodes.push(decision(1, [0.6, 0.4], 0.));
    tree.nodes[0].visits = 0;
    let mut rng = Sampler(1);
    let mut rollouts = Rollouts::new(Budget::new(2, None), &mut rng);
    let mut selection = Selection::default();
    assert!(selection.select(&tree, 0, &mut rollouts).eq([0]));

    tree.nodes[0].visits = 1;
    tree.nodes[0].edges[0].child = Some(1);
    let mut colors = decision(1, [0.45, 0.55], 0.);
    colors.frontier = Frontier::Decision(ActionPoint::new(1_usize.into(), vec![0]), 0.);
    tree.nodes.push(colors);
    // 0.4 beats both 0.6 × 0.45 and 0.6 × 0.55.
    assert!(selection.select(&tree, 0, &mut rollouts).eq([1]));
    let mut forced = Rollouts {
        budget: rollouts.budget,
        rng: rollouts.rng,
        root: ForceSite,
    };
    assert!(selection.select(&tree, 0, &mut forced).eq([0, 1]));
}

#[test]
fn a_strong_continuation_beats_a_better_prefix_across_turns() {
    let mut tree = Tree {
        puct: Puct {
            mode: PuctMode::Flat,
            ..Puct::PLAY
        },
        nodes: vec![
            decision(1, [0.6, 0.4], 0.),
            decision(1, [0.45, 0.55], -0.6),
            decision(1, [0.8, 0.2], -0.4),
            decision(0, [0.1, 0.9], 0.5),
        ],
        ..Tree::default()
    };
    for (i, slot) in [0, 1, 0].into_iter().enumerate() {
        tree.nodes[i].edges[slot].child = Some(i + 1);
        tree.nodes[i].visits = [3, 3, 2][i];
    }
    let mut selection = Selection::default();
    let mut rng = Sampler(3);
    let mut rollouts = Rollouts::new(Budget::new(4, None), &mut rng);
    // With the endpoint's one visit, 0.5 + scale × 0.264/2 wins.
    // Charging its prefix's three visits instead would select slot 1.
    assert!(selection.select(&tree, 0, &mut rollouts).eq([0, 1, 0]));
    assert!(selection.select(&tree, 3, &mut rollouts).eq([1]));
    tree.puct.mode = PuctMode::Sequential;
    assert!(selection.select(&tree, 0, &mut rollouts).eq([1]));
}

#[test]
fn chance_follows_rule_weights_even_when_values_favor_the_rare_event() {
    let outcomes = [("rare", 1), ("common", 3)].map(|(name, weight)| Chance {
        id: name.into(),
        label: name.into(),
        weight,
    });
    let chance = Node {
        frontier: Frontier::Chance(ChanceTable::new(outcomes.into()).unwrap()),
        edges: vec![
            Edge {
                action: 0,
                prior: 1.,
                child: Some(1),
            },
            Edge {
                action: 1,
                prior: 0.,
                child: Some(2),
            },
        ],
        visits: 0,
        estimate: Estimate::projected(vec![0., 0.], vec![]),
    };
    let children = [1., -1.].map(|v| Node {
        frontier: Frontier::Terminal { winner: None },
        edges: vec![],
        visits: 1,
        estimate: Estimate::projected(vec![v, -v], vec![]),
    });
    let mut tree = Tree::default();
    tree.nodes.push(chance);
    tree.nodes.extend(children);
    let mut rng = Sampler(11);
    let mut rollouts = Rollouts::new(Budget::new(10_000, None), &mut rng);
    let mut selection = Selection::default();
    let rare = (0..10_000)
        .filter(|_| selection.select(&tree, 0, &mut rollouts).eq([0]))
        .count();
    assert!((2300..2700).contains(&rare));
}

#[test]
fn sparse_edges_and_clearing_scratch_positions_preserve_search() {
    fn search<G: Evaluate>(game: &G, mode: PuctMode, compact: bool) -> serde_json::Value {
        Task::new(|port| async move {
            let position = game.initial().unwrap();
            let registry = Registry::new(game).unwrap();

            let mut evaluator = registry
                .get(registry.default_id())
                .unwrap()
                .prepare(game, None)?
                .scorer(game, Some(port), Default::default())?;
            let mut rng = Sampler(1350);
            let crate::frontier::MoveInput::Select(point, legal) =
                game.next_action(&position, vec![])?
            else {
                panic!()
            };
            let mut search = Search::start(
                game,
                &position,
                &point,
                legal,
                &PlayerSearch {
                    puct: Puct { mode, ..Puct::PLAY },
                    ..Default::default()
                },
                &mut evaluator,
            )
            .await?;
            if compact {
                search
                    .run(
                        game,
                        &position,
                        &mut Rollouts::new(Budget::new(120, None), &mut rng),
                        &mut evaluator,
                    )
                    .await?;
                let edges = |tree: &Tree| tree.nodes.iter().map(|n| n.edges.len()).sum::<usize>();
                let before = edges(&search.tree);
                search.tree.compact();
                assert!(edges(&search.tree) < before);
                search.tree.report(game.info(), 0, None);
            }
            search
                .run(
                    game,
                    &position,
                    &mut Rollouts::new(
                        Budget::new(if compact { 120 } else { 240 }, None),
                        &mut rng,
                    ),
                    &mut evaluator,
                )
                .await?;
            Ok(json!(search.tree.report(game.info(), 0, None)))
        })
        .without_inference()
        .unwrap()
    }
    let hex = crate::hex::Hex::new(&json!({"size": 11, "swap": true})).unwrap();
    assert_eq!(
        search(&hex, PuctMode::Flat, true),
        search(&hex, PuctMode::Flat, false)
    );

    // A second placement by the same player has enough legal actions to
    // trigger compaction if the search discards its priors by mistake.
    let two_ply = crate::go::Go::new(json!({
        "board":crate::graph::Grid::square(9).graph().unwrap(),
        "cleg":{"source":"rectB(9,9);","seed":0},
        "seatCount":2, "stones":["#000000","#ffffff"], "komi":[0,0],
        "turns":[{"player":0,"stones":[1]}, {"player":0,"stones":[1]},
                 {"player":1,"stones":[2]}, {"player":1,"stones":[2]}],
        "scoring":crate::go::Scoring::area(2)
    }))
    .unwrap();
    for mode in [PuctMode::Flat, PuctMode::Sequential] {
        assert_eq!(search(&two_ply, mode, true), search(&two_ply, mode, false));
    }
}
