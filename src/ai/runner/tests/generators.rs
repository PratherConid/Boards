use super::*;
use crate::game_generator::GameConfig;

fn go_source() -> Value {
    let mut generator: Value =
        serde_json::from_str(include_str!("../../../../training/go.json")).unwrap();
    generator["rules"]["komi"][1] =
        json!({"kind":"discreteUniform","min":0.1,"max":0.3,"step":0.1});
    json!({"gameConfigGenerator":generator})
}

/// A fixed generator and the interactive entry point must resolve the same
/// defaults, including fields omitted from the input.
#[test]
fn fixed_generators_agree_with_interactive_openings() -> crate::Result<()> {
    struct Definition;
    impl GameOperation for Definition {
        type Output = Value;

        fn apply<G: Evaluate>(self, game: G) -> crate::Result<Value> {
            Ok(json!(game.definition()))
        }
    }

    let o = game_options("selfplay --output unused");
    let check = |input: Value, source: Value| -> crate::Result<()> {
        let pool = cli::parse_pool(source)?;
        let opening = pool.resolve(&o, 0)?;
        assert_eq!(
            opening.config.apply(Definition)?,
            crate::with_game(input, Definition)?
        );
        Ok(())
    };
    for input in [
        json!({"game":"hex"}),
        json!({"game":"gomoku"}),
        json!({"game":"checkers","variant":"international"}),
        json!({"game":"dots"}),
        json!({"game":"quantum-go","groupSizes":[2,1,2]}),
        json!({"game":"chess","variant":"standard","seed":42}),
        json!({"game":"amazons"}),
        json!({"game":"othello","dimensions":{"width":6,"height":4}}),
    ] {
        check(input.clone(), input)?;
    }
    let board = json!(Grid::square(3).graph()?.definition());
    let mut rules = json!({
        "seatCount":2, "stones":["#282929","#f9f5e8"],
        "turns":[{"player":0,"stones":[1]},{"player":1,"stones":[2]}],
        "komi":[0,7.5], "koRule":"situational"
    });
    let source = json!({"game":"go","board":{"kind":"graph","graph":board},"rules":rules});
    rules["board"] = board;
    check(json!({"game":"go","rules":rules}), source)
}

#[test]
fn othello_checks_all_sizes_and_shares_both_draws_in_a_pair() {
    let source = json!({"game":"othello","dimensions":{
        "width":{"kind":"weightedChoice","values":[5,8],"weights":[1,2]},
        "height":{"kind":"discreteUniform","min":4,"max":9,"step":2}
    }});
    let pool = cli::parse_pool(source.clone()).unwrap();
    let check = |m: Value| describe_model(&pool, &Default::default(), None, m);
    let mut matcher = json!({"width":{"kind":"range","min":5,"max":8},
        "height":{"kind":"oneOf","values":[4,6,8]}});
    check(matcher.clone()).unwrap();
    matcher["height"]["values"] = json!([4, 5, 8]);
    assert!(check(matcher.clone()).err().unwrap().contains("height"));
    matcher["height"] = json!({"kind":"any"});
    matcher["width"]["min"] = json!(6);
    assert!(check(matcher).err().unwrap().contains("width"));

    let mut fixed = source;
    fixed["dimensions"]["width"] = json!({"kind":"fixed","value":7});
    let other = cli::parse_pool(fixed).unwrap();
    let options = game_options("match --against corners --games 32 --seed 9");
    let dimensions = |pool: &schedule::Pool, i| {
        let GameConfig::Othello(grid) = pool.resolve(&options, i).unwrap().config else {
            unreachable!()
        };
        (grid.width, grid.height)
    };
    let mut sizes = std::collections::BTreeSet::new();
    for i in (0..32).step_by(2) {
        let (width, height) = dimensions(&pool, i);
        assert_eq!((width, height), dimensions(&pool, i + 1));
        assert!([5, 8].contains(&width));
        assert!([4, 6, 8].contains(&height));
        sizes.insert((width, height));
        assert_eq!(dimensions(&other, i), (7, height));
    }
    // More than three pairs of sides requires independent variation of both.
    assert!(sizes.len() > 3);

    let correlated = cli::parse_pool(json!({"game":"othello","dimensions":{
        "kind":"weightedChoice","weights":[1, 2],
        "values":[{"width":5,"height":4},{"width":8,"height":8}]
    }}))
    .unwrap();
    for i in 0..16 {
        assert!(matches!(dimensions(&correlated, i), (5, 4) | (8, 8)));
    }
}

