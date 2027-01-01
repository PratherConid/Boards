use super::*;
use crate::graph::Grid;
use clap::Parser;
use cli::Command;
use serde_json::{json, Value};

fn parse_pool(config: Value) -> crate::Result<schedule::Pool> {
    Ok(cli::GeneratorArgs::default().parse_sources(config)?.pool)
}

fn game_options(command: &str) -> Options {
    match Command::try_parse_from(command.split_whitespace()).unwrap() {
        Command::Selfplay(args) => args.options().unwrap(),
        Command::Match(args) => args.options().unwrap(),
        _ => panic!("Expected a game command"),
    }
}

fn run_builtin(round: &driver::Round) -> record::Record {
    let (index, setup) = round.schedule.next(&round.options).unwrap().unwrap();
    let live = play::start(round, index, setup).unwrap();
    let end = futures::executor::block_on(live.resume(round)).unwrap();
    let play::End::Finished(record) = end else {
        panic!("Unexpected pause")
    };
    record
}

#[test]
fn puct_defaults_follow_the_kind_of_search() {
    use crate::ai::{Puct, PuctMode};
    let puct = |cmd: &str| match game_options(cmd).model {
        service::PlayerSpec::Native { search, .. } => search.unwrap_or_default().puct,
        _ => unreachable!(),
    };
    let train = "selfplay --output unused";
    assert_eq!(puct("match --against random"), Puct::PLAY);
    assert_eq!(puct(train).mode, PuctMode::Sequential);
    assert_eq!(puct(train).scale(500), 1.1 * 500.01_f64.sqrt());
    assert!((puct(train).first_play(0.2, 0.6, 0.25, true) - 0.225).abs() < 1e-12);
    let flags = "--puct-mode flat --c-puct 1.2 --puct-log-growth-coeff 0.3 --puct-log-growth-base 32 --fpu-parent-weight-pow 1";
    assert_eq!(
        puct(&format!("{train} {flags}")),
        Puct {
            mode: PuctMode::Flat,
            coefficient: 1.2,
            log_growth_coeff: 0.3,
            log_growth_base: 32.,
            fpu_parent_weight_pow: 1.,
            ..Puct::SELF_PLAY
        }
    );
    for invalid in ["--puct-log-growth-base 0", "--fpu-reduction=-0.1"] {
        assert!(game_options(&format!("{train} {invalid}"))
            .prepare()
            .is_err());
    }
}

#[test]
fn selfplay_replays_the_adjusted_budget_and_rejects_invalid_sampling_settings() {
    let plan::SearchPlan::SelfPlay(defaults) = game_options("selfplay --output unused").plan else {
        unreachable!()
    };
    assert_eq!(
        (
            defaults.visits,
            defaults.cheap_visits,
            defaults.sampling.reduced_visits_min
        ),
        (600, 100, 100)
    );
    assert_eq!(defaults.cheap_probability, 0.75);
    assert_eq!(
        game_options("match --against random")
            .plan
            .match_limit()
            .unwrap(),
        plan::Limit::Visits(64)
    );
    let cmd = "selfplay --output unused --sizes 4 --visits 32 --cheap-visits 3 --model default --cheap-probability 0";
    for invalid in [
        "--reduce-visits-threshold 1",
        "--reduce-visits-threshold-lookback 0",
        "--reduced-visits-min 33",
        "--reduced-visits-weight 1.1",
        "--policy-surprise-data-weight 0.95",
    ] {
        assert!(game_options(&format!("{cmd} {invalid}")).prepare().is_err());
    }
    let options = game_options(&format!(
        "{cmd} --reduce-visits-threshold 0 --reduce-visits-threshold-lookback 1"
    ));
    let mut game = run_builtin(&driver::Round::new(options).unwrap());
    replay::validate(&game).unwrap();
    let reduced = &mut game
        .roots_mut()
        .find(|d| d.full && d.visits < 32)
        .unwrap()
        .visits;
    // Preserve the visit total so only checking the actual budget can catch it.
    *reduced += 1;
    game.visits[0] += 1;
    assert!(replay::validate(&game)
        .unwrap_err()
        .contains("Incorrect search budget"));
}

