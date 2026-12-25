use super::{
    search::Rollouts,
    task::{Port, Task},
    tree::{Branch, Edge, Node},
    Budget, Registry,
};
use crate::{
    game::{Chance, Game, Sampler},
    othello::Othello,
    sampling::ChanceTable,
};
use serde_json::json;

#[test]
fn go_compares_every_pair_and_preserves_known_resignations() {
    use super::{Forecast, Utility};
    use crate::{
        go::{Go, GoUtility},
        quantum::Quantum,
    };

    let go = Go::new(json!({
        "board":crate::graph::Grid::square(3).graph().unwrap(),
        "cleg":{"source":"rectB(3,3);","seed":0},
        "seatCount":3, "stones":["#000000"], "turns":[{"player":0,"stones":[1]}],
        "komi":[1,0,2], "scoring":[crate::go::Scoring::area(3)[0]]
    }))
    .unwrap();
    let objective = GoUtility::default();
    let p = go
        .play(&go.initial().unwrap(), &crate::moves::Choice::pass())
        .unwrap();
    let result = objective.terminal(&go, &p, p.result.as_ref().unwrap());
    let margin = |gap: f64| std::f64::consts::FRAC_2_PI * (gap / 6.).atan();
    let expected = ((2. + (margin(1.) + margin(2.)) / 2.) / 3.) as f32;
    assert_eq!(result.utilities, [0., -expected, expected]);
    assert_eq!(result.scores, [1., 0., 2.]);
    let doubled = GoUtility {
        static_utility_multiplier: 2.,
        ..Default::default()
    };
    let strong = doubled.terminal(&go, &p, p.result.as_ref().unwrap());
    let expected = ((2. + margin(1.) + margin(2.)) / 4.) as f32;
    assert_eq!(strong.utilities, [0., -expected, expected]);
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    assert_eq!(result.pairwise_ahead, &[1., 0., 0., 0., 0., 1., 0., 0., 1.]);

    let q = Quantum::new(json!({"players":3})).unwrap();
    let p = q.resign(&q.initial().unwrap(), 2).unwrap();
    // Seat 2 is out despite the evaluator predicting it wins both pairs.
    let values = vec![0.6, 0.2, 0.2, 0., 0., 1., 0., 0., 1.];
    let rank_only = GoUtility {
        static_utility_multiplier: 0.,
        ..Default::default()
    };
    let estimate = rank_only
        .project(&q, &p, Forecast::pairs(values.clone()))
        .unwrap();
    for (u, expected) in estimate.utilities.iter().zip([0.7, 0.3, -1.]) {
        assert!((u - expected).abs() < 1e-6);
    }
    let estimate = objective
        .project(
            &q,
            &p,
            Forecast {
                pairwise_ahead: values,
                utilities: vec![0.6, 0.2, 1.],
                scores: vec![1., 99., 50.],
            },
        )
        .unwrap();
    assert_eq!(estimate.utilities, [0.6, 0.2, -2. / 3.]);
    assert_eq!(estimate.scores, [1., 99., 50.]);
    let p = q.timeout(&p, 0).unwrap();
    let end = p.result.as_ref().unwrap();
    let result = objective.terminal(&q, &p, end);
    assert!(result.scores.is_empty());
    assert_eq!(result.utilities, [-1. / 3., 2. / 3., -1. / 3.]);
    let ordered = GoUtility {
        punish_early_resign: true,
        ..rank_only
    };
    assert_eq!(ordered.terminal(&q, &p, end).utilities, [0., 1., -1.]);
}

#[test]
fn analysis_reuses_only_the_same_resolved_utility() {
    let mut session = crate::Session::default();
    let mut send = |x: serde_json::Value| session.execute(&x.to_string());
    let info = send(json!({"op":"init","config":{"game":"quantum-go","players":3}})).unwrap();
    let mut start = json!({"op":"analyze","position":info["root"]["handle"],"seed":7,"visits":3});
    assert_eq!(send(start.clone()).unwrap()["reusedVisits"], 0);
    start["utility"] = json!({"punishEarlyResign":false});
    assert_eq!(send(start.clone()).unwrap()["reusedVisits"], 3);
    start["utility"] = json!({"punishEarlyResign":true});
    assert_eq!(send(start.clone()).unwrap()["reusedVisits"], 0);
    start["utility"] = json!({"unknown":true});
    assert!(send(start).is_err());
}