#[test]
fn a_fresh_source_has_one_complete_generator() {
    let valid = go_source();
    let parse = |source: Value| cli::parse_pool(json!({"sources":[source]}));
    parse(valid.clone()).unwrap();
    let mut mixed = valid.clone();
    mixed["savedGame"] = json!({});
    assert!(parse(mixed).is_err());
    let mut legacy = valid.clone();
    legacy["recipe"] = json!({});
    assert!(parse(legacy).is_err());
    let mut shorthand = valid.clone();
    let rules = &mut shorthand["gameConfigGenerator"]["rules"];
    rules["koRule"] = json!("simple");
    rules["komi"] = json!([0, 7.5]);
    rules["scoreRule"] = json!({"kind":"fixed","value":"area"});
    rules["allowSuicide"] = json!({"kind":"weightedChoice","values":[true,false],"weights":[1,1]});
    parse(shorthand).unwrap();
    for (name, invalid) in [
        ("koRule", json!("unknown")),
        (
            "scoreRule",
            json!({"kind":"weightedChoice","values":["area","invalid"],"weights":[100,1]}),
        ),
        (
            "komi",
            json!([0,{"kind":"discreteUniform","min":0,"max":1,"step":0}]),
        ),
        (
            "turns",
            json!({"kind":"weightedChoice","values":[[],[{"player":0,"stones":[1]}]],"weights":[1,1]}),
        ),
        (
            "playerLimits",
            json!([[null,null],{"kind":"weightedChoice","values":[[1,null],[1]],"weights":[10,1]}]),
        ),
        (
            "maxPlies",
            json!({"kind":"discreteUniform","min":null,"max":9,"step":1}),
        ),
        (
            "allowSuicide",
            json!({"kind":"weightedChoice","values":[true,false],"weights":[1,0]}),
        ),
    ] {
        let mut source = valid.clone();
        source["gameConfigGenerator"]["rules"][name] = invalid;
        assert!(parse(source).is_err(), "{name}");
    }
}

#[test]
fn paired_setups_share_a_draw_and_restarting_preserves_the_index() {
    let mut o = game_options("match --against random-no-eye-fill --games 4 --start-index 2");
    let mut source = go_source();
    source["gameConfigGenerator"]["rules"]["komi"][0] = json!({"kind":"uniform","min":2,"max":4});
    o.pool = cli::parse_pool(json!({"sources":[source]})).unwrap();
    source["gameConfigGenerator"]["rules"]["komi"] = json!([
        {"kind":"fixed","value":1}, {"kind":"fixed","value":7.5}
    ]);
    let fixed_komi = cli::parse_pool(json!({"sources":[source]})).unwrap();
    let schedule = schedule::Schedule::new(&o).unwrap();
    for expected in [2, 4] {
        let (index, first) = schedule.next(&o).unwrap().unwrap();
        let (other, second) = schedule.next(&o).unwrap().unwrap();
        assert_eq!((index, other), (expected, expected + 1));
        assert!(std::sync::Arc::ptr_eq(&first, &second));
        let GameConfig::Go((board, config)) = &first.config else {
            unreachable!()
        };
        let rules = &config.rules;
        assert!((2.0..=4.0).contains(&rules.komi[0]));
        assert!([0.1, 0.2, 0.3].contains(&rules.komi[1]));
        let GameConfig::Go((_, restarted)) = o.pool.resolve(&o, other).unwrap().config else {
            unreachable!()
        };
        assert_eq!(json!(config), json!(restarted));
        let GameConfig::Go((other_board, fixed)) = fixed_komi.resolve(&o, expected).unwrap().config
        else {
            unreachable!()
        };
        assert_eq!(fixed.rules.komi, vec![1., 7.5]);
        assert!(fixed.rules.ko_rule == rules.ko_rule);
        assert!(fixed.rules.score_rule == rules.score_rule);
        assert_eq!(fixed.rules.allow_suicide, rules.allow_suicide);
        assert_eq!(json!(board.definition()), json!(other_board.definition()));
    }
}

