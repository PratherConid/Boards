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
        let pool = parse_pool(source)?;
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
    let program = "rectB(3,3);";
    let board = json!(crate::cleg::preset(program)?.definition());
    let mut rules = json!({
        "seatCount":2, "stones":["#282929","#f9f5e8"],
        "turns":[{"player":0,"stones":[1]},{"player":1,"stones":[2]}],
        "komi":[0,7.5], "koRule":"situational", "scoring":crate::go::Scoring::area(2)
    });
    let mut source = json!({"game":"go","board":{"kind":"cleg","source":program,"sampling":"fixed","seed":0},"rules":rules});
    source["rules"]["scoring"] =
        json!({"type":"preset","method":"area","owners":[[true,false],[false,true]]});
    source["rules"]["colorCount"] = json!(2);
    source["rules"]["turnCount"] = json!(2);
    let mut graph_only = source.clone();
    graph_only["board"] = json!({"kind":"graph","graph":board});
    assert!(parse_pool(graph_only).is_err());
    rules["board"] = board;
    rules["cleg"] = json!({"source":program,"seed":0});
    check(json!({"game":"go","rules":rules}), source)
}

#[test]
fn othello_checks_all_sizes_and_shares_both_draws_in_a_pair() {
    let source = json!({"game":"othello","dimensions":{
        "width":{"kind":"weightedChoice","values":[5,8],"weights":[1,2]},
        "height":{"kind":"discreteUniform","min":4,"max":9,"step":2}
    }});
    let pool = parse_pool(source.clone()).unwrap();
    let check = |m: Value| {
        describe_model(
            &pool,
            &Default::default(),
            None,
            MatcherInput::Declaration(m),
            &Default::default(),
        )
    };
    let mut matcher = json!({"dimensions":{"width":{"kind":"range","min":5,"max":8},
        "height":{"kind":"oneOf","values":[4,6,8]}}});
    check(matcher.clone()).unwrap();
    matcher["dimensions"]["height"]["values"] = json!([4, 5, 8]);
    assert!(check(matcher.clone()).err().unwrap().contains("height"));
    matcher["dimensions"]["height"] = json!({"kind":"any"});
    matcher["dimensions"]["width"]["min"] = json!(6);
    assert!(check(matcher).err().unwrap().contains("width"));

    let mut fixed = source;
    fixed["dimensions"]["width"] = json!({"kind":"fixed","value":7});
    let other = parse_pool(fixed).unwrap();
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

    let correlated = parse_pool(json!({"game":"othello","dimensions":{
        "kind":"weightedChoice","weights":[1, 2],
        "values":[{"width":5,"height":4},{"width":8,"height":8}]
    }}))
    .unwrap();
    let paired = json!({"dimensions":{"kind":"oneOf","values":[
        {"width":5, "height":4}, {"width":8, "height":8}
    ]}});
    describe_model(
        &correlated,
        &Default::default(),
        None,
        MatcherInput::Declaration(paired.clone()),
        &Default::default(),
    )
    .unwrap();
    // Both sides can individually match, but their independent draws can
    // also produce a rectangle absent from the list.
    let independent = parse_pool(json!({"game":"othello","dimensions":{
        "width":{"kind":"weightedChoice","values":[5,8],"weights":[1,1]}, "height":4
    }}))
    .unwrap();
    assert!(describe_model(
        &independent,
        &Default::default(),
        None,
        MatcherInput::Declaration(paired),
        &Default::default()
    )
    .is_err());
    for i in 0..16 {
        assert!(matches!(dimensions(&correlated, i), (5, 4) | (8, 8)));
    }
}

