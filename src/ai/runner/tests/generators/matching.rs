use super::*;

fn go_matcher() -> Value {
    serde_json::from_str::<Value>(include_str!("../../../../../training/go-run.json")).unwrap()
        ["gameConfigMatcher"]
        .take()
}

fn fixed_board() -> Value {
    serde_json::from_str(include_str!("../../../../../training/go-9x9.json")).unwrap()
}

fn go_inputs() -> encoding::EncoderArgs {
    let mut run: Value =
        serde_json::from_str(include_str!("../../../../../training/go-run.json")).unwrap();
    encoding::EncoderArgs::new(
        run["encoder"].as_str().unwrap().into(),
        serde_json::from_value(run["encoderOptions"].take()).unwrap(),
    )
}

fn check_go(g: &Value, m: &Value) -> Result<ModelSpec> {
    describe_model(
        &parse_pool(g.clone())?,
        &go_inputs(),
        None,
        MatcherInput::Declaration(m.clone()),
        &Default::default(),
    )
}

#[test]
fn generated_rules_require_full_matcher_coverage() {
    let pool = parse_pool(json!({"sources":go_source()})).unwrap();
    let mut matcher = go_matcher();
    let inputs = go_inputs();
    let check = |m: &Value| {
        describe_model(
            &pool,
            &inputs,
            None,
            MatcherInput::Declaration(m.clone()),
            &Default::default(),
        )
    };
    matcher["rules"]["komi"][1] = json!({"kind":"oneOf","values":[0.1,0.3]});
    assert!(check(&matcher).err().unwrap().contains("komi[1]"));
    matcher["rules"]["komi"][1]["values"] = json!([0.1, 0.2, 0.3]);
    let spec = check(&matcher).unwrap();
    let mut limited = matcher.clone();
    limited["rules"]["maxPlies"] = json!({"kind":"range","min":0,"max":591});
    check(&limited).unwrap();
    limited["rules"]["maxPlies"]["max"] = json!(590);
    assert!(check(&limited).err().unwrap().contains("maxPlies"));
    let saved = json!(spec.game_config_matcher);
    assert_eq!(saved["rules"]["komi"][1], matcher["rules"]["komi"][1]);
    let mut mismatched = matcher.clone();
    mismatched["rules"]["scoring"]["method"] = json!("area");
    assert!(check(&mismatched).err().unwrap().contains("scoring"));
    for (field, value) in [
        ("koRule", json!("situational")),
        ("allowSuicide", json!(false)),
    ] {
        assert_eq!(saved["rules"][field], matcher["rules"][field]);
        let mut restricted = matcher.clone();
        restricted["rules"][field] = json!({"kind":"oneOf","values":[value]});
        assert!(check(&restricted).err().unwrap().contains(field));
    }

    let mut source = go_source();
    source["gameConfigGenerator"]["rules"]["komi"][0] =
        json!({"kind":"uniform","min":0,"max":1e64});
    let pool = parse_pool(json!({"sources":source})).unwrap();
    let error = describe(pool.selfplay_sources(), &inputs, None, None)
        .err()
        .unwrap();
    assert!(error.contains("komi[0] exceeds the neural input range"));

    // A rare capture coefficient can exceed f32. Only selected weights
    // need to fit the network, even when checking many possible draws.
    let mut source = fixed_board();
    source["rules"]["scoring"] = json!({"type":"custom","colors":crate::go::Scoring::area(2)});
    source["rules"]["scoring"]["colors"][0]["captures"][1] = json!({
        "kind":"weightedChoice","values":[[0,0],[0,1e64]],"weights":[999,1]
    });
    let pool = parse_pool(source).unwrap();
    describe(pool.selfplay_sources(), &Default::default(), None, None).unwrap();
    let error = describe(pool.selfplay_sources(), &inputs, None, None)
        .err()
        .unwrap();
    assert!(error.contains("scoring.1.captures.1.1 exceeds the neural input range"));
}

