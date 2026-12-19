use super::*;
use crate::{game::Game, graph::Grid, moves::Choice};

fn config(size: usize) -> Value {
    json!({
        "seatCount":2,"stones":["#223344","#feeeff"],
        "turns":[{"player":0,"stones":[1,2]},{"player":1,"stones":[2]}],
        "board":Grid::square(size).graph().unwrap(),
        "cleg":{"source":"rectB(randInt(3,6), randInt(3,6));","seed":size},
    })
}

#[test]
fn keys_include_semantic_rules_but_ignore_paint_comments_seed_and_drawn_graph() {
    let key = |settings| Go::new(settings).unwrap().encoder().key;
    let baseline = key(config(3));
    let mut changed = config(5);
    changed["cleg"]["source"] = json!("// generate\nrectB( randInt(3, 6), randInt(3, 6) );");
    changed["stones"][1] = json!("#abcdef");
    changed["setup"] = json!(vec![0; 25]);
    assert_eq!(baseline, key(changed.clone()));
    for (field, value) in [
        ("cleg", Value::Null),
        ("forcedPassOnly", json!(true)),
        ("globalLimits", json!([null, 5])),
        ("komi", json!([0, 1])),
        ("stoneOwners", json!([[1], [0]])),
    ] {
        let mut variant = changed.clone();
        variant[field] = value;
        assert_ne!(baseline, key(variant));
    }
    changed["cleg"]["source"] = json!("rectB(5,5);");
    assert_ne!(baseline, key(changed));
}

fn options(depth: usize) -> serde_json::Map<String, Value> {
    if depth == 0 {
        Default::default()
    } else {
        [("pastOccu".into(), json!(depth))].into_iter().collect()
    }
}

#[test]
fn past_occupancy_uses_complete_plies_and_repeats_the_opening() {
    let mut settings = config(4);
    let mut setup = vec![0; 16];
    setup[0] = 2;
    settings["setup"] = json!(setup);
    settings["globalLimits"] = json!([9007199254740991u64, null]);
    let game = Go::new(settings).unwrap();
    let initial = game.initial().unwrap();
    let first = game.decode(&initial, &[3, 16, 18]).unwrap();
    let placed = game.play(&initial, &first).unwrap();
    let passed = game.play(&placed, &Choice::pass()).unwrap();
    let positions = [initial, placed, passed];
    let encoder = game.encoder();
    for n in [0, 1, 2, 8] {
        let options = options(n);
        let codec = encoder.configure(&game, &options).unwrap();
        let layout = &codec.contract.layout;
        assert_eq!(layout.vertex.len(), 8 + 3 * n);
        assert_eq!(layout.global[4], "turn.0");
        for (ply, p) in positions.iter().enumerate() {
            let x = codec.features(&game, p, &[]).unwrap();
            for (i, row) in x.nodes.chunks_exact(layout.vertex.len()).enumerate() {
                for k in 0..=n {
                    let expected = positions[ply.saturating_sub(k)].state.world.cells()[i];
                    let offset = if k == 0 { 0 } else { 8 + 3 * (k - 1) };
                    let one_hot = [1, 2, 0].map(|color| (color == expected) as u8 as f32);
                    assert_eq!(
                        row[offset..offset + 3],
                        one_hot,
                        "ply {ply}, depth {k}, vertex {i}"
                    );
                }
            }
        }
        let draft = codec.features(&game, &positions[0], &[3]).unwrap();
        assert_eq!(draft.context[3], 1.);
        let mut expected = codec.features(&game, &positions[0], &[]).unwrap();
        expected.nodes[3 * layout.vertex.len() + 7] = 1.;
        assert_eq!(draft.nodes, expected.nodes);
        let mut model = codec.contract;
        assert_eq!(model.keys(), std::slice::from_ref(&encoder.key));
        encoder.bind(&game, &model).unwrap();
        model.layout.vertex.swap(0, 1);
        assert!(encoder.bind(&game, &model).is_err());
    }
}