#[test]
fn sources_use_the_same_seeded_choice_as_nested_fields() {
    use crate::ai::generation::{Draw, Generator};

    let starts = [4, 6].map(|width| {
        json!({"gameConfigGenerator":{
            "game":"othello", "dimensions":{
                "width":width, "height":{"kind":"discreteUniform","min":4,"max":8,"step":2}
            }
        }})
    });
    let choice = |values: Value| json!({"kind":"weightedChoice","values":values,"weights":[3,1]});
    let pool = parse_pool(json!({"sources":choice(json!(starts))})).unwrap();
    let fixed = parse_pool(json!({"sources":{"kind":"fixed","value":starts[0]}})).unwrap();
    let expected = Generator::<u64>::read(choice(json!([0, 1]))).unwrap();
    let options = game_options("match --against corners --games 64 --seed 9");
    let mut seen = [false; 2];
    for pair in (0..32).rev() {
        let stream = streams::Streams::new(&options, pair * 2);
        let id = Draw::new(&|path| stream.shared(path)).field("sources", &expected) as usize;
        seen[id] = true;
        let GameConfig::Othello(control) = fixed.resolve(&options, pair * 2).unwrap().config else {
            unreachable!()
        };
        for index in [pair * 2, pair * 2 + 1] {
            let start = pool.resolve(&options, index).unwrap();
            assert_eq!(start.setup.origin.source, id);
            let GameConfig::Othello(grid) = start.config else {
                unreachable!()
            };
            assert_eq!((grid.width, grid.height), ([4, 6][id], control.height));
        }
    }
    assert_eq!(seen, [true, true]);
}