#[test]
fn sampled_copies_share_a_decision_and_keep_their_absolute_offsets() {
    let options = game_options(
        "selfplay --output unused --sizes 4 --games 1 --start-index 5 \
        --visits 8 --cheap-visits 2 --cheap-probability 0.4 --opening 1",
    );
    let record = run_builtin(&driver::Round::new(options).unwrap());
    let game = replay::Replay {
        record: &record,
        collect: replay::Collect::Features(&crate::ai::targets::NetworkHeads::for_replay()),
        learner: None,
        teacher: None,
        encoder: &encoding::EncoderArgs::default(),
    }
    .execute()
    .unwrap()
    .unwrap()
    .game;
    let rows: Vec<_> = game.samples().map(|s| s.row).collect();
    assert_eq!(rows.len(), record.samples());
    assert!(rows.windows(2).any(|p| std::ptr::eq(p[0], p[1])));
    assert!(rows
        .windows(2)
        .all(|p| p[0].policy_index <= p[1].policy_index));
}

#[test]
fn two_ply_sabotago_keeps_one_search_and_target_per_nonforced_action() {
    for (limit, lengths) in [(3, vec![9, 2, 8, 2]), (0, vec![9, 8])] {
        let mut options = game_options("selfplay --output unused --visits 11 --cheap-probability 0 --policy-surprise-data-weight 0 --value-surprise-data-weight 0");
        options.pool = parse_pool(json!({
            "game":"go", "board":{"kind":"cleg","sampling":"per-game","source":"rectB(3,3);"},
            "rules": {
                "seatCount":2, "colorCount":2, "turnCount":4, "forcedPassOnly":true,
                "moveBounds":{"maxPlies":2}, "stones":["#000000","#ffffff"],
                "turns":[{"player":0,"stones":[1,2]},{"player":0,"stones":[1,2]},
                         {"player":1,"stones":[1,2]},{"player":1,"stones":[1,2]}],
                "playerLimits":[[null,limit],[limit,null]], "komi":[0,0], "koRule":"situational",
                "globalLimits":[null,null], "setup":[],
                "scoring":{"type":"preset","method":"area","owners":[[true,false],[false,true]]}
            }
        }))
        .unwrap();
        let record = run_builtin(&driver::Round::new(options).unwrap());
        replay::validate(&record).unwrap();
        assert_eq!(record.plies, 2);
        assert_eq!(record.events.len(), 2);
        assert_eq!(record.searches, [lengths.len() as u64]);
        assert_eq!(record.samples(), lengths.len());
        assert!(record.roots().all(|r| r.visits == 11 && r.copies == 1));
        assert_eq!(
            record.roots().map(|r| r.policy.len()).collect::<Vec<_>>(),
            lengths
        );
    }
}

