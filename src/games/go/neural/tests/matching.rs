use super::*;
use crate::go::tests::play;

#[test]
fn matching_uses_parsed_program_and_declared_fields_across_draws() {
    let game = Go::new(config(3)).unwrap();
    let contract = game
        .encoder()
        .configure(&game, &options(0), None)
        .unwrap()
        .contract;
    let mut restricted = matcher();
    restricted["koRule"] = json!({"kind":"oneOf","values":["situational"]});
    restricted["scoreRule"] = json!({"kind":"oneOf","values":["area"]});
    restricted["allowSuicide"] = json!({"kind":"oneOf","values":[false]});
    let model = ModelSpec::new(contract.clone(), restricted).unwrap();
    let accepts = |settings| Go::new(settings).unwrap().encoder().matches(model.target());
    assert!(accepts(config(3)));
    let mut changed = config(5);
    changed["cleg"]["source"] = json!("// generate\nrectB( randInt((3), 6.0), randInt(3, 6) );");
    changed["stones"][1] = json!("#abcdef");
    changed["setup"] = json!(vec![0; 25]);
    changed["setup"][7] = json!(2);
    changed["maxPlies"] = json!(200);
    changed["turns"][0]["stones"] = json!([2, 1]);
    changed["komi"] = json!([0, 0.5]);
    assert!(accepts(changed.clone()));
    for (field, value) in [
        ("cleg", Value::Null),
        ("forcedPassOnly", json!(true)),
        ("allowSuicide", json!(true)),
        ("scoreRule", json!("stone")),
        ("koRule", json!("positional")),
        ("globalLimits", json!([null, 5])),
        ("komi", json!([0, 1])),
        ("stoneOwners", json!([[1], [0]])),
        (
            "turns",
            json!([{"player":0,"stones":[1],"friendly":[2]},{"player":1,"stones":[2]}]),
        ),
        (
            "turns",
            json!([{"player":1,"stones":[2]},{"player":0,"stones":[1]}]),
        ),
    ] {
        let mut variant = changed.clone();
        variant[field] = value;
        assert!(!accepts(variant), "{field}");
    }
    changed["cleg"]["source"] = json!("rectB(5,5);");
    assert!(!accepts(changed));

    let mut m = matcher();
    m["graphs"] = json!([game.info.board.neighbors]);
    let raw = ModelSpec::new(contract, m).unwrap();
    for n in [3, 4] {
        let mut cfg = config(n);
        cfg["cleg"] = Value::Null;
        assert_eq!(
            Go::new(cfg).unwrap().encoder().matches(raw.target()),
            n == 3
        );
    }
}

#[test]
fn global_rules_follow_the_game_in_absolute_seat_order() {
    let source = Go::new(config(3)).unwrap();
    let contract = source
        .encoder()
        .configure(&source, &options(0), None)
        .unwrap()
        .contract;
    let global = &contract.layout.inputs.global;
    let start = channel(global, "komi.0");
    assert_eq!(
        &global[start..],
        [
            "komi.0",
            "komi.1",
            "koRule.simple",
            "koRule.positional",
            "koRule.situational",
            "scoreRule.stone",
            "scoreRule.territoryonly",
            "scoreRule.area",
            "scoreRule.territory",
            "allowSuicide",
        ]
    );
    let mut m = matcher();
    m["komi"] = json!([{"kind":"any"}, {"kind":"any"}]);
    m["koRule"] = json!({"kind":"any"});
    m["scoreRule"] = json!({"kind":"any"});
    m["allowSuicide"] = json!({"kind":"any"});
    let model = ModelSpec::new(contract, m).unwrap();
    for (ko, komi, score, expected) in [
        (
            "simple",
            [0., 7.5],
            "stone",
            [0., 0.375, 1., 0., 0., 1., 0., 0., 0.],
        ),
        (
            "positional",
            [5., 2.5],
            "territoryonly",
            [0.25, 0.125, 0., 1., 0., 0., 1., 0., 0.],
        ),
        (
            "situational",
            [0., 0.],
            "area",
            [0., 0., 0., 0., 1., 0., 0., 1., 0.],
        ),
        (
            "situational",
            [0., 0.],
            "territory",
            [0., 0., 0., 0., 1., 0., 0., 0., 1.],
        ),
    ] {
        for (allow_suicide, bit) in [(false, 0.), (true, 1.)] {
            let mut rules = config(3);
            rules["scoreRule"] = json!(score);
            rules["koRule"] = json!(ko);
            rules["komi"] = json!(komi);
            rules["allowSuicide"] = json!(allow_suicide);
            let game = Go::new(rules).unwrap();
            let codec = game.encoder().bind(&game, &model).unwrap();
            let root = game.initial().unwrap();
            let passed = game.play(&root, &Choice::pass()).unwrap();
            for position in [&root, &passed] {
                let x = codec.features(&game, position, &[]).unwrap();
                let (flag, rest) = x.context[start..].split_last().unwrap();
                assert_eq!(rest, expected);
                assert_eq!(*flag, bit);
            }
        }
    }
}