#[test]
fn move_bounds_match_only_reachable_caps_on_a_fixed_board() {
    let mut g = fixed_board();
    let mut m = go_matcher();
    g["rules"]["moveBounds"] = json!({
        "maxPlies":{"kind":"weightedChoice","values":[null, 4],"weights":[1,1]},
        "plyBoundByNumNode":{"kind":"discreteUniform","min":0.04,"max":0.08,"step":0.02}
    });
    // The factors produce 3, 4 and 6 on 81 vertices. A continuous
    // interval with the same endpoints could also produce 5.
    m["rules"]["maxPlies"] = json!({"kind":"oneOf","values":[3,4,6]});
    check_go(&g, &m).unwrap();
    g["rules"]["moveBounds"]["plyBoundByNumNode"] = json!({"kind":"uniform","min":0.04,"max":0.08});
    assert!(check_go(&g, &m).err().unwrap().contains("maxPlies"));
    g["rules"]["moveBounds"]["maxPlies"] = json!(4);
    m["rules"]["maxPlies"]["values"] = json!([3, 4]);
    check_go(&g, &m).unwrap();
}

#[test]
fn opening_length_and_ply_limit_use_the_same_board_draw() {
    let mut g = go_source()["gameConfigGenerator"].take();
    let mut m = go_matcher();
    g["board"]["source"] = json!("rectB(randInt(1, 169), 1);");
    g["rules"]["moveBounds"] = json!({"plyBoundByNumNode":1});
    m["board"] = json!({"cleg":[g["board"]["source"]]});
    let mut single = m["rules"].take();
    let mut larger = single.clone();
    single["setup"] = json!([0]);
    single["maxPlies"] = json!(1);
    larger["setup"] = json!([]);
    larger["maxPlies"] = json!({"kind":"range","min":2});
    m["rules"] = json!({"kind":"oneOf","values":[single, larger]});
    check_go(&g, &m).unwrap();
    m["rules"]["values"][1]["maxPlies"]["min"] = json!(3);
    assert!(check_go(&g, &m).err().unwrap().contains("maxPlies"));
}

#[test]
fn nested_limits_and_turns_keep_joint_choices_and_check_every_combination() {
    let mut g: Value =
        serde_json::from_str(include_str!("../../../../../training/go.json")).unwrap();
    let choice =
        |a: Value, b: Value| json!({"kind":"weightedChoice","values":[a,b],"weights":[999,1]});
    let cell = json!({"kind":"discreteUniform","min":1,"max":6,"step":2});
    let row = choice(json!([null, null]), json!([cell, null]));
    g["rules"]["playerLimits"] =
        choice(json!([[null, null], [null, null]]), json!([row, [null, 4]]));
    let first = json!({"player":0, "stones":[1]});
    let second = json!({"player":1, "stones":[2,1,2]});
    g["rules"]["turns"][0] = choice(first.clone(), second);
    let mut m = go_matcher();
    m["rules"]["turns"][0] = json!({"kind":"oneOf", "values":[first,{"player":1, "stones":[1,2]}]});
    m["rules"]["playerLimits"][1][1] = json!({"kind":"oneOf","values":[null, 4]});
    m["rules"]["playerLimits"][0][0] = json!({"kind":"oneOf","values":[null, 1, 5]});
    assert!(check_go(&g, &m).err().unwrap().contains("playerLimits"));
    m["rules"]["playerLimits"][0][0] = json!({"kind":"oneOf","values":[null, 1, 3, 5]});
    let model = check_go(&g, &m).unwrap();
    assert_eq!(model.contract.encoder_options["includeSelection"], true);
    // Independent fields can also produce player 0 offering both colors.
    g["rules"]["turns"][0] = json!({
        "player":choice(json!(0),json!(1)),
        "stones":choice(json!([1]),json!([2,1]))
    });
    assert!(check_go(&g, &m).err().unwrap().contains("turns"));
}