#[test]
fn prepared_evaluator_initializes_once_per_registration() {
    use super::{Evaluation, Registration};
    use std::{cell::Cell, rc::Rc};

    let game = Othello::new(&json!({"dimensions":{"width":4,"height":4}})).unwrap();
    let count = Rc::new(Cell::new(0));
    for expected in 1..=2 {
        let calls = count.clone();
        let entry = Registration::prepared(
            "test",
            "Test",
            move |_: &Othello| calls.set(calls.get() + 1),
            |_, _, _, _, actions| Ok(Evaluation::uniform(2, actions)),
        );
        assert_eq!(count.get(), expected - 1);
        let binding = entry.prepare(&game, None).unwrap();
        for _ in 0..2 {
            binding.scorer(&game, Port::default(), 0, Default::default());
            assert_eq!(count.get(), expected);
        }
    }
}

#[test]
fn interactive_predictions_are_single_use_and_reusable_by_input() {
    let config = json!({"game":"othello","dimensions":{"width":4,"height":4}});
    let game = Othello::new(&config).unwrap();
    let registry = Registry::new(&game).unwrap();
    let encoder = registry.get("neural").unwrap().encoder().unwrap();
    let options = Default::default();
    let bound = encoder.configure(&game, &options, None).unwrap();
    let mut spec = json!(bound.contract);
    spec["gameConfigMatcher"] = json!({"dimensions":{"kind":"any"}});
    spec["utility"] = json!({});
    spec["network"] = json!({"kind":"pointwise-v1","width":4});
    let mut session = crate::Session::default();
    let mut send = |x: serde_json::Value| session.execute(&x.to_string());
    let info = send(json!({"op":"init","config":config})).unwrap();
    send(json!({"op":"evaluator","id":"neural","checkpoint":spec})).unwrap();
    let start = json!({"op":"analyze","position":info["root"]["handle"],"seed":7,"visits":8});
    let resume = |q: &serde_json::Value| {
        json!({"op":"resume","ticket":q["ticket"],
        "prediction":{"sites":vec![0.;16],"extras":[0.],"pairwiseAhead":[0.55,0.,0.45]}})
    };
    let first = send(start.clone()).unwrap();
    assert_eq!(first["evaluation"]["sizes"], json!([16.0]));
    send(json!({"op":"cancel"})).unwrap();
    let mut question = send(start.clone()).unwrap();
    assert!(send(resume(&first)).is_err());
    let mut invalid = resume(&question);
    invalid["prediction"]["sites"] = json!([]);
    assert!(send(invalid).is_err());
    question = send(start.clone()).unwrap();
    let mut reports = vec![];
    for _ in 0..2 {
        while question.get("ticket").is_some() {
            let answer = resume(&question);
            question = send(answer.clone()).unwrap();
            assert!(send(answer).is_err());
        }
        reports.push(question);
        question = send(start.clone()).unwrap();
    }
    assert_eq!(reports[0]["visits"], 8);
    assert_eq!(reports[1]["reusedVisits"], 8);
    assert_eq!(reports[1]["visits"], 16);
    send(json!({"op":"cancel"})).unwrap();
    let mut reset = start;
    reset["reset"] = json!(true);
    // All raw requests for a deterministic rerun are cache hits.
    assert_eq!(send(reset).unwrap(), reports[0]);
}