#[test]
fn placement_matchers_are_independent_of_the_models_budget_channels() {
    let mut cfg = config(4);
    cfg["turns"][0]["stones"] = json!([1]);
    let source = Go::new(cfg.clone()).unwrap();
    let mut opts = options(0);
    opts.insert("playerStoneBudget".into(), json!([[3, null], [null, 0]]));
    opts.insert("globalStoneBudget".into(), json!([2, null]));
    let contract = source
        .encoder()
        .configure(&source, &opts, None)
        .unwrap()
        .contract;
    let budgets = channel(
        &contract.layout.inputs.global,
        "playerStoneBudget.1.0.limited",
    );
    let mut m = single_color_matcher();
    m["playerLimits"][0][0] = json!({"kind":"oneOf","values":[null,0,2]});
    m["playerLimits"][1][1] = json!({"kind":"any"});
    m["globalLimits"][0] = json!({"kind":"any"});
    let mut model = ModelSpec::new(contract, m.clone()).unwrap();
    let context = |game: &Go| {
        let codec = game.encoder().bind(game, &model).unwrap();
        codec
            .features(game, &game.initial().unwrap(), &[])
            .unwrap()
            .context[budgets..]
            .to_vec()
    };
    assert_eq!(context(&source), [0.; 8]);
    cfg["playerLimits"] = json!([[0, null], [null, 0]]);
    assert_eq!(
        context(&Go::new(cfg.clone()).unwrap()),
        [1., 1., 1., 1., 1., 0., 0., 0.]
    );
    cfg["playerLimits"][0][0] = json!(2);
    cfg["globalLimits"] = json!([1, null]);
    let game = Go::new(cfg.clone()).unwrap();
    assert_eq!(context(&game), [1., 0., 0., 0.5, 1., 1., 0., 0.5]);
    let codec = game.encoder().bind(&game, &model).unwrap();
    let placed = play(&game, &game.initial().unwrap(), &[0]);
    assert_eq!(
        codec.features(&game, &placed, &[]).unwrap().context[budgets..],
        [1., 0., 0.5, 0.75, 1., 1., 1., 1.]
    );
    cfg["playerLimits"][0][0] = json!(3);
    let outside = Go::new(cfg).unwrap();
    assert!(!outside.encoder().matches(model.target()));
    assert!(outside.encoder().bind(&outside, &model).is_err());
    model.contract.encoder_options.remove("globalStoneBudget");
    assert!(game.encoder().bind(&game, &model).is_err());

    m["playerLimits"][0][0] = json!({"kind":"range","min":0});
    let no_budgets = source
        .encoder()
        .configure(&source, &options(0), None)
        .unwrap()
        .contract;
    let limited = ModelSpec::new(no_budgets, m).unwrap();
    assert!(!source.encoder().matches(limited.target()));
    let codec = game.encoder().bind(&game, &limited).unwrap();
    assert_eq!(codec.contract.layout.inputs.global.len(), budgets);
}
