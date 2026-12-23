use super::*;
use crate::graph::Grid;
use clap::Parser;
use cli::Command;
use serde_json::{json, Value};

fn game_options(command: &str) -> Options {
    match Command::try_parse_from(command.split_whitespace()).unwrap() {
        Command::Selfplay(args) => args.options().unwrap(),
        Command::Match(args) => args.options().unwrap(),
        _ => panic!("Expected a game command"),
    }
}

fn run_builtin(round: &driver::Round) -> record::Record {
    let (index, setup) = round.schedule.next(&round.options).unwrap().unwrap();
    let end = play::start(round, index, &setup)
        .unwrap()
        .resume(round)
        .run(|_, _| unreachable!())
        .unwrap();
    let play::End::Finished(record) = end else {
        panic!("Unexpected pause")
    };
    record
}

#[test]
fn training_uses_one_game_per_worker_unless_overridden() {
    for (flags, expected) in [
        ("--config run.json", 1),
        ("--resume --games-per-worker 3", 3),
    ] {
        let args = format!("train --run saved {flags}");
        let Command::Train(train) = Command::try_parse_from(args.split_whitespace()).unwrap()
        else {
            unreachable!()
        };
        assert_eq!(train.runtime.slots, expected);
    }
}

#[test]
fn inference_workers_use_visible_devices_in_list_order() {
    let flags = "--device cuda --selfplay-gpus 2,0 --nn-server-threads 3";
    for command in [
        "train --run saved --resume",
        "selfplay --output games.jsonl",
        "match --against random",
    ] {
        let args = format!("{command} {flags}");
        let runtime = match Command::try_parse_from(args.split_whitespace()).unwrap() {
            Command::Train(args) => args.runtime,
            Command::Selfplay(args) => args.options().unwrap().runtime,
            Command::Match(args) => args.options().unwrap().runtime,
            _ => unreachable!(),
        };
        runtime.validate().unwrap();
        runtime.validate_visible_devices(3).unwrap();
        assert!(runtime.validate_visible_devices(2).is_err());
        assert_eq!(
            runtime.inference_devices().collect::<Vec<_>>(),
            ["cuda:2", "cuda:0", "cuda:2"]
        );
    }
    for args in [
        "selfplay --output games.jsonl --selfplay-gpus 0",
        "selfplay --output games.jsonl --device cuda --selfplay-gpus 0,1",
    ] {
        assert!(game_options(args).runtime.validate().is_err());
    }
}

#[test]
fn resume_only_accepts_training_and_search_controls() {
    for option in [
        "--config run.json",
        "--past-occu 2",
        "--value-targets blend",
        "--punish-early-resign",
        "--min-rows 0",
        "--saves-every 0",
    ] {
        let command = format!("train --run saved --resume {option}");
        assert!(
            Command::try_parse_from(command.split_whitespace()).is_err(),
            "{option}"
        );
    }
    let args = "train --run saved --resume --training-batch 8 --saves-every 3 --lr 0.01 --root-noise-weight 0 \
                --min-rows 50 --taper-window-scale 300 --taper-window-exponent 0.5 --expand-window-per-row 0";
    let Command::Train(train) = Command::try_parse_from(args.split_whitespace()).unwrap() else {
        unreachable!()
    };
    let mut settings = json!({
        "encoderOptions":{"pastOccu":4,"nBound":81},
        "search":{"visits":32,"exploration":{"rootNoiseWeight":0.25,"forcedPlayouts":2}},
        "training":{"valueTargets":"terminal"}
    });
    let mut expected = settings.clone();
    expected["training"]["batch"] = json!(8);
    expected["training"]["savesEvery"] = json!(3);
    expected["training"]["learningRate"] = json!(0.01);
    expected["training"]["minRows"] = json!(50);
    expected["training"]["taperWindowScale"] = json!(300.);
    expected["training"]["taperWindowExponent"] = json!(0.5);
    expected["training"]["expandWindowPerRow"] = json!(0.);
    expected["search"]["exploration"]["rootNoiseWeight"] = json!(0.);
    train.apply(&mut settings).unwrap();
    assert_eq!(settings, expected);
}

#[test]
fn uniform_teacher_is_neutral_at_each_decision_and_needs_no_network() {
    use crate::{
        ai::{task::Task, tree::Node},
        game::Game,
        go::Go,
    };

    let game = Go::new(json!({
        "board":Grid::square(3).graph().unwrap(), "seatCount":3,
        "stones":["#000000","#ffffff","#ff0000"],
        "turns":[{"player":0,"stones":[1,2]}, {"player":1,"stones":[2]}, {"player":2,"stones":[3]}]
    }))
    .unwrap();
    assert!(Registry::new(&game).unwrap().get("uniform").is_err());
    let registry = lineup::registry(&game).unwrap();
    let teacher = registry.get("uniform").unwrap();
    assert_eq!(teacher.policy, registry.get("neural").unwrap().policy);
    let binding = teacher.prepare(&game, None).unwrap();
    Task::new(|port| async move {
        let mut scorer = binding.scorer(&game, port, 0, Default::default());
        let position = game.initial()?;
        // Nine sites plus pass, then two color choices at the selected site.
        for (prefix, count) in [(&[][..], 10), (&[0][..], 2)] {
            let node = Node::expand(&game, &position, prefix, &mut scorer).await?;
            assert_eq!(node.estimate.utilities, [0.; 3]);
            assert_eq!(node.estimate.targets(), &[1. / 3.; 9]);
            assert_eq!(node.edges.len(), count);
            assert!(node.edges.iter().all(|e| e.prior == 1. / count as f32));
        }
        Ok(())
    })
    .run(|_, _| panic!("Unexpected neural inference"))
    .unwrap();
}

