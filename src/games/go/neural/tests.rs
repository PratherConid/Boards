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
    let key = |settings| Go::new(settings).unwrap().codec().key.clone();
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

#[test]
fn drafts_do_not_shift_history_and_passes_do() {
    let mut settings = config(4);
    settings["globalLimits"] = json!([9007199254740991u64, null]);
    let game = Go::new(settings).unwrap();
    let codec = game.codec();
    let p = game.initial().unwrap();
    let x = codec.input(&game, &p, &[3]).unwrap();
    assert_eq!(x.features.context[3..6], [1., 0., 0.]);
    assert_eq!(
        x.features.nodes[3 * codec.contract.layout.vertex.len() + 2],
        1.
    );
    let first = game.decode(&p, &[3, 16, 18]).unwrap();
    let p = game.play(&p, &first).unwrap();
    let x = codec.input(&game, &p, &[]).unwrap();
    assert_eq!(x.features.context[3..6], [0., 1., 0.]);
    let p = game.play(&p, &Choice::pass()).unwrap();
    let x = codec.input(&game, &p, &[]).unwrap();
    assert_eq!(x.features.context[3..6], [0., 1., 1.]);
    let row = &x.features.nodes[3 * codec.contract.layout.vertex.len()..];
    assert_eq!(row[3..9], [1., 0., 1., 0., 0., 0.]);
}
