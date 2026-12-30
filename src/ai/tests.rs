use super::{
    search::Rollouts,
    task::Task,
    tree::{Edge, Node},
    Budget, Registry,
};
use crate::{
    frontier::Frontier,
    game::{Chance, Game, Sampler},
    othello::Othello,
    sampling::ChanceTable,
};
use serde_json::json;

#[test]
fn go_compares_every_pair_and_preserves_known_resignations() {
    use super::{Forecast, Projection, ScoreForecast, Utility};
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
    let result = objective
        .base(&go)
        .terminal(&go, &p, p.result.as_ref().unwrap());
    let margin = |gap: f64| std::f64::consts::FRAC_2_PI * (gap / 6.).atan();
    let expected = ((2. + (margin(1.) + margin(2.)) / 2.) / 3.) as f32;
    assert_eq!(result.utilities, [0., -expected, expected]);
    assert_eq!(result.scores, Some(vec![1., 0., 2.]));
    // Freeze a separate center per pair. All three terminal margins
    // coincide with their centers, leaving only the rank contribution.
    let root = Forecast {
        pairwise_ahead: vec![],
        scores: ScoreForecast::Position(vec![2., 0., 4.]),
    };
    let settings = crate::go::GoSearchUtility {
        dynamic_score_fraction: 1.,
        dynamic_center_zero_weight: 0.5,
        dynamic_center_scale: 1.,
    };
    let centered = objective.prepare(&go, &settings, &root).unwrap();
    let centered = centered.terminal(&go, &p, p.result.as_ref().unwrap());
    assert_eq!(centered.utilities, [0., -2. / 3., 2. / 3.]);
    assert_eq!(centered.scores, result.scores);
    let doubled = GoUtility {
        score_utility_multiplier: 2.,
        ..Default::default()
    };
    let strong = doubled
        .base(&go)
        .terminal(&go, &p, p.result.as_ref().unwrap());
    let expected = ((2. + margin(1.) + margin(2.)) / 4.) as f32;
    assert_eq!(strong.utilities, [0., -expected, expected]);
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    assert_eq!(result.pairwise_ahead, &[1., 0., 0., 0., 0., 1., 0., 0., 1.]);

    let q = Quantum::new(json!({"players":3})).unwrap();
    let p = q.resign(&q.initial().unwrap(), 2).unwrap();
    // Seat 2 is out despite the evaluator predicting it wins both pairs.
    let values = vec![0.6, 0.2, 0.2, 0., 0., 1., 0., 0., 1.];
    let rank_only = GoUtility {
        score_utility_multiplier: 0.,
        ..Default::default()
    };
    let estimate = rank_only
        .base(&q)
        .project(&q, &p, Forecast::pairs(values.clone()))
        .unwrap();
    for (u, expected) in estimate.utilities.iter().zip([0.7, 0.3, -1.]) {
        assert!((u - expected).abs() < 1e-6);
    }
    let estimate = objective
        .base(&q)
        .project(
            &q,
            &p,
            Forecast {
                pairwise_ahead: values,
                scores: ScoreForecast::Predicted {
                    points: vec![1., 99., 50.],
                    // Symmetric for seats 0 and 1. Resignation settles the other pairs.
                    margins: vec![0.5, 0.5, 1., 0., 1., 0.],
                },
            },
        )
        .unwrap();
    for (u, expected) in estimate
        .utilities
        .iter()
        .zip([1.4 / 3., 0.6 / 3., -2. / 3.])
    {
        assert!((u - expected).abs() < 1e-6);
    }
    assert_eq!(estimate.scores, Some(vec![1., 99., 50.]));
    let p = q.timeout(&p, 0).unwrap();
    let end = p.result.as_ref().unwrap();
    let result = objective.base(&q).terminal(&q, &p, end);
    assert!(result.scores.is_none());
    assert_eq!(result.utilities, [-1. / 3., 2. / 3., -1. / 3.]);
    let ordered = GoUtility {
        punish_early_resign: true,
        ..rank_only
    };
    assert_eq!(
        ordered.base(&q).terminal(&q, &p, end).utilities,
        [0., 1., -1.]
    );
}