#[test]
fn othello_rejects_go_only_sampler() {
    let args = "match --sizes 4 --games 2 --against random-no-eye-fill";
    // Both workers reject the opponent. Either task can report first.
    let error = run(args.split_whitespace().map(String::from)).unwrap_err();
    assert!(
        error.ends_with("Unknown evaluator 'random-no-eye-fill' for this game."),
        "{error}"
    );
}

#[test]
fn utility_flags_are_validated_by_the_source_game() {
    let args = "match --sizes 4 --games 2 --against random --punish-early-resign";
    assert!(game_options(args)
        .prepare()
        .unwrap_err()
        .contains("punishEarlyResign"));
}

#[test]
fn replay_rejects_corrupted_policy_paths_chance_and_labels() {
    let mut options =
        game_options("selfplay --output unused --visits 16 --seed 1072 --cheap-probability 0");
    assert_eq!(options.model, service::PlayerSpec::Named("uniform".into()));
    let config = json!({
        "game":"quantum-go", "players":2, "board":Grid::square(4).graph().unwrap(),
        "resolution":"random", "resolutionOrder":"opponents-first", "resolveSameColor":true,
        "touchAutocollapse":false, "failedPlacement":"restore", "groupSizes":[1,2,3],
    });
    options.pool = schedule::Pool::default();
    options.pool.load(config.clone()).unwrap();
    let round = driver::Round::new(options).unwrap();
    let record = run_builtin(&round);
    replay::validate(&record).unwrap();
    regenerate::check(&round.options.pool, &record).unwrap();
    let mut changed = schedule::Pool::default();
    let mut recipe = config;
    recipe["resolution"] = json!("owner");
    changed.load(recipe).unwrap();
    assert!(regenerate::check(&changed, &record).is_err());
    let data = json!(record);
    let multi = data["events"]
        .as_array()
        .unwrap()
        .iter()
        .position(|event| {
            event["trace"]["decision"]["policies"]
                .as_array()
                .is_some_and(|p| p.len() > 1)
        })
        .unwrap();
    let chance = data["events"]
        .as_array()
        .unwrap()
        .iter()
        .position(|event| event["rule"]["kind"] == "chance")
        .unwrap();
    let corrupt = |edit: &dyn Fn(&mut Value)| {
        let mut value = data.clone();
        edit(&mut value);
        let record = serde_json::from_value(value).unwrap();
        assert!(replay::validate(&record).is_err());
    };
    corrupt(&|r| r["events"][chance]["rule"]["outcome"] = json!("unknown"));
    corrupt(&|r| r["events"][0]["rule"]["actor"] = json!(1));
    corrupt(&|r| r["events"][0]["rule"]["automatic"] = json!(true));
    corrupt(&|r| r["events"][0]["trace"] = Value::Null);
    corrupt(&|r| r["events"][chance]["trace"] = r["events"][0]["trace"].clone());
    corrupt(&|r| r["events"][multi]["trace"]["path"][0] = json!(999999));
    corrupt(&|r| r["values"][0] = json!(0.25));
    corrupt(&|r| r["events"][multi]["trace"]["decision"]["outcomes"][0] = json!(1.5));
    corrupt(&|r| {
        r["events"][multi]["trace"]["decision"]["policies"]
            .as_array_mut()
            .unwrap()
            .pop();
    });
    corrupt(&|r| {
        r["events"][multi]["trace"]["decision"]["policies"][1]
            .as_array_mut()
            .unwrap()
            .pop();
    });
    corrupt(&|r| {
        r["events"][multi]["trace"]["decision"]["policies"]
            .as_array_mut()
            .unwrap()
            .push(json!([1.]));
    });
    corrupt(&|r| {
        let policy = &mut r["events"][multi]["trace"]["decision"]["policies"][0];
        for p in policy.as_array_mut().unwrap() {
            *p = json!(0.);
        }
    });
}

fn go_source() -> Value {
    let recipe: Value = serde_json::from_str(include_str!("../../../training/go.json")).unwrap();
    json!({"recipe":recipe, "gameConfigGenerator":{
        "komi":[{"kind":"fixed","value":0},
                {"kind":"discreteUniform","min":0.1,"max":0.3,"step":0.1}],
        "koRule":{"kind":"weightedChoice","values":["simple","positional"],"weights":[1,3]}
    }})
}