#[test]
fn scoring_presets_match_coefficients_and_keep_whole_game_choices_together() {
    let mut g = fixed_board();
    let mut m = go_matcher();
    let area = crate::go::Scoring::area(2);
    let custom = json!({"type":"custom","colors":area});
    let stone = json!({"type":"preset","method":"stone","owners":[[true,false],[false,true]]});
    let preset = g["rules"]["scoring"].clone();
    g["rules"]["scoring"] =
        json!({"kind":"weightedChoice","values":[custom,stone],"weights":[1,1]});
    m["rules"]["scoring"] = json!({"kind":"oneOf","values":[preset,stone]});
    let model = check_go(&g, &m).unwrap();
    let saved = json!(model.game_config_matcher);
    assert_eq!(saved["rules"]["scoring"]["values"][0], json!(area));
    // A manually edited game can reproduce either complete table. Mixing
    // one area color with one stone-only color fails the joint predicate.
    let mut mixed = saved["rules"]["scoring"]["values"][0].clone();
    mixed[1] = saved["rules"]["scoring"]["values"][1][1].clone();
    g["rules"]["scoring"]["values"][0]["colors"] = mixed;
    assert!(check_go(&g, &m).err().unwrap().contains("scoring"));
    m["rules"]["scoring"]["values"][0] = g["rules"]["scoring"]["values"][0].clone();
    check_go(&g, &m).unwrap();
}

#[test]
fn nested_ownership_flags_preserve_matrix_and_row_choices() {
    let mut g = fixed_board();
    let mut m = go_matcher();
    let score = &mut g["rules"]["scoring"];
    score["method"] =
        json!({"kind":"weightedChoice","values":["area","captureonly"],"weights":[1,2]});
    let flag = json!({"kind":"weightedChoice","values":[false,true],"weights":[2,1]});
    score["owners"] = json!({"kind":"weightedChoice","weights":[1,1],"values":[
        [[true, flag],[false,false]],
        [[false,false],{"kind":"weightedChoice","values":[[false,true],[true,true]],"weights":[1,1]}]
    ]});
    let owners = json!({"kind":"oneOf","values":[
        [{"kind":"oneOf","values":[[true,false],[true,true]]},[false,false]],
        [[false,false],{"kind":"any"}]
    ]});
    m["rules"]["scoring"]["owners"] = owners;
    let spec = check_go(&g, &m).unwrap();
    let GameConfigMatcher::Go(matcher) = spec.game_config_matcher else {
        unreachable!()
    };
    let pool = parse_pool(g.clone()).unwrap();
    let options = game_options("selfplay --output unused");
    for i in 0..8 {
        let GameConfig::Go((_, config)) = pool.resolve(&options, i).unwrap().config else {
            unreachable!()
        };
        assert!(matcher.matches(&config.program, &config.rules));
    }
    g["rules"]["scoring"]["owners"] = json!([[true, false], [false, true]]);
    assert!(check_go(&g, &m).err().unwrap().contains("scoring"));
    m["rules"]["scoring"]["owners"] = json!([[{"kind":"any"},false],[false,true]]);
    check_go(&g, &m).unwrap();
    m["rules"]["scoring"]["owners"][0] = json!([true]);
    assert!(check_go(&g, &m).err().unwrap().contains("owners"));
    m["rules"]["scoring"]["owners"][0] = json!([1, 0]);
    assert!(check_go(&g, &m).is_err());
    g["rules"]["scoring"]["owners"][0] = json!([1, 0]);
    assert!(parse_pool(g).is_err());

    // A compact wildcard must not attempt to allocate 2^64 matrices.
    m["rules"]["seatCount"] = json!(64);
    m["rules"]["scoring"]["owners"] = json!({"kind":"any"});
    assert!(MatcherInput::Declaration(m)
        .parse("go")
        .err()
        .unwrap()
        .contains("scoring.owners"));
}