#[test]
fn analysis_reuses_only_the_same_resolved_utility() {
    let mut session = crate::Session::default();
    let mut send = |x: serde_json::Value| session.execute(&x.to_string());
    let info = send(json!({"op":"init","config":{"game":"quantum-go","players":3}})).unwrap();
    assert_eq!(info["searchControl"], "scoreCenter");
    let mut start = json!({"op":"analyze","operation":"review","position":info["root"]["handle"],"seed":7,"visits":3});
    assert_eq!(
        send(start.clone()).unwrap()["evaluation"]["reusedVisits"],
        0
    );
    start["utility"] = json!({"punishEarlyResign":false});
    assert_eq!(
        send(start.clone()).unwrap()["evaluation"]["reusedVisits"],
        3
    );
    start["utility"] = json!({"punishEarlyResign":true});
    assert_eq!(
        send(start.clone()).unwrap()["evaluation"]["reusedVisits"],
        0
    );
    start["searchUtility"] = json!({"dynamicScoreFraction":0.75});
    assert_eq!(
        send(start.clone()).unwrap()["evaluation"]["reusedVisits"],
        0
    );
    start["searchUtility"]["dynamicCenterScale"] = json!(0.75);
    assert_eq!(
        send(start.clone()).unwrap()["evaluation"]["reusedVisits"],
        3
    );
    for bad in [
        json!({"dynamicScoreFraction":1.1}),
        json!({"dynamicCenterZeroWeight":-0.1}),
        json!({"dynamicCenterScale":0}),
    ] {
        start["searchUtility"] = bad;
        assert!(send(start.clone()).is_err());
    }
    start["searchUtility"] = json!({});
    assert_eq!(
        send(start.clone()).unwrap()["evaluation"]["reusedVisits"],
        0
    );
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
            binding.scorer(&game, None, Default::default()).unwrap();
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
    let start = json!({"op":"analyze","operation":"review","position":info["root"]["handle"],"seed":7,"visits":8});
    let resume = |q: &serde_json::Value| {
        json!({"op":"resume","ticket":q["ticket"],
        "prediction":{"sites":vec![0.;16],"extras":[0.],"pairwiseAhead":[0.55,0.,0.45]}})
    };
    let first = send(start.clone()).unwrap();
    assert_eq!(first["input"]["sizes"], json!([16.0]));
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
    assert_eq!(reports[0]["evaluation"]["visits"], 8);
    assert_eq!(reports[1]["evaluation"]["reusedVisits"], 8);
    assert_eq!(reports[1]["evaluation"]["visits"], 16);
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
        frontier: Frontier::Chance(ChanceTable::new(outcomes.into()).unwrap()),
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
        frontier: Frontier::Terminal { winner: None },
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
            let registry = Registry::new(&game).unwrap();

            let mut evaluator = registry
                .get(registry.default_id())
                .unwrap()
                .prepare(&game, None)?
                .scorer(&game, Some(port), Default::default())?;
            let mut rng = Sampler(1350);
            let crate::frontier::MoveInput::Select(point, legal) =
                game.next_action(&position, vec![])?
            else {
                panic!()
            };
            let mut search = Search::start(
                &game,
                &position,
                &point,
                legal,
                super::Puct::PLAY,
                &Default::default(),
                &mut evaluator,
            )
            .await?;
            if compact {
                search
                    .run(
                        &game,
                        &position,
                        &mut Rollouts::new(Budget::new(120, None), &mut rng),
                        &mut evaluator,
                    )
                    .await?;
                for node in search.tree.nodes.iter_mut().skip(1) {
                    node.compact();
                }
                assert!(search.tree.nodes[1..]
                    .iter()
                    .any(|n| matches!(n.frontier, Frontier::Decision(..)) && n.edges.is_empty()));
            }
            search
                .run(
                    &game,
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
    };
    assert_eq!(search(true), search(false));
}

#[test]
fn an_unscored_visit_keeps_the_search_score_unavailable() {
    let mut mean = None;
    for (i, points) in [Some(2.), Some(-2.), None, Some(4.)]
        .into_iter()
        .enumerate()
    {
        super::utility::merge_scores(&mut mean, &points.map(|p| vec![p]), 1, i as u32 + 1);
        assert_eq!(
            mean.as_ref().map(|v| v[0]),
            [Some(2.), Some(0.), None, None][i]
        );
    }
}

#[test]
fn prediction_heads_must_match_the_model() {
    let mut layout = super::OutputLayout {
        extras: vec!["finish".into()],
        pairwise_ahead: super::pairwise::channels(2),
        utilities: vec![],
        score_bins: 0,
        occupancy_colors: 2,
        scores: vec![],
        ownership: vec![],
    };
    let mut data = json!({"sites":[0.0], "extras":[0.0], "pairwiseAhead":[0.0,1.0,0.0]});
    let decode = |data: &serde_json::Value| {
        serde_json::from_value::<super::Prediction>(data.clone()).unwrap()
    };
    let othello = decode(&data).checked(&layout, 1).unwrap();
    assert_eq!(json!(othello), data);
    for name in ["scoreMarginDistribution", "scores"] {
        let mut unexpected = data.clone();
        unexpected[name] = json!([]);
        assert!(decode(&unexpected).checked(&layout, 1).is_err());
    }
    layout.utilities = vec!["seat.0".into(), "seat.1".into()];
    layout.scores = layout.utilities.clone();
    layout.score_bins = 2;
    assert!(decode(&data).checked(&layout, 1).is_err());
    data["scores"] = json!([0.0, 0.0]);
    assert!(decode(&data).checked(&layout, 1).is_err());
    data["scoreMarginDistribution"] = json!([0.5, 0.5]);
    assert!(decode(&data).checked(&layout, 1).is_ok());
    data["utilities"] = json!([0., 0.]);
    assert!(serde_json::from_value::<super::Prediction>(data).is_err());
}

#[test]
fn prediction_validates_each_pair_distribution_independently() {
    let outputs = super::OutputLayout {
        extras: vec![],
        pairwise_ahead: super::pairwise::channels(3),
        utilities: vec![],
        score_bins: 2,
        occupancy_colors: 3,
        scores: vec!["seat.0".into(), "seat.1".into(), "seat.2".into()],
        ownership: vec![],
    };
    let valid = super::Prediction {
        sites: vec![0.],
        extras: vec![],
        pairwise_ahead: Some([0., 1., 0.].repeat(3)),
        score_margin_distribution: Some([0.5, 0.5].repeat(3)),
        scores: Some(vec![5.5, -2., 0.]),
    };
    assert!(valid.clone().checked(&outputs, 1).is_ok());
    for invalid in [
        super::Prediction {
            scores: Some(vec![f32::INFINITY, 0., 0.]),
            ..valid.clone()
        },
        super::Prediction {
            pairwise_ahead: Some(vec![0.5; 9]),
            ..valid.clone()
        },
        super::Prediction {
            score_margin_distribution: Some(vec![1., 1., 0., 0., 0., 1.]),
            ..valid.clone()
        },
        super::Prediction {
            score_margin_distribution: Some(vec![0.5; 5]),
            ..valid.clone()
        },
        super::Prediction {
            score_margin_distribution: Some(vec![f32::NAN; 6]),
            ..valid
        },
    ] {
        assert!(invalid.checked(&outputs, 1).is_err());
    }
}
