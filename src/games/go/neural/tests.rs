use super::*;
use crate::{ai::ModelSpec, game::Game, graph::Grid, moves::Choice};
use serde_json::{json, Value};

fn config(size: usize) -> Value {
    json!({
        "seatCount":2, "scoring":crate::go::Scoring::area(2), "stones":["#223344","#feeeff"],
        "turns":[{"player":0,"stones":[1,2]},{"player":1,"stones":[2]}],
        "board":Grid::square(size).graph().unwrap(),
        "cleg":{"source":"rectB(randInt(3,6), randInt(3,6));","seed":size},
    })
}

fn single_color_matcher() -> Value {
    let mut m = serde_json::from_str::<Value>(include_str!("../../../../training/go-run.json"))
        .unwrap()["gameConfigMatcher"]
        .take();
    m["board"] = json!({"cleg":["rectB(randInt(3,6), randInt(3,6));"]});
    // These tests supply model metadata, whose scoring is already compiled.
    m["rules"]["scoring"] = json!(crate::go::Scoring::area(2));
    m["rules"]["komi"][1] = json!({"kind":"range","min":0,"max":0.5});
    m
}

fn matcher() -> Value {
    let mut m = single_color_matcher();
    m["rules"]["turns"][0] =
        json!({"kind":"oneOf","values":[{"player":0,"stones":[1]}, {"player":0,"stones":[1,2]}]});
    m
}

