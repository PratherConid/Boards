use super::*;
use crate::{game::Game, graph::Grid, moves::Choice};
use serde_json::Value;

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
    changed["cleg"]["source"] = json!("// generate\nrectB( randInt((3), 6.0), randInt(3, 6) );");
    changed["stones"][1] = json!("#abcdef");
    changed["setup"] = json!(vec![0; 25]);
    changed["setup"][7] = json!(2);
    changed["maxPlies"] = json!(200);
    changed["turns"][0]["stones"] = json!([2, 1]);
    assert_eq!(baseline, key(changed.clone()));
    for (field, value) in [
        ("cleg", Value::Null),
        ("forcedPassOnly", json!(true)),
        ("allowSuicide", json!(true)),
        ("scoreRule", json!("stone")),
        ("koRule", json!("positional")),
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

#[test]
fn matching_compares_limit_presence_and_uses_the_models_saved_widths() {
    let mut cfg = config(4);
    cfg["turns"][0]["stones"] = json!([1]);
    cfg["playerLimits"] = json!([[4, null], [null, 0]]);
    cfg["globalLimits"] = json!([2, null]);
    let source = Go::new(cfg.clone()).unwrap();
    let mut model = source
        .encoder()
        .configure(&source, &options(0), None)
        .unwrap()
        .contract;
    assert_eq!(
        model.encoder_options["playerStoneBudget"],
        json!([[3, 0], [0, 0]])
    );
    assert_eq!(model.encoder_options["globalStoneBudget"], json!([2, 0]));
    assert_eq!(model.layout.vertex.len(), 11);
    assert_eq!(model.layout.global.len(), 2 + 3 + 3 + 2);
    cfg["maxPlies"] = json!(7);
    cfg["playerLimits"][0][0] = json!(2);
    cfg["globalLimits"][0] = json!(1);
    let game = Go::new(cfg.clone()).unwrap();
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    {
        use crate::ai::Evaluate;
        assert_ne!(
            source.opening_rules(&Value::Null),
            game.opening_rules(&Value::Null)
        );
    }
    let codec = game.encoder().bind(&game, &model).unwrap();
    let start = game.initial().unwrap();
    let placed = super::super::tests::play(&game, &start, &[0]);
    assert_eq!(
        codec.features(&game, &start, &[]).unwrap().context[5..],
        [0., 0., 0.5, 0., 0.5]
    );
    assert_eq!(
        codec.features(&game, &placed, &[]).unwrap().context[5..],
        [0., 0.5, 0.75, 1., 1.]
    );
    cfg["playerLimits"][1][1] = Value::Null;
    assert_ne!(game.encoder().key, Go::new(cfg).unwrap().encoder().key);
    model.encoder_options.remove("globalStoneBudget");
    assert!(game.encoder().bind(&game, &model).is_err());
}

fn options(depth: usize) -> serde_json::Map<String, Value> {
    if depth == 0 {
        Default::default()
    } else {
        [("pastOccu".into(), json!(depth))].into_iter().collect()
    }
}

fn channel(names: &[String], name: &str) -> usize {
    names.iter().position(|n| n == name).unwrap()
}

#[test]
fn liberty_ramps_count_distinct_friendly_sites_for_the_current_turn() {
    // Both members of the group touch vertex 2. Its color grants a single
    // liberty on turn zero. Protection on the next turn grants none.
    let game = Go::new(json!({
        "board":super::super::tests::board(4, &[[0,1],[0,2],[1,2],[2,3]]),
        "seatCount":2, "stones":["#000000","#ffffff"], "setup":[1,1,2,0],
        "turns":[{"player":0,"stones":[1],"friendly":[2]},
                 {"player":1,"stones":[2],"protected":[1]},
                 {"player":1,"stones":[2],"friendly":[2]}]
    }))
    .unwrap();
    let opts = [("nBound".into(), json!(8))].into_iter().collect();
    let codec = game.encoder().configure(&game, &opts, None).unwrap();
    let layout = &codec.contract.layout;
    assert_eq!(
        &layout.vertex[5..10],
        [
            "liberty.0",
            "liberty.1",
            "liberty.2",
            "liberty.3",
            "groupSize"
        ]
    );
    let passes = channel(&layout.global, "consecutivePasses.0");
    let mut p = game.initial().unwrap();
    for count in 0..=3 {
        let x = codec.features(&game, &p, &[]).unwrap();
        let group = |i: usize| &x.nodes[i * layout.vertex.len()..][5..10];
        let expected = if count == 1 {
            [1., 1., 1., 1., 0.25]
        } else {
            [0., 0.5, 0.75, 0.875, 0.25]
        };
        assert_eq!(group(0), expected);
        assert_eq!(group(1), expected);
        assert_eq!(group(2), [0., 0.5, 0.75, 0.875, 0.125]);
        assert_eq!(group(3), [1., 1., 1., 1., 0.]);
        assert_eq!(
            &x.context[passes..passes + 4],
            [0, 1, 2, 3].map(|i| (i == count) as u8 as f32)
        );
        if count < 3 {
            p = game.play(&p, &Choice::pass()).unwrap();
        }
    }
}

#[test]
fn the_model_fixes_group_scale_and_liberty_width_across_cleg_draws() {
    let game = Go::new(config(5)).unwrap();
    let mut model = game
        .encoder()
        .configure(&game, &options(0), None)
        .unwrap()
        .contract;
    assert_eq!(model.encoder_options["nBound"], 25);
    let size = channel(&model.layout.vertex, "groupSize");
    assert_eq!(size, 5 + 5);
    for side in [3, 5] {
        let draw = Go::new(config(side)).unwrap();
        let codec = draw.encoder().bind(&draw, &model).unwrap();
        let after = super::super::tests::play(&draw, &draw.initial().unwrap(), &[0, side * side]);
        let x = codec.features(&draw, &after, &[]).unwrap();
        assert_eq!(x.nodes[size], 1. / 25.);
        assert_eq!(&x.nodes[5..size], [0., 0., 0.5, 0.75, 0.875]);
    }
    // 24 and 25 have the same width but a 25-vertex draw cannot fit 24.
    model.encoder_options.insert("nBound".into(), json!(24));
    assert_eq!(model.keys(), [game.encoder().key]);
    assert!(game.encoder().bind(&game, &model).is_err());
    model.encoder_options.remove("nBound");
    assert!(game.encoder().bind(&game, &model).is_err());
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
        let codec = encoder.configure(&game, &options, None).unwrap();
        let layout = &codec.contract.layout;
        let selected = channel(&layout.vertex, "selected");
        assert_eq!(layout.vertex.len(), 12 + 3 * n);
        for (ply, p) in positions.iter().enumerate() {
            let x = codec.features(&game, p, &[]).unwrap();
            for (i, row) in x.nodes.chunks_exact(layout.vertex.len()).enumerate() {
                for k in 0..=n {
                    let expected = positions[ply.saturating_sub(k)].state.world.cells()[i];
                    let offset = if k == 0 {
                        0
                    } else {
                        selected + 1 + 3 * (k - 1)
                    };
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
        let mut expected = codec.features(&game, &positions[0], &[]).unwrap();
        assert_eq!(draft.context, expected.context);
        expected.nodes[3 * layout.vertex.len() + selected] = 1.;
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
        let codec = game.encoder().configure(&game, &options(n), None).unwrap();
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
        let codec = game
            .encoder()
            .configure(&game, &options(depth), None)
            .unwrap();
        let stride = codec.contract.layout.vertex.len();
        let past = channel(&codec.contract.layout.vertex, "pastOccupancy.1.1");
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
        assert_eq!(nodes[stride + past + 2], 1.0); // It was empty on the recorded board.
        assert_eq!(nodes[past], 1.0); // Black on 0 at the preceding ply.
        assert_eq!(nodes[past + 3 + 2], 1.0); // Empty two plies ago.
        assert_eq!(game.history.len(), 2);
        analysis.cancel();
        assert_eq!(game.history.len(), 2);
    }
}