#[test]
fn a_fresh_source_has_one_complete_generator() {
    let valid = go_source();
    let parse = |source: Value| parse_pool(json!({"sources":source}));
    parse(valid.clone()).unwrap();
    assert!(parse(json!([valid])).is_err());
    assert!(parse(json!({"kind":"weightedChoice","values":[valid],"weights":[0]})).is_err());
    let mut mixed = valid.clone();
    mixed["savedGame"] = json!({});
    assert!(parse(mixed).is_err());
    let mut legacy = valid.clone();
    legacy["recipe"] = json!({});
    assert!(parse(legacy).is_err());
    let area = crate::go::Scoring::area(2);
    let mut shorthand = valid.clone();
    let rules = &mut shorthand["gameConfigGenerator"]["rules"];
    rules["koRule"] = json!("simple");
    rules["komi"] = json!([0, 7.5]);
    rules["scoring"] = json!({"kind":"fixed","value":{"type":"custom","colors":area}});
    rules["allowSuicide"] = json!({"kind":"weightedChoice","values":[true,false],"weights":[1,1]});
    parse(shorthand).unwrap();
    for (name, invalid) in [
        ("koRule", json!("unknown")),
        ("maxPlies", json!(100)),
        ("moveBounds", json!({"plyBoundByNumNode":-0.01})),
        (
            "scoring",
            json!({"kind":"weightedChoice","values":[
                {"type":"custom","colors":area},
                {"type":"preset","method":"stone","owners":[[true,false],[false]]}
            ],"weights":[100,1]}),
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
            "scoring",
            json!({"type":"custom","colors":[{"territory":[1,0],"stones":[1,0],"captures":[[0,0],
                {"kind":"weightedChoice","values":[[0,0],[1]],"weights":[999,1]}]},
                area[1]]}),
        ),
        (
            "playerLimits",
            json!([[null,null],{"kind":"weightedChoice","values":[[1,null],[1]],"weights":[10,1]}]),
        ),
        (
            "moveBounds",
            json!({"maxPlies":{"kind":"discreteUniform","min":null,"max":9,"step":1}}),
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
fn mixed_go_draws_board_programs_independently_of_the_rules() -> Result<()> {
    let run: Value =
        serde_json::from_str(include_str!("../../../../training/go-mixed-run.json")).unwrap();
    let mut g = run["sources"]["gameConfigGenerator"].clone();
    let mixed = parse_pool(g.clone())?;
    let choices = g["board"]["source"]["values"].clone();
    g["board"]["source"] = choices[0].clone();
    let plain = parse_pool(g)?;
    let options = game_options("selfplay --output unused --seed 2301");
    let mut seen = std::collections::BTreeSet::new();
    for i in 0..12 {
        let opening = mixed.resolve(&options, i)?;
        let GameConfig::Go((board, game)) = opening.config else {
            unreachable!()
        };
        let GameConfig::Go((_, control)) = plain.resolve(&options, i)?.config else {
            unreachable!()
        };
        assert!(game.rules.turns == control.rules.turns);
        assert_eq!(game.rules.komi, control.rules.komi);
        assert_eq!(game.cleg.seed, control.cleg.seed);
        assert_eq!(
            game.program,
            crate::cleg::program_identity(&game.cleg.source)?
        );
        let replay = opening.setup.origin.generator.unwrap().program;
        assert!(game.cleg == replay);
        let (rebuilt, _) = crate::generated::generate(&replay)?;
        assert_eq!(json!(board.definition()), json!(rebuilt.definition()));
        seen.insert(game.cleg.source);
    }
    assert_eq!(seen, serde_json::from_value(choices).unwrap());
    Ok(())
}

#[test]
fn paired_setups_share_a_draw_and_restarting_preserves_the_index() {
    let mut o = game_options("match --against random-no-eye-fill --games 4 --start-index 2");
    let mut source = go_source();
    source["gameConfigGenerator"]["rules"]["komi"][0] = json!({"kind":"uniform","min":2,"max":4});
    o.pool = parse_pool(json!({"sources":source})).unwrap();
    source["gameConfigGenerator"]["rules"]["komi"] = json!([
        {"kind":"fixed","value":1}, {"kind":"fixed","value":7.5}
    ]);
    let fixed_komi = parse_pool(json!({"sources":source})).unwrap();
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
        let n = board.len() as u64;
        assert!((5 * n / 2..=7 * n / 2).contains(&rules.max_plies.unwrap()));
        assert!((2.0..=4.0).contains(&rules.komi[0]));
        assert!([0.1, 0.2, 0.3].contains(&rules.komi[1]));
        let GameConfig::Go((_, restarted)) = o.pool.resolve(&o, other).unwrap().config else {
            unreachable!()
        };
        assert!(config.cleg == restarted.cleg);
        assert_eq!(json!(config.rules), json!(restarted.rules));
        let GameConfig::Go((other_board, fixed)) = fixed_komi.resolve(&o, expected).unwrap().config
        else {
            unreachable!()
        };
        assert_eq!(fixed.rules.komi, vec![1., 7.5]);
        assert_eq!(fixed.rules.max_plies, rules.max_plies);
        assert!(fixed.rules.ko_rule == rules.ko_rule);
        assert!(fixed.rules.scoring == rules.scoring);
        assert_eq!(fixed.rules.allow_suicide, rules.allow_suicide);
        assert_eq!(json!(board.definition()), json!(other_board.definition()));
    }
}

#[test]
fn go_scores_the_tighter_ply_limit_and_replays_the_absolute_rule() {
    let mut g = go_source()["gameConfigGenerator"].take();
    g["board"]["source"] = json!("rectB(3, 3);");
    g["rules"]["forcedPassOnly"] = json!(true);
    g["rules"]["scoring"]["method"] = json!("area");
    // Black plays once and owns all nine vertices. Komi decides who wins.
    for (absolute, factor, komi, winner) in [(2, 0.2, 10, 1usize), (1, 3.5, 0, 0)] {
        g["rules"]["komi"] = json!([0, komi]);
        g["rules"]["moveBounds"] = json!({"maxPlies":absolute, "plyBoundByNumNode":factor});
        let mut options =
            game_options("selfplay --output unused --workers 1 --visits 2 --cheap-probability 0");
        options.pool = parse_pool(g.clone()).unwrap();
        let round = driver::Round::new(options).unwrap();
        let record = run_builtin(&round);
        assert_eq!(record.plies, 1);
        assert_eq!(record.config["rules"]["maxPlies"], 1);
        assert!(record.config["rules"].get("moveBounds").is_none());
        let result = record.result.as_ref().unwrap();
        assert_eq!(result.kind, crate::game::Termination::MoveLimit);
        assert_eq!(result.winners, [crate::Id::from(winner)]);
        let margin = (9.0 - komi as f64).abs() / 6.;
        let value = (0.5 + margin.atan() / std::f64::consts::PI) as f32;
        assert_eq!(record.utilities[winner], value);
        assert_eq!(record.utilities[1 - winner], -value);
        assert_eq!(record.ownership.as_ref().unwrap().len(), 9);
        replay::validate(&record).unwrap();
        regenerate::check(&round.options.pool, &record).unwrap();
    }
}

mod matching;