mod actions;
mod matching;
mod mixed;
mod scoring;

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
    let mut rules = super::super::tests::rules(4, &[[0, 1], [0, 2], [1, 2], [2, 3]]);
    rules["setup"] = json!([1, 1, 2, 0]);
    rules["koRule"] = json!("situational");
    rules["turns"] = json!([{"player":0,"stones":[1],"friendly":[2]},
                            {"player":1,"stones":[2],"protected":[1]},
                            {"player":1,"stones":[2],"friendly":[2]}]);
    let game = Go::new(rules).unwrap();
    let opts = [("nBound".into(), json!(8))].into_iter().collect();
    let bound = game.encoder().configure(&game, &opts, None).unwrap();
    let inputs = &bound.contract.layout.inputs;
    assert_eq!(
        &inputs.vertex[5..10],
        [
            "liberty.0",
            "liberty.1",
            "liberty.2",
            "liberty.3",
            "groupSize"
        ]
    );
    let passes = channel(&inputs.global, "consecutivePasses.0");
    let mut p = game.initial().unwrap();
    for count in 0..=3 {
        let x = bound.features(&game, &p, &[]).unwrap();
        let group = |i: usize| &x.nodes[i * inputs.vertex.len()..][5..10];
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
    let contract = game
        .encoder()
        .configure(&game, &options(0), None)
        .unwrap()
        .contract;
    let mut model = ModelSpec::new(contract, matcher()).unwrap();
    assert_eq!(model.contract.encoder_options["nBound"], 25);
    let size = channel(&model.contract.layout.inputs.vertex, "groupSize");
    assert_eq!(size, 5 + 5);
    for side in [3, 5] {
        let draw = Go::new(config(side)).unwrap();
        let bound = draw.encoder().bind(&draw, &model).unwrap();
        let after = super::super::tests::play(&draw, &draw.initial().unwrap(), &[0, side * side]);
        let x = bound.features(&draw, &after, &[]).unwrap();
        assert_eq!(x.nodes[size], 1. / 25.);
        assert_eq!(&x.nodes[5..size], [0., 0., 0.5, 0.75, 0.875]);
    }
    // 24 and 25 have the same width but a 25-vertex draw cannot fit 24.
    model
        .contract
        .encoder_options
        .insert("nBound".into(), json!(24));
    assert!(game.encoder().matches(model.target()));
    assert!(game.encoder().bind(&game, &model).is_err());
    model.contract.encoder_options.remove("nBound");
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
        let bound = encoder.configure(&game, &options, None).unwrap();
        let inputs = &bound.contract.layout.inputs;
        let selected = channel(&inputs.vertex, "selected");
        assert_eq!(inputs.vertex.len(), 12 + 3 * n);
        for (ply, p) in positions.iter().enumerate() {
            let x = bound.features(&game, p, &[]).unwrap();
            for (i, row) in x.nodes.chunks_exact(inputs.vertex.len()).enumerate() {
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
        let draft = bound.features(&game, &positions[0], &[3]).unwrap();
        let mut expected = bound.features(&game, &positions[0], &[]).unwrap();
        assert_eq!(draft.context, expected.context);
        expected.nodes[3 * inputs.vertex.len() + selected] = 1.;
        assert_eq!(draft.nodes, expected.nodes);
        let mut m = matcher();
        m["rules"]["globalLimits"][0] = json!({"kind":"any"});
        let mut model = ModelSpec::new(bound.contract, m).unwrap();
        assert!(encoder.matches(model.target()));
        encoder.bind(&game, &model).unwrap();
        let mut wrong_inputs = model.clone();
        wrong_inputs.contract.layout.inputs.vertex.swap(0, 1);
        assert!(encoder
            .bind(&game, &wrong_inputs)
            .is_err_and(|e| e.contains("input layout")));
        model.contract.layout.outputs.ownership.swap(0, 1);
        assert!(encoder
            .bind(&game, &model)
            .is_err_and(|e| e.contains("output layout")));
    }
}

#[test]
fn longer_observations_distinguish_superko_branches_without_changing_legality() {
    use super::super::tests::{play, rules};
    let mut config = rules(5, &[[0, 1], [1, 2], [2, 3], [3, 4]]);
    config["koRule"] = json!("situational");
    config["forcedPassOnly"] = json!(true);
    config["maxPlies"] = json!(9);
    let game = Go::new(config).unwrap();
    let start = game.initial().unwrap();
    let common = play(&game, &play(&game, &start, &[0]), &[4]);
    let branch = |sites: [usize; 5]| {
        sites
            .into_iter()
            .fold(common.clone(), |p, i| play(&game, &p, &[i]))
    };
    let a = branch([2, 1, 3, 4, 3]);
    let b = branch([3, 1, 2, 4, 3]);
    let committed = game.core.history.len();
    let a = game.simulation_root(&a);
    let b = game.simulation_root(&b);
    for n in [2, 8] {
        let bound = game.encoder().configure(&game, &options(n), None).unwrap();
        let x = bound.features(&game, &a, &[]).unwrap();
        let y = bound.features(&game, &b, &[]).unwrap();
        assert_eq!(x.context, y.context);
        assert_eq!(x.nodes == y.nodes, n == 2);
    }
    let a = play(&game, &a, &[2]);
    let b = play(&game, &b, &[2]);
    assert_eq!(game.inspect(&a, &[]).next, [0]);
    assert!(game.inspect(&b, &[]).next.is_empty());
    assert_eq!(game.core.history.len(), committed);
}

#[test]
fn neural_search_integrates_margins_and_uses_the_models_terminal_objective() {
    use crate::ai::{Analysis, Prediction};
    use std::rc::Rc;
    for limit in [1, 2] {
        let mut rules = config(3);
        rules["turns"][0]["stones"] = json!([1]);
        rules["maxPlies"] = json!(limit);
        let game = Rc::new(Go::new(rules).unwrap());
        let mut search = Analysis::new(game.as_ref()).unwrap();
        let bound = game.encoder().configure(&game, &options(0), None).unwrap();
        let bins = bound.contract.layout.outputs.score_bins;
        let mut model = json!(ModelSpec::new(bound.contract, single_color_matcher()).unwrap());
        model["network"] = json!({"kind": "residual-graph-v1"});
        assert_eq!(model["utility"]["scoreUtilityMultiplier"], 1.);
        model["utility"]
            .as_object_mut()
            .unwrap()
            .remove("scoreUtilityMultiplier");
        assert!(ModelSpec::read(model.clone()).is_err());
        model["utility"]["scoreUtilityMultiplier"] = json!(0.25);
        let mut no_scores = model.clone();
        no_scores["layout"]["outputs"]["scores"] = json!([]);
        assert!(search.select(&game, "neural", Some(no_scores)).is_err());
        let mut no_margins = model.clone();
        no_margins["layout"]["outputs"]["scoreBins"] = json!(0);
        assert!(search.select(&game, "neural", Some(no_margins)).is_err());
        search.select(&game, "neural", Some(model)).unwrap();
        let start = |search: &mut Analysis<Go>, utility, search_utility| {
            let settings = serde_json::from_value(json!({
                "operation":"review", "seed":1, "visits":1, "utility":utility, "search":{"utility":search_utility}
            }))
            .unwrap();
            search.start(
                Rc::clone(&game),
                game.initial().unwrap(),
                0usize.into(),
                settings,
                1usize.into(),
            )
        };
        assert!(start(&mut search, json!({"scoreUtilityMultiplier":1}), json!({})).is_err());
        start(&mut search, json!({}), json!({})).unwrap();
        let mut margins = vec![0.; bins];
        margins[bins / 2 - 2] = 0.25; // -1.5 points
        margins[bins / 2 + 9] = 0.75; // +9.5 points
        let prediction = || Prediction {
            sites: vec![10., 0., 0., 0., 0., 0., 0., 0., 0.],
            extras: vec![0.; 3],
            pairwise_ahead: Some(vec![0.75, 0., 0.25]),
            score_margin_distribution: Some(margins.clone()),
            // Deliberately contradictory point estimates must only affect analysis.
            scores: Some(vec![-2.5, 14.]),
        };
        // The root and leaf have different means. The root mean is 7.5.
        let mut root = prediction();
        let root_margins = root.score_margin_distribution.as_mut().unwrap();
        root_margins.fill(0.);
        root_margins[bins / 2 + 5] = 0.5;
        root_margins[bins / 2 + 9] = 0.5;
        let mut reply = search.resume(1usize.into(), root, 2usize.into()).unwrap();
        if limit == 1 {
            // A single black stone scores all nine points against zero.
            let margin = std::f64::consts::FRAC_2_PI * 1.5f64.atan();
            let win = ((1. + 0.25 * margin) / 1.25) as f32;
            assert_eq!(reply["evaluation"]["values"], json!([win, -win]));
            assert_eq!(reply["evaluation"]["scores"], json!([9., 0.]));
        } else {
            reply = search
                .resume(2usize.into(), prediction(), 3usize.into())
                .unwrap();
            let f = |d: f64| std::f64::consts::FRAC_2_PI * (d / 6.).atan();
            let expected = 0.25 * f(-1.5) + 0.75 * f(9.5);
            assert!((expected - f(6.75)).abs() > 0.05);
            let value = ((0.5 + 0.25 * expected) / 1.25) as f32;
            assert_eq!(reply["evaluation"]["values"], json!([value, -value]));
            assert_eq!(reply["evaluation"]["scores"], json!([-2.5, 14.]));
        }
        assert_eq!(
            reply["evaluation"]["actions"][0]["scores"],
            reply["evaluation"]["scores"]
        );

        // Reproject the cached forecasts without reusing any visits. The
        // center can move at most 0.5 * sqrt(9) towards zero, so it is 6.
        let centered = start(
            &mut search,
            json!({}),
            json!({
                "dynamicScoreFraction":0.75, "dynamicCenterZeroWeight":1, "dynamicCenterScale":0.5
            }),
        )
        .unwrap();
        let curve = |d: f64| {
            std::f64::consts::FRAC_2_PI * (0.25 * (d / 6.).atan() + 0.75 * ((d - 6.) / 1.5).atan())
        };
        let (rank, score) = if limit == 1 {
            (1., curve(9.))
        } else {
            (0.5, 0.25 * curve(-1.5) + 0.75 * curve(9.5))
        };
        let value = ((rank + 0.25 * score) / 1.25) as f32;
        assert_eq!(centered["evaluation"]["reusedVisits"], 0);
        assert_eq!(centered["evaluation"]["values"], json!([value, -value]));
        assert_eq!(
            centered["evaluation"]["scores"],
            reply["evaluation"]["scores"]
        );
    }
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
        let mut opts = options(depth);
        opts.insert("pastAction".into(), json!(4));
        let bound = game.encoder().configure(&game, &opts, None).unwrap();
        let bins = bound.contract.layout.outputs.score_bins;
        let channels = &bound.contract.layout.inputs.vertex;
        let stride = channels.len();
        let past = channel(channels, "pastOccupancy.1.1");
        let action = channel(channels, "pastAction.2");
        let mut model = json!(ModelSpec::new(bound.contract, single_color_matcher()).unwrap());
        model["network"] = json!({"kind":"residual-graph-v1"});
        analysis
            .select(&game, "neural", Some(model.clone()))
            .unwrap();
        for (key, invalid) in [("pastOccu", depth as u64 + 1), ("pastAction", 1 << 32)] {
            let mut malformed = model.clone();
            malformed["encoderOptions"][key] = json!(invalid);
            assert!(analysis
                .select(&game, "neural", Some(malformed))
                .is_err_and(|e| e.contains("input layout")));
        }
        let settings =
            serde_json::from_value(json!({"operation":"review","seed":1,"visits":2})).unwrap();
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
            request["input"]["nodes"].as_array().unwrap().len(),
            9 * stride
        );
        let mut sites = vec![0.; 9];
        sites[1] = 10.;
        let prediction = Prediction {
            sites,
            extras: vec![0.; 3],
            pairwise_ahead: Some(vec![0., 1., 0.]),
            score_margin_distribution: Some(vec![1. / bins as f32; bins]),
            scores: Some(vec![-2.5, 14.]),
        };
        let leaf = analysis
            .resume(2usize.into(), prediction, 3usize.into())
            .unwrap();
        let nodes = leaf["input"]["nodes"].as_array().unwrap();
        assert_eq!(nodes[stride + 1], 1.0); // White played site 1 in the simulation.
        assert_eq!(nodes[stride + past + 2], 1.0); // It was empty on the recorded board.
        assert_eq!(nodes[past], 1.0); // Black on 0 at the preceding ply.
        assert_eq!(nodes[past + 3 + 2], 1.0); // Empty two plies ago.
        assert_eq!(nodes[stride + action], 1.0); // Simulation site, after Finish.
        assert_eq!(nodes[action + 2], 1.0); // Recorded site, after the preceding Finish.
        assert_eq!(game.core.history.len(), 2);
        analysis.cancel();
        assert_eq!(game.core.history.len(), 2);
    }
}