#[test]
fn chance_follows_rule_weights_even_when_values_favor_the_rare_event() {
    let outcomes = [("rare", 1), ("common", 3)].map(|(name, weight)| Chance {
        id: name.into(),
        label: name.into(),
        weight,
    });
    let chance = Node {
        branch: Branch::Chance(ChanceTable::new(outcomes.into()).unwrap()),
        edges: vec![
            Edge {
                action: 0,
                prior: 1.,
                child: Some(0),
            },
            Edge {
                action: 1,
                prior: 0.,
                child: Some(1),
            },
        ],
        visits: 0,
        estimate: super::Estimate::projected(vec![0., 0.], vec![]),
    };
    let children = [1., -1.].map(|v| Node {
        branch: Branch::Terminal { winner: None },
        edges: vec![],
        visits: 1,
        estimate: super::Estimate::projected(vec![v, -v], vec![]),
    });
    let mut rng = Sampler(11);
    let rare = (0..10_000)
        .filter(|_| chance.select(&children, &mut rng, &super::Puct::PLAY, false) == 0)
        .count();
    assert!((2300..2700).contains(&rare));
}

#[test]
fn sparse_edges_and_clearing_scratch_positions_preserve_search() {
    use super::Search;
    use crate::hex::Hex;
    let search = |compact| {
        Task::new(|port| async move {
            let game = Hex::new(&json!({"size": 11, "swap": true})).unwrap();
            let position = game.initial().unwrap();
            let mut tree = Search::default();
            let registry = Registry::new(&game).unwrap();

            let mut evaluator = registry
                .get(registry.default_id())
                .unwrap()
                .prepare(&game, None)?
                .scorer(&game, port, 0, Default::default());
            let mut rng = Sampler(1350);
            tree.start(
                &game,
                0usize.into(),
                &position,
                &[],
                super::Puct::PLAY,
                &mut evaluator,
            )
            .await?;
            if compact {
                tree.run(
                    &game,
                    &position,
                    &mut Rollouts::new(Budget::new(120, None), &mut rng),
                    &mut evaluator,
                )
                .await?;
                for node in &mut tree.nodes {
                    node.compact();
                }
                assert!(tree.nodes[0].edges.len() < 121);
                tree.start(
                    &game,
                    0usize.into(),
                    &position,
                    &[],
                    super::Puct::PLAY,
                    &mut evaluator,
                )
                .await?;
            }
            tree.run(
                &game,
                &position,
                &mut Rollouts::new(Budget::new(if compact { 120 } else { 240 }, None), &mut rng),
                &mut evaluator,
            )
            .await?;
            Ok(json!(tree.report(&game, &position, 0)?))
        })
        .run(|_, _| unreachable!())
        .unwrap()
    };
    assert_eq!(search(true), search(false));
}

#[test]
fn saturated_onnx_utilities_allow_only_roundoff() {
    let outputs = super::OutputLayout {
        extras: vec![],
        pairwise_ahead: super::pairwise::channels(2),
        utilities: vec!["seat.0".into(), "seat.1".into()],
        scores: vec!["seat.0".into(), "seat.1".into()],
        ownership: vec![],
    };
    let check = |pairwise_ahead, utilities| {
        super::Prediction {
            sites: vec![0.],
            extras: vec![],
            pairwise_ahead,
            utilities,
            scores: vec![5.5, -2.],
        }
        .checked(&outputs, 1)
    };
    let x = 1. + 2. * f32::EPSILON;
    let prediction = check(vec![0., 1., 0.], vec![x, -x]).unwrap();
    assert_eq!(prediction.utilities, [1., -1.]);
    assert_eq!(prediction.scores, [5.5, -2.]);
    for scores in [vec![], vec![0.], vec![f32::INFINITY, 1.]] {
        let bad = super::Prediction {
            scores,
            ..check(vec![0., 1., 0.], vec![0., 0.]).unwrap()
        };
        assert!(bad.checked(&outputs, 1).is_err());
    }
    assert!(check(vec![0., 1., 0.], vec![]).is_err());
    for invalid in [vec![], vec![0.5], vec![0.5, 0.5, 0.5]] {
        assert!(check(invalid, vec![0., 0.]).is_err());
    }
    for x in [1. + 3. * f32::EPSILON, f32::NAN, f32::INFINITY] {
        assert!(check(vec![0., 1., 0.], vec![x, -x]).is_err());
    }
}