#[test]
fn longer_observations_distinguish_superko_branches_without_changing_legality() {
    use super::super::tests::{board, play};
    let game = Go::new(json!({
        "seatCount":2,"stones":["#000000","#ffffff"],
        "turns":[{"player":0,"stones":[1]},{"player":1,"stones":[2]}],
        "board":board(5, &[[0,1],[1,2],[2,3],[3,4]]),
        "koRule":"situational","forcedPassOnly":true, "maxPlies":9
    }))
    .unwrap();
    let start = game.initial().unwrap();
    let common = play(&game, &play(&game, &start, &[0]), &[4]);
    let branch = |sites: [usize; 5]| {
        sites
            .into_iter()
            .fold(common.clone(), |p, i| play(&game, &p, &[i]))
    };
    let a = branch([2, 1, 3, 4, 3]);
    let b = branch([3, 1, 2, 4, 3]);
    let committed = game.history.len();
    let a = game.simulation_root(&a);
    let b = game.simulation_root(&b);
    for n in [2, 8] {
        let codec = game.encoder().configure(&game, &options(n)).unwrap();
        let x = codec.features(&game, &a, &[]).unwrap();
        let y = codec.features(&game, &b, &[]).unwrap();
        assert_eq!(x.context, y.context);
        assert_eq!(x.nodes == y.nodes, n == 2);
    }
    let a = play(&game, &a, &[2]);
    let b = play(&game, &b, &[2]);
    assert_eq!(game.inspect(&a, &[]).next, [0]);
    assert!(game.inspect(&b, &[]).next.is_empty());
    assert_eq!(game.history.len(), committed);
}

#[test]
fn switching_models_and_cancelling_at_a_leaf_keeps_recorded_history_intact() {
    use crate::ai::{Analysis, Prediction};
    use std::rc::Rc;
    let mut rules = config(3);
    rules["turns"][0]["stones"] = json!([1]);
    let game = Rc::new(Go::new(rules).unwrap());
    let root = super::super::tests::play(&game, &game.initial().unwrap(), &[0]);
    let mut analysis = Analysis::new(game.as_ref()).unwrap();
    for depth in [2, 8] {
        let codec = game.encoder().configure(&game, &options(depth)).unwrap();
        let mut model = json!(codec.contract);
        model["network"] = json!({"kind":"residual-graph-v1"});
        analysis
            .select(&game, "neural", Some(model.clone()))
            .unwrap();
        model["encoderOptions"]["pastOccu"] = json!(depth + 1);
        assert!(analysis.select(&game, "neural", Some(model)).is_err());
        let settings = serde_json::from_value(json!({"seed":1,"visits":2})).unwrap();
        let request = analysis
            .start(
                Rc::clone(&game),
                root.clone(),
                1usize.into(),
                settings,
                2usize.into(),
            )
            .unwrap();
        let stride = 8 + depth * 3;
        assert_eq!(
            request["evaluation"]["nodes"].as_array().unwrap().len(),
            9 * stride
        );
        let mut sites = vec![0.; 9];
        sites[1] = 10.;
        let prediction = Prediction {
            sites,
            extras: vec![0.; 3],
            values: vec![0.; 2],
        };
        let leaf = analysis
            .resume(2usize.into(), prediction, 3usize.into())
            .unwrap();
        let nodes = leaf["evaluation"]["nodes"].as_array().unwrap();
        assert_eq!(nodes[stride + 1], 1.0); // White played site 1 in the simulation.
        assert_eq!(nodes[stride + 8 + 2], 1.0); // It was empty on the recorded board.
        assert_eq!(nodes[8], 1.0); // Black on 0 at the preceding ply.
        assert_eq!(nodes[11 + 2], 1.0); // Empty two plies ago.
        assert_eq!(game.history.len(), 2);
        analysis.cancel();
        assert_eq!(game.history.len(), 2);
    }
}