#[test]
fn forced_player_turns_need_no_search_or_policy() {
    // After the opening, three colors capture in a cycle. Only the first
    // turn gives the player a choice, even though all 64 moves are recorded.
    let mut options = game_options("selfplay --output unused --visits 3 --cheap-probability 0");
    options.pool = parse_pool(json!({
        "game":"go", "board":{"kind":"cleg","sampling":"per-game","source":"rectB(2,1);"},
        "rules":{
            "seatCount":3, "colorCount":3, "turnCount":3, "forcedPassOnly":true,
            "koRule":"simple", "moveBounds":{"maxPlies":64}, "komi":[0,0,0],
            "stones":["#000000","#ffffff","#ff0000"],
            "scoring":{"type":"preset","method":"area","owners":[[true,false,false],[false,true,false],[false,false,true]]},
            "turns":[{"player":0,"stones":[1]},{"player":1,"stones":[2]},{"player":2,"stones":[3]}],
            "playerLimits":vec![vec![None::<u64>;3];3], "globalLimits":[null,null,null], "setup":[]
        }
    }))
    .unwrap();
    let record = run_builtin(&driver::Round::new(options).unwrap());
    replay::validate(&record).unwrap();
    assert_eq!((record.plies, record.roots().count()), (64, 1));
    assert_eq!(record.visits, [3]);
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
        "--ply-bound-by-num-node 2.5 3.5",
        "--past-occu 2",
        "--future-actions [0.2]",
        "--scalar-score-weight 1",
        "--optimizer sgd",
        "--value-targets blend",
        "--punish-early-resign",
        "--score-utility-multiplier 0",
        "--min-rows 0",
        "--saves-every 0",
    ] {
        let command = format!("train --run saved --resume {option}");
        assert!(
            Command::try_parse_from(command.split_whitespace()).is_err(),
            "{option}"
        );
    }
    let args = "train --run saved --resume --training-batch 8 --saves-every 3 --lr 0.01 --root-noise-weight 0 --puct-log-growth-base 120 \
                --reduce-visits false --value-surprise-data-weight 0.15 \
                --min-rows 50 --taper-window-scale 300 --taper-window-exponent 0.5 --expand-window-per-row 0";
    let Command::Train(train) = Command::try_parse_from(args.split_whitespace()).unwrap() else {
        unreachable!()
    };
    let mut settings = json!({
        "encoderOptions":{"pastOccu":4,"nBound":81},
        "search":{"visits":32,"puct":{"logGrowthCoeff":0.4},"exploration":{"rootNoiseWeight":0.25,"forcedPlayouts":2},
                  "sampling":{"reduceVisits":true,"policySurpriseDataWeight":0.4}},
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
    expected["search"]["puct"]["logGrowthBase"] = json!(120.);
    expected["search"]["sampling"]["reduceVisits"] = json!(false);
    expected["search"]["sampling"]["valueSurpriseDataWeight"] = json!(0.15);
    train.apply(&mut settings).unwrap();
    assert_eq!(settings, expected);
}

#[test]
fn uniform_teacher_is_neutral_at_each_decision_and_needs_no_network() {
    use crate::{ai::task::Task, game::Game, go::Go};

    let game = Go::new(json!({
        "board":Grid::square(3).graph().unwrap(), "cleg":{"source":"rectB(3,3);","seed":0},
        "seatCount":3, "scoring":crate::go::Scoring::area(3),
        "stones":["#000000","#ffffff","#ff0000"],
        "turns":[{"player":0,"stones":[1,2]}, {"player":1,"stones":[2]}, {"player":2,"stones":[3]}]
    }))
    .unwrap();
    assert!(Registry::new(&game).unwrap().get("uniform").is_err());
    let registry = lineup::registry(&game).unwrap();
    let teacher = registry.get("uniform").unwrap();
    let binding = teacher.prepare(&game, None).unwrap();
    Task::new(|port| async move {
        let mut scorer = binding.scorer(&game, Some(port), Default::default())?;
        let position = game.initial()?;
        // Nine sites plus pass, then two color choices at the selected site.
        for (prefix, count) in [(&[][..], 10), (&[0][..], 2)] {
            let crate::frontier::MoveInput::Select(point, legal) =
                game.next_action(&position, prefix.to_vec())?
            else {
                panic!()
            };
            let search = crate::ai::Search::start(
                &game,
                &position,
                &point,
                legal,
                &Default::default(),
                &mut scorer,
            )
            .await?;
            let node = &search.tree.nodes[0];
            assert_eq!(node.estimate.utilities, [0.; 3]);
            assert_eq!(node.estimate.pairwise_ahead, &[1. / 3.; 9]);
            assert_eq!(node.edges.len(), count);
            assert!(node.edges.iter().all(|e| e.prior == 1. / count as f32));
        }
        Ok(())
    })
    .without_inference()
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
    for (flag, field) in [
        ("--punish-early-resign", "punishEarlyResign"),
        ("--score-utility-multiplier 1", "scoreUtilityMultiplier"),
        (
            r#"--model-search {"utility":{"dynamicScoreFraction":0.75}}"#,
            "dynamicScoreFraction",
        ),
    ] {
        let args = format!("match --sizes 4 --games 2 --against random {flag}");
        assert!(game_options(&args).prepare().unwrap_err().contains(field));
    }
    let mut options = game_options("selfplay --output unused --score-utility-multiplier=-0.1");
    options.pool = parse_pool(json!({"game":"quantum-go", "players":2})).unwrap();
    assert!(options.prepare().unwrap_err().contains("nonnegative"));
}

#[test]
fn replay_rejects_corrupted_policy_paths_chance_and_labels() {
    let mut options =
        game_options("selfplay --output unused --visits 16 --seed 1072 --cheap-probability 0 --dynamic-score-fraction 0.75");
    assert!(matches!(&options.model, service::PlayerSpec::Native {
        target: service::NativeTarget::Named(id), ..
    } if id == "uniform"));
    let config = json!({
        "game":"quantum-go", "players":2, "board":Grid::square(4).graph().unwrap(),
        "resolution":"random", "resolutionOrder":"opponents-first", "resolveSameColor":true,
        "touchAutocollapse":false, "failedPlacement":"restore", "groupSizes":[1,2,3],
    });
    options.pool = parse_pool(config.clone()).unwrap();
    let round = driver::Round::new(options).unwrap();
    let record = run_builtin(&round);
    replay::validate(&record).unwrap();
    regenerate::check(&round.options.pool, &record).unwrap();
    let mut changed_config = config;
    changed_config["resolution"] = json!("owner");
    let changed = parse_pool(changed_config).unwrap();
    assert!(regenerate::check(&changed, &record).is_err());
    let data = json!(record);
    let multi = data["events"]
        .as_array()
        .unwrap()
        .iter()
        .position(|event| {
            event["trace"]["roots"]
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
    // A valid full search still needs an explicit count and sampling plan.
    let mut decision = data["events"][multi]["trace"]["roots"][0].clone();
    decision.as_object_mut().unwrap().remove("copies");
    assert!(serde_json::from_value::<record::Root>(decision).is_err());
    let mut plan = data["plan"].clone();
    plan.as_object_mut().unwrap().remove("sampling");
    assert!(serde_json::from_value::<plan::SearchPlan>(plan).is_err());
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
    corrupt(&|r| r["events"][multi]["trace"]["roots"][0]["action"] = json!(999999));
    corrupt(&|r| r["utilities"][0] = json!(0.25));
    corrupt(&|r| r["events"][multi]["trace"]["roots"][1]["pairwiseAhead"][0] = json!(1.5));
    corrupt(&|r| {
        let root = &mut r["events"][multi]["trace"]["roots"][1];
        root["copies"] = json!(0);
        root.as_object_mut().unwrap().remove("policy");
    });
    corrupt(&|r| r["events"][multi]["trace"]["roots"][0]["copies"] = json!(u32::MAX));
    corrupt(&|r| {
        r["events"][multi]["trace"]["roots"]
            .as_array_mut()
            .unwrap()
            .pop();
    });
    corrupt(&|r| {
        r["events"][multi]["trace"]["roots"][1]["policy"]
            .as_array_mut()
            .unwrap()
            .pop();
    });
    corrupt(&|r| {
        let roots = r["events"][multi]["trace"]["roots"].as_array_mut().unwrap();
        roots.push(roots[0].clone());
    });
    corrupt(&|r| {
        let policy = &mut r["events"][multi]["trace"]["roots"][0]["policy"];
        policy.as_array_mut().unwrap().fill(json!(0.));
    });
}

mod generators;
mod mixed;

#[test]
fn standalone_games_replay_the_resolved_fields_and_audit_the_draw() {
    let board = json!({"kind":"cleg","sampling":"per-game","source":"rectB(3, 3);"});
    let flag = json!({"kind":"weightedChoice","values":[false,true],"weights":[1,2]});
    let side = json!({"kind":"discreteUniform","min":-1,"max":1,"step":2});
    let length = json!({"kind":"discreteUniform","min":2,"max":3,"step":1});
    for source in [
        json!({"game":"hex","size":length,"swap":flag}),
        json!({"game":"gomoku","kind":"weightedChoice","weights":[1,1],"values":[
            {"size":3,"winLength":length},{"size":4,"winLength":3,"variant":"exact"}
        ]}),
        json!({"game":"checkers","dimensions":{"width":length,"height":3},"side":side}),
        json!({"game":"dots","board":board,"rules":{"selector":{"kind":"fixed","value":"(all quad)"}}}),
        json!({"game":"quantum-go","board":board,"rules":{"groupSizes":[1,length],"resolveSameColor":flag}}),
        json!({"game":"chess","variant":"rectangular","dimensions":{"width":4,"height":4},
            "fen":"3k/4/4/K3 w - - 0 1","drawLimits":{"automatic":length},"checkAttackOnKing":flag}),
        json!({"game":"amazons","board":board,"rules":{"randomized":{"kind":"fixed","value":true}}}),
    ] {
        let mut options = game_options(
            "selfplay --output unused --games 1 --workers 1 --visits 2 --cheap-probability 0",
        );
        options.pool = parse_pool(source).unwrap();
        let round = driver::Round::new(options).unwrap();
        let record = run_builtin(&round);
        replay::validate(&record).unwrap();
        regenerate::check(&round.options.pool, &record).unwrap();
    }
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
    let roots = serialized["events"][0]["trace"]["roots"]
        .as_array()
        .unwrap();
    assert_eq!(roots.len(), 1);
    assert_eq!(roots[0]["policy"].as_array().unwrap().len(), 4);
}
