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
            |_, _, _, _, actions| Ok(Evaluation::uniform(vec![0., 0.], actions)),
        );
        assert_eq!(count.get(), expected - 1);
        let binding = entry.prepare(&game, None).unwrap();
        for _ in 0..2 {
            binding.scorer(&game, Port::default(), 0);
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
    let codec = encoder.configure(&game, &options, None).unwrap();
    let mut spec = json!(codec.contract);
    spec["gameConfigMatcher"] = json!({"width":{"kind":"any"},"height":{"kind":"any"}});
    spec["network"] = json!({"kind":"pointwise-v1","width":4});
    let mut session = crate::Session::default();
    let mut send = |x: serde_json::Value| session.execute(&x.to_string());
    let info = send(json!({"op":"init","config":config})).unwrap();
    send(json!({"op":"evaluator","id":"neural","checkpoint":spec})).unwrap();
    let start = json!({"op":"analyze","position":info["root"]["handle"],"seed":7,"visits":8});
    let resume = |q: &serde_json::Value| {
        json!({"op":"resume","ticket":q["ticket"],
        "prediction":{"sites":vec![0.;16],"extras":[0.],"values":[0.1]}})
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
        values: vec![0., 0.],
    };
    let children = [1., -1.].map(|v| Node {
        branch: Branch::Terminal,
        edges: vec![],
        visits: 1,
        values: vec![v, -v],
    });
    let mut rng = Sampler(11);
    let rare = (0..10_000)
        .filter(|_| chance.select(&children, &mut rng, &Default::default()) == 0)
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
                .scorer(&game, port, 0);
            let mut rng = Sampler(1350);
            tree.start(&game, 0usize.into(), &position, &[], &mut evaluator)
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
                tree.start(&game, 0usize.into(), &position, &[], &mut evaluator)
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
    let layout = super::Layout {
        vertex: vec![],
        global: vec![],
        extras: vec![],
        values: vec!["a".into(), "b".into()],
        ownership: vec![],
    };
    let check = |x: f32| {
        super::Prediction {
            sites: vec![0.],
            extras: vec![],
            values: vec![x, -x],
        }
        .checked(&layout, 1)
    };
    assert_eq!(check(1. + 2. * f32::EPSILON).unwrap().values, [1., -1.]);
    for x in [1. + 3. * f32::EPSILON, f32::NAN, f32::INFINITY] {
        assert!(check(x).is_err());
    }
}
