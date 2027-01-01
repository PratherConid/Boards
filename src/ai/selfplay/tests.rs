use super::*;
use crate::{
    ai::tree::Edge,
    frontier::{ActionPoint, Frontier},
};

fn edge(action: usize, prior: f32, child: Option<usize>) -> Edge {
    Edge {
        action,
        prior,
        child,
    }
}

#[test]
fn prune_joint_choices_before_projecting_to_first_actions() {
    use crate::ai::{Estimate, Puct, PuctMode};

    let decision = |actor: usize, priors: [f32; 2]| {
        Node::decision(
            ActionPoint::new(actor.into(), vec![]),
            vec![0, 1],
            priors.into(),
            Estimate::projected(vec![0., 0.], vec![]),
        )
    };
    let mut tree = Tree {
        puct: Puct {
            mode: PuctMode::Flat,
            ..Puct::SELF_PLAY
        },
        nodes: vec![decision(0, [0.6, 0.4]), decision(0, [0.7, 0.3])],
        ..Tree::default()
    };
    let mut root = TrainingRoot::start(
        &mut tree,
        &Exploration::default(),
        false,
        0,
        9,
        &mut Sampler(1),
    );
    let counts = |root: &TrainingRoot, tree: &Tree| {
        root.weights(tree)
            .unwrap()
            .into_iter()
            .map(|w| w.play)
            .collect::<Vec<_>>()
    };

    // The first visit to A reveals two choices. Neither endpoint has a visit.
    tree.nodes[0].edges[0].child = Some(1);
    tree.nodes[0].visits = 1;
    tree.nodes[1].visits = 1;
    root.observe(0, &[0., 0.]);
    assert_eq!(counts(&root, &tree), [1, 0]);

    for (parent, slot, n, q) in [(1, 0, 4, 0.5), (1, 1, 2, -0.5), (0, 1, 3, 0.11)] {
        let mut end = decision(1, [0.5, 0.5]);
        end.visits = n;
        end.estimate.utilities = vec![q, -q];
        tree.nodes[parent].edges[slot].child = Some(tree.nodes.len());
        for _ in 0..n {
            root.observe(if parent == 1 { 0 } else { slot }, &end.estimate.utilities);
            if parent == 1 {
                tree.nodes[1].record(&end.estimate);
            }
            tree.nodes[0].record(&end.estimate);
        }
        tree.nodes.push(end);
    }
    // AX leads with prior .42 and score .7923. AY retains zero, B retains
    // ceil(1.392 / (.7923 - .11) - 1) = 2. A keeps its opening visit.
    assert_eq!(counts(&root, &tree), [5, 2]);
    assert_eq!(tree.visits(), 10);
    tree.puct.mode = PuctMode::Sequential;
    assert_eq!(counts(&root, &tree), [7, 3]);
}

#[test]
fn root_temperatures_halve_the_gap_after_sqrt_area_and_cheap_roots_stay_clean() {
    let settings = Exploration::default();
    let (prior, movement) = settings.temperatures(9, 81);
    assert_eq!(
        prior,
        (settings.root_temperature + settings.root_temperature_early) / 2.
    );
    assert_eq!(
        movement,
        (settings.move_temperature + settings.move_temperature_early) / 2.
    );
    let mut tree = Tree::default();
    tree.nodes.push(Node::decision(
        ActionPoint::new(0_usize.into(), vec![]),
        vec![0, 1, 2],
        vec![0.1, 0.8, 0.1],
        crate::ai::Estimate::projected(vec![0.], vec![]),
    ));
    let mut rng = Sampler(19);
    let cheap = TrainingRoot::start(&mut tree, &settings, false, 0, 81, &mut rng);
    assert_eq!(rng.0, 19);
    assert_eq!(cheap.forced, 0.);
    assert_eq!(tree.nodes[0].edges[0].prior, 0.1);
    let full = TrainingRoot::start(&mut tree, &settings, true, 0, 81, &mut rng);
    let sum: f32 = tree.nodes[0].edges.iter().map(|e| e.prior).sum();
    assert!((sum - 1.).abs() < 1e-6);

    // A fresh move has no forced first visit. Once visited, 1 < sqrt(2.2)
    // must trigger even though flooring the threshold would give 1.
    tree.nodes[0].edges = vec![
        edge(0, 0.1, None),
        edge(1, 0.8, Some(1)),
        edge(2, 0.1, None),
    ];
    tree.nodes[0].visits = 10;
    tree.nodes.push(Node {
        frontier: Frontier::Terminal { winner: Some(0) },
        edges: vec![],
        visits: 10,
        estimate: crate::ai::Estimate::projected(vec![1.], vec![]),
    });
    assert_eq!(full.forced_slot(&tree.nodes, &mut rng), None);
    tree.nodes[0].visits += 1;
    tree.nodes[0].edges[2].child = Some(2);
    tree.nodes.push(Node {
        frontier: Frontier::Terminal { winner: None },
        edges: vec![],
        visits: 1,
        estimate: crate::ai::Estimate::projected(vec![-1.], vec![]),
    });
    assert_eq!(full.forced_slot(&tree.nodes, &mut rng), Some(2));
}
