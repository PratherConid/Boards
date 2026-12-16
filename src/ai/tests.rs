use super::{
    model::Inference,
    tree::{Branch, Edge, Node},
    Backend, Budget, Registry, Strategy,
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
        for _ in 0..2 {
            entry.bind(&game, &mut Backend::None).unwrap();
            assert_eq!(count.get(), expected);
        }
    }
}

#[test]
fn mixed_batches_reuse_raw_predictions_before_masking() {
    let spec = super::model::ModelSpec {
        encoder: "othello-v1",
    };
    let model = spec
        .load(json!({
            "format": "boards-pointwise-v1", "encoder": spec.encoder,
            "hidden": vec![[0.1; 16]], "bias": [0.], "policy": [1.],
            "value": [0.1], "valueBias": 0.,
        }))
        .unwrap();
    let game = |width, height| {
        Othello::new(&json!({"dimensions":{ "width":width,"height":height }})).unwrap()
    };
    let small = game(4, 4);
    let large = game(8, 6);
    let position = small.initial().unwrap();
    let x = small.encode(&position, &[]).unwrap();
    let y = large.encode(&large.initial().unwrap(), &[]).unwrap();
    let mut plain = Inference::new(model.clone(), 0);
    let mut shared = Inference::new(model, 64);
    let batch = shared.batch(vec![x.clone(), y.clone(), x.clone()]);
    for (input, prediction) in [x, y].into_iter().zip(&batch) {
        let single = plain.batch(vec![input]);
        assert_eq!(prediction.logits, single[0].logits);
        assert_eq!(prediction.value, single[0].value);
    }
    assert_eq!(shared.metrics.hits, 1);
    assert_eq!(shared.metrics.evaluated, 2);
    let registry = Registry::new(&small).unwrap();
    let mut backend = Backend::Local(Box::new(shared));
    let Strategy::Search(mut evaluator) = registry
        .get("neural")
        .unwrap()
        .bind(&small, &mut backend)
        .unwrap()
    else {
        unreachable!()
    };
    let actions = small.inspect(&position, &[]).next;
    let first = evaluator.predict(&small, &position, &[], &actions).unwrap();
    let second = evaluator
        .predict(&small, &position, &[], &actions[..2])
        .unwrap();
    assert_eq!(first.values, second.values);
    assert_eq!(first.logits.len(), 4);
    assert_eq!(second.logits, vec![0.5, 0.5]);
    drop(evaluator);
    let Backend::Local(cache) = backend else {
        unreachable!()
    };
    assert_eq!(cache.metrics.hits, 3);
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
        .filter(|_| chance.select(&children, &mut rng) == 0)
        .count();
    assert!((2300..2700).contains(&rare));
}

#[test]
fn sparse_edges_and_clearing_scratch_positions_preserve_search() {
    use super::Search;
    use crate::hex::Hex;
    let game = Hex::new(&json!({"size": 11, "swap": true})).unwrap();
    let position = game.initial().unwrap();
    let search = |compact| {
        let mut tree = Search::default();
        let registry = Registry::new(&game).unwrap();
        let mut backend = Backend::None;
        let Strategy::Search(mut evaluator) = registry
            .get(registry.default_id())
            .unwrap()
            .bind(&game, &mut backend)
            .unwrap()
        else {
            unreachable!()
        };
        let mut rng = Sampler(1350);
        tree.start(&game, 0usize.into(), &position, &[], evaluator.as_mut())
            .unwrap();
        if compact {
            tree.run(
                &game,
                &position,
                Budget::new(120, None),
                &mut rng,
                evaluator.as_mut(),
                std::slice::from_ref(&position),
            )
            .unwrap();
            for node in &mut tree.nodes {
                node.compact();
            }
            assert!(tree.nodes[0].edges.len() < 121);
            tree.start(&game, 0usize.into(), &position, &[], evaluator.as_mut())
                .unwrap();
        }
        tree.run(
            &game,
            &position,
            Budget::new(if compact { 120 } else { 240 }, None),
            &mut rng,
            evaluator.as_mut(),
            std::slice::from_ref(&position),
        )
        .unwrap();
        json!(tree.report(&game, &position, 0).unwrap())
    };
    assert_eq!(search(true), search(false));
}
