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
        estimate: crate::ai::Estimate::projected(vec![0.], vec![]),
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
        estimate: crate::ai::Estimate::projected(vec![1.], vec![]),
    });
    let policy = Policy::default();
    assert_eq!(full.select(&tree.nodes, &mut rng, &policy), 1);
    tree.nodes[0].visits += 1;
    tree.nodes[0].edges[2].child = Some(2);
    tree.nodes.push(Node {
        branch: Branch::Terminal { winner: None },
        edges: vec![],
        visits: 1,
        estimate: crate::ai::Estimate::projected(vec![-1.], vec![]),
    });
    assert_eq!(full.select(&tree.nodes, &mut rng, &policy), 2);
}