#[test]
fn nested_scoring_checks_whole_rows_and_individual_coefficients() {
    let mut g = fixed_board();
    let mut m = go_matcher();
    g["rules"]["scoring"] = json!({"type":"custom","colors":crate::go::Scoring::area(2)});
    m["rules"]["scoring"] = g["rules"]["scoring"].clone();
    let any = json!({"kind":"any"});
    let cell = json!({"kind":"discreteUniform","min":-1.0,"max":0.0,"step":0.5});
    g["rules"]["scoring"]["colors"][0]["captures"][1] = json!({
        "kind":"weightedChoice","values":[[cell, 1], [0, 0]],"weights":[1,999]
    });
    m["rules"]["scoring"]["colors"][0]["captures"] = json!([any, {
        "kind":"oneOf","values":[[{"kind":"range","min":-1,"max":0},1],[0,0]]
    }]);
    let spec = check_go(&g, &m).unwrap();
    let GameConfigMatcher::Go(matcher) = spec.game_config_matcher else {
        unreachable!()
    };
    let pool = parse_pool(g.clone()).unwrap();
    let options = game_options("selfplay --output unused");
    let GameConfig::Go((_, mut config)) = pool.resolve(&options, 0).unwrap().config else {
        unreachable!()
    };
    assert!(matcher.matches(&config.program, &config.rules));
    config.rules.scoring[0].captures[1] = vec![-0.5, 1.];
    assert!(matcher.matches(&config.program, &config.rules));
    config.rules.scoring[0].captures[1] = vec![-0.5, 0.];
    assert!(!matcher.matches(&config.program, &config.rules));

    // Independent coefficients can form the same rejected row.
    g["rules"]["scoring"]["colors"][0]["captures"][1] = json!([cell,
        {"kind":"weightedChoice","values":[0,1],"weights":[1,1]}]);
    assert!(check_go(&g, &m)
        .err()
        .unwrap()
        .contains("scoring[0].captures[1]"));
}

#[test]
fn whole_rule_alternatives_keep_correlations_and_cover_ranges_together() {
    let mut g = fixed_board();
    let mut m = go_matcher();
    let mut left = m["rules"].take();
    let mut right = left.clone();
    left["komi"] = json!([{"kind":"range","max":5}, {"kind":"any"}]);
    right["komi"] = json!([{"kind":"range","min":5}, {"kind":"any"}]);
    m["rules"] = json!({"kind":"oneOf","values":[left,right]});
    check_go(&g, &m).unwrap();
    m["rules"]["values"][1]["komi"][0]["min"] = json!(5.1);
    assert!(check_go(&g, &m).is_err());

    m["rules"]["values"][1]["komi"][0]["min"] = json!(5);
    m["rules"]["values"][0]["allowSuicide"] = json!(false);
    m["rules"]["values"][1]["allowSuicide"] = json!(true);
    assert!(check_go(&g, &m).is_err());
    let mut left = g["rules"].take();
    let mut right = left.clone();
    left["komi"][0] = json!(1);
    left["allowSuicide"] = json!(false);
    right["komi"][0] = json!(9);
    right["allowSuicide"] = json!(true);
    g["rules"] = json!({"kind":"weightedChoice","values":[left,right],"weights":[1,1]});
    check_go(&g, &m).unwrap();
}

#[test]
fn explicit_counts_constrain_even_unrestricted_lists() {
    let mut g = fixed_board();
    let mut m = go_matcher();
    for key in [
        "stones",
        "turns",
        "komi",
        "scoring",
        "playerLimits",
        "globalLimits",
    ] {
        m["rules"][key] = json!({"kind":"any"});
    }
    let model = check_go(&g, &m).unwrap();
    assert_eq!(model.contract.encoder_options["includeSelection"], true);
    for key in ["seatCount", "colorCount", "turnCount"] {
        let mut other = m.clone();
        other["rules"][key] = json!(3);
        assert!(check_go(&g, &other).is_err(), "{key}");
        let mut invalid = g.clone();
        invalid["rules"][key] = json!(3);
        assert!(parse_pool(invalid).is_err(), "{key}");
    }
    let mut longer = m["rules"].clone();
    longer["turnCount"] = json!(3);
    m["rules"] = json!({"kind":"oneOf","values":[m["rules"],longer]});
    let spec = check_go(&g, &m).unwrap();
    assert_eq!(spec.contract.encoder_options["capacity"]["turnCount"], 3);
    assert!(spec
        .contract
        .layout
        .inputs
        .global
        .contains(&"turn.2".into()));
    g["rules"].as_object_mut().unwrap().remove("scoring");
    assert!(parse_pool(g).err().unwrap().contains("scoring"));
}

