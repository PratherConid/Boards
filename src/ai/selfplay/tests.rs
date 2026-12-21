use super::*;
use crate::ai::tree::Edge;

fn edge(action: usize, prior: f32, child: Option<usize>) -> Edge {
    Edge {
        action,
        prior,
        child,
    }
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
    let mut tree = Search::default();
    tree.nodes.push(Node {
        branch: Branch::Decision {
            actor: 0,
            sparse: false,
            deviations: None,
            complete: None,
        },
        edges: vec![edge(0, 0.1, None), edge(1, 0.8, None), edge(2, 0.1, None)],
        estimate: crate::ai::Estimate::seats(vec![0.]),
        visits: 0,
    });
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
        branch: Branch::Terminal { winner: Some(0) },
        edges: vec![],
        visits: 10,
        estimate: crate::ai::Estimate::seats(vec![1.]),
    });
    let policy = Policy::default();
    assert_eq!(full.select(&tree.nodes, &mut rng, &policy), 1);
    tree.nodes[0].visits += 1;
    tree.nodes[0].edges[2].child = Some(2);
    tree.nodes.push(Node {
        branch: Branch::Terminal { winner: None },
        edges: vec![],
        visits: 1,
        estimate: crate::ai::Estimate::seats(vec![-1.]),
    });
    assert_eq!(full.select(&tree.nodes, &mut rng, &policy), 2);
}

#[test]
fn root_weights_invert_puct_and_only_boost_confidence_in_the_label() {
    let counts = [
        (Id::from(0), 4),
        (Id::from(1), 3),
        (Id::from(2), 1),
        (Id::from(3), 0),
    ];
    let mut evidence = Evidence {
        scale: 5.,
        estimates: vec![
            Estimate {
                prior: 0.5,
                mean: 0.,
                variance: 0.,
            },
            Estimate {
                prior: 0.25,
                mean: 0.,
                variance: 0.,
            },
            Estimate {
                prior: 0.125,
                mean: -1.,
                variance: 0.,
            },
        ],
    };
    // Leader's final score is 0.5. Retain ceil(5*0.25/0.5 - 1) = 2.
    assert_eq!(
        evidence.weights(&counts).unwrap(),
        [(4, 4.), (2, 2.), (0, 0.), (0, 0.)]
    );

    evidence.estimates[0].variance = 1.;
    evidence.estimates[1].mean = 0.8;
    let weights = evidence.weights(&counts).unwrap();
    assert_eq!(weights[0], (4, 4.));
    assert_eq!(weights[1].0, 3);
    assert!(weights[1].1 > 4.);
    assert_eq!(weights[2..], [(0, 0.), (0, 0.)]);
}