#[test]
fn generated_rules_require_full_matcher_coverage() {
    let pool = cli::parse_pool(json!({"sources":[go_source()]})).unwrap();
    let mut config: Value =
        serde_json::from_str(include_str!("../../../../training/go-run.json")).unwrap();
    let mut matcher = config["gameConfigMatcher"].take();
    let inputs = encoding::EncoderArgs::new(
        config["encoder"].as_str().unwrap().into(),
        serde_json::from_value(config["encoderOptions"].take()).unwrap(),
    );
    let check = |m: &Value| describe_model(&pool, &inputs, None, m.clone());
    matcher["komi"][1] = json!({"kind":"oneOf","values":[0.1,0.3]});
    assert!(check(&matcher).err().unwrap().contains("komi[1]"));
    matcher["komi"][1]["values"] = json!([0.1, 0.2, 0.3]);
    let spec = check(&matcher).unwrap();
    let saved = json!(spec.game_config_matcher);
    assert_eq!(saved["komi"][1], matcher["komi"][1]);
    for (field, value) in [
        ("koRule", json!("situational")),
        ("scoreRule", json!("area")),
        ("allowSuicide", json!(false)),
    ] {
        assert_eq!(saved[field], matcher[field]);
        let mut restricted = matcher.clone();
        restricted[field] = json!({"kind":"oneOf","values":[value]});
        assert!(check(&restricted).err().unwrap().contains(field));
    }

    let mut source = go_source();
    source["gameConfigGenerator"]["rules"]["komi"][0] =
        json!({"kind":"uniform","min":0,"max":1e64});
    let pool = cli::parse_pool(json!({"sources":[source]})).unwrap();
    let error = describe(&pool, &inputs, None, None).err().unwrap();
    assert!(error.contains("komi[0] exceeds the neural input range"));
}

#[test]
fn nested_limits_and_turns_keep_joint_choices_and_check_every_combination() {
    let mut cfg: Value =
        serde_json::from_str(include_str!("../../../../training/go-run.json")).unwrap();
    let inputs = encoding::EncoderArgs::new(
        cfg["encoder"].as_str().unwrap().into(),
        serde_json::from_value(cfg["encoderOptions"].take()).unwrap(),
    );
    let mut g: Value = serde_json::from_str(include_str!("../../../../training/go.json")).unwrap();
    let choice =
        |a: Value, b: Value| json!({"kind":"weightedChoice","values":[a,b],"weights":[999,1]});
    let cell = json!({"kind":"discreteUniform","min":1,"max":6,"step":2});
    let row = choice(json!([null, null]), json!([cell, null]));
    g["rules"]["playerLimits"] =
        choice(json!([[null, null], [null, null]]), json!([row, [null, 4]]));
    let first = json!({"player":0, "stones":[1]});
    let second = json!({"player":1, "stones":[2,1,2]});
    g["rules"]["turns"][0] = choice(first.clone(), second);
    let mut m = cfg["gameConfigMatcher"].take();
    m["turns"][0]["values"] = json!([first,{"player":1, "stones":[1,2]}]);
    m["playerLimits"][1][1]["values"] = json!([null, 4]);
    let check = |g: &Value, m: &Value| {
        let pool = cli::parse_pool(g.clone())?;
        describe_model(&pool, &inputs, None, m.clone())
    };
    m["playerLimits"][0][0]["values"] = json!([null, 1, 5]);
    assert!(check(&g, &m).err().unwrap().contains("playerLimits"));
    m["playerLimits"][0][0]["values"] = json!([null, 1, 3, 5]);
    let model = check(&g, &m).unwrap();
    assert_eq!(model.contract.encoder_options["includeSelection"], true);
    // Independent fields can also produce player 0 offering both colors.
    g["rules"]["turns"][0] = json!({
        "player":choice(json!(0),json!(1)),
        "stones":choice(json!([1]),json!([2,1]))
    });
    assert!(check(&g, &m).err().unwrap().contains("turns"));
}

#[test]
fn model_description_does_not_execute_a_resampled_program() {
    let mut generator: Value =
        serde_json::from_str(include_str!("../../../../training/go.json")).unwrap();
    // Syntactically valid, but no execution can produce a board.
    generator["board"]["source"] = json!("rectB(0, randInt(1, 3));");
    let mut matcher =
        serde_json::from_str::<Value>(include_str!("../../../../training/go-run.json")).unwrap()
            ["gameConfigMatcher"]
            .take();
    matcher["cleg"] = json!([generator["board"]["source"]]);
    let pool = cli::parse_pool(generator).unwrap();
    let Command::Describe { inputs, .. } =
        Command::try_parse_from(["describe", "--n-bound", "25"]).unwrap()
    else {
        unreachable!()
    };
    let spec = describe_model(&pool, &inputs.encoder, None, matcher).unwrap();
    assert_eq!(spec.contract.encoder_options["nBound"], 25);
    let options = game_options("selfplay --output games.jsonl");
    assert!(pool.resolve(&options, 0).is_err());
}