#[test]
fn mixed_rule_branches_have_one_capacity_but_separate_coverage() {
    let mut g = fixed_board();
    let other = json!({
        "seatCount":3, "colorCount":1, "turnCount":3, "stones":["#121212"],
        "turns":[{"player":0,"stones":[1]},{"player":1,"stones":[1]},{"player":2,"stones":[1]}],
        "komi":[0,0,1], "scoring":{"type":"preset","method":"area","owners":[[true,false,false]]}, "koRule":"simple"
    });
    g["rules"] = json!({"kind":"weightedChoice","weights":[9999,1],"values":[g["rules"], other]});
    let pool = parse_pool(g).unwrap();
    assert!(pool.check_pairing().unwrap_err().contains("two seats"));
    let mut m = go_matcher();
    let mut other = m["rules"].clone();
    for value in other.as_object_mut().unwrap().values_mut() {
        *value = json!({"kind":"any"});
    }
    other["seatCount"] = json!(3);
    other["colorCount"] = json!(1);
    other["turnCount"] = json!(3);
    m["rules"] = json!({"kind":"oneOf","values":[m["rules"], other]});
    let check = |m: &Value| {
        describe_model(
            &pool,
            &Default::default(),
            None,
            MatcherInput::Declaration(m.clone()),
            &Default::default(),
        )
    };
    let spec = check(&m).unwrap();
    assert_eq!(
        spec.contract.encoder_options["capacity"],
        json!({"seatCount":3, "colorCount":2, "turnCount":3})
    );
    let outputs = &spec.contract.layout.outputs;
    assert_eq!(outputs.pairwise_ahead.len(), 3);
    assert_eq!(outputs.extras, ["stone.1", "stone.2", "finish"]);
    m["rules"]["values"][1]["komi"] = json!([0, 0, 0]);
    assert!(check(&m).err().unwrap().contains("komi"));
    m["rules"]["values"][1]["colorCount"] = json!(2);
    assert!(check(&m).err().unwrap().contains("colorCount"));
}

#[test]
fn cleg_choices_check_every_program_and_only_reachable_fixed_sizes() {
    let mut g = fixed_board();
    g["board"]["source"] = json!({
        "kind":"weightedChoice", "values":["rectB(9, 9);", "rectB(11, 11);"], "weights":[999, 1]
    });
    g["rules"]["moveBounds"] = json!({"plyBoundByNumNode":1});
    let mut m = go_matcher();
    m["rules"]["maxPlies"] = json!({"kind":"oneOf","values":[81,121]});
    check_go(&g, &m).unwrap();
    m["board"] = json!({"cleg":["rectB(9, 9);"]});
    assert!(check_go(&g, &m).err().unwrap().contains("rectB(11, 11)"));
    m["board"]["cleg"] = g["board"]["source"]["values"].clone();
    m["rules"]["maxPlies"] = json!(81);
    assert!(check_go(&g, &m).err().unwrap().contains("maxPlies"));
}

#[test]
fn model_description_does_not_execute_a_resampled_program() {
    let mut generator: Value =
        serde_json::from_str(include_str!("../../../../../training/go.json")).unwrap();
    // Syntactically valid, but no execution can produce a board.
    generator["board"]["source"] = json!("rectB(0, randInt(1, 3));");
    let mut matcher = go_matcher();
    matcher["board"] = json!({"cleg":[generator["board"]["source"]]});
    let pool = parse_pool(generator).unwrap();
    let Command::Describe { inputs, .. } =
        Command::try_parse_from(["describe", "--n-bound", "25"]).unwrap()
    else {
        unreachable!()
    };
    let spec = describe_model(
        &pool,
        &inputs.encoder,
        None,
        MatcherInput::Declaration(matcher),
        &Default::default(),
    )
    .unwrap();
    assert_eq!(spec.contract.encoder_options["nBound"], 25);
    let options = game_options("selfplay --output games.jsonl");
    assert!(pool.resolve(&options, 0).is_err());
}