#[test]
fn paired_setups_share_a_draw_and_restarting_preserves_the_index() {
    let mut o = game_options("match --against random-no-eye-fill --games 4 --start-index 2");
    let mut source = go_source();
    source["gameConfigGenerator"]["komi"][0] = json!({"kind":"uniform","min":2,"max":4});
    o.pool = schedule::Pool::default();
    o.pool.load(json!({"sources":[source]})).unwrap();
    source["gameConfigGenerator"]
        .as_object_mut()
        .unwrap()
        .remove("komi");
    let mut ko_only = schedule::Pool::default();
    ko_only.load(json!({"sources":[source]})).unwrap();
    let schedule = schedule::Schedule::new(&o).unwrap();
    for expected in [2, 4] {
        let (index, first) = schedule.next(&o).unwrap().unwrap();
        let (other, second) = schedule.next(&o).unwrap().unwrap();
        assert_eq!((index, other), (expected, expected + 1));
        assert!(std::sync::Arc::ptr_eq(&first, &second));
        assert_eq!(o.pool.resolve(&o, other).unwrap().config, first.config);
        let rules = &first.config["rules"];
        assert!((2.0..=4.0).contains(&rules["komi"][0].as_f64().unwrap()));
        assert!([0.1, 0.2, 0.3].contains(&rules["komi"][1].as_f64().unwrap()));
        assert!(matches!(
            rules["koRule"].as_str(),
            Some("simple" | "positional")
        ));
        let other = ko_only.resolve(&o, expected).unwrap();
        assert_eq!(other.config["rules"]["koRule"], rules["koRule"]);
        assert_eq!(other.config["rules"]["board"], rules["board"]);
    }
}

#[test]
fn generated_rules_require_full_matcher_coverage() {
    let mut pool = schedule::Pool::default();
    pool.load(json!({"sources":[go_source()]})).unwrap();
    let mut config: Value =
        serde_json::from_str(include_str!("../../../training/go-run.json")).unwrap();
    let mut matcher = config["gameConfigMatcher"].take();
    let inputs = encoding::EncoderArgs::new(
        config["encoder"].as_str().unwrap().into(),
        serde_json::from_value(config["encoderOptions"].take()).unwrap(),
    );
    let check = |m: &Value| describe_model(&pool, &inputs, None, m.clone());
    matcher["komi"][1] = json!({"kind":"oneOf","values":[0.1,0.3]});
    assert!(check(&matcher).err().unwrap().contains("komi[1]"));
    matcher["komi"][1]["values"] = json!([0.1, 0.2, 0.3]);
    matcher["koRule"]["values"] = json!(["positional"]);
    assert!(check(&matcher).err().unwrap().contains("koRule"));
    matcher["koRule"]["values"] = json!(["simple", "positional"]);
    let (spec, _) = check(&matcher).unwrap();
    let saved = json!(spec.game_config_matcher);
    assert_eq!(saved["koRule"], matcher["koRule"]);
    assert_eq!(saved["komi"][1], matcher["komi"][1]);
    matcher["allowSuicide"]["values"] = json!([true]);
    assert!(check(&matcher).is_err());
}

#[test]
fn finalized_policies_replay_without_the_original_teacher() {
    let options = game_options("selfplay --output unused --sizes 6 --seed 1 --visits 6 --model default --cheap-probability 0");
    let mut r = run_builtin(&driver::Round::new(options).unwrap());
    let record::Teacher::Mcts { evaluator, .. } = &mut r.teachers[0] else {
        unreachable!()
    };
    *evaluator = "retired".into();
    replay::validate(&r).unwrap();
    let serialized = json!(r);
    assert!(serialized.get("examples").is_none());
    let decision = &serialized["events"][0]["trace"]["decision"];
    assert!(decision.get("sampled").is_none());
    assert_eq!(decision["policies"].as_array().unwrap().len(), 1);
}

#[test]
fn model_description_does_not_execute_a_resampled_program() {
    let mut recipe: Value =
        serde_json::from_str(include_str!("../../../training/go.json")).unwrap();
    // Syntactically valid, but no execution can produce a board.
    recipe["board"]["source"] = json!("rectB(0, randInt(1, 3));");
    let mut matcher = serde_json::from_str::<Value>(include_str!("../../../training/go-run.json"))
        .unwrap()["gameConfigMatcher"]
        .take();
    matcher["cleg"] = json!([recipe["board"]["source"]]);
    let mut pool = schedule::Pool::default();
    pool.push(recipe).unwrap();
    let Command::Describe { inputs, .. } =
        Command::try_parse_from(["describe", "--n-bound", "25"]).unwrap()
    else {
        unreachable!()
    };
    let (spec, _) = describe_model(&pool, &inputs.encoder, None, matcher).unwrap();
    assert_eq!(spec.contract.encoder_options["nBound"], 25);
    let options = game_options("selfplay --output games.jsonl");
    assert!(pool.resolve(&options, 0).is_err());
}
