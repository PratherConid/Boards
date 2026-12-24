use super::*;
use crate::go::tests::{play, rules};

#[test]
fn scoring_uses_the_recipient_and_capture_counts_follow_the_branch() {
    let mut cfg = rules(3, &[[0, 1], [1, 2]]);
    cfg["stones"] = json!(["#111111", "#ffffff", "#008800"]);
    cfg["setup"] = json!([3, 0, 0]);
    cfg["scoring"].as_array_mut().unwrap().push(json!({
        "territory":[-0.25, 1], "stones":[4, 5], "captures":[[2, -3.5], [7, 8]]
    }));
    let game = Go::new(cfg).unwrap();
    let mut opts = options(0);
    opts.insert("nBound".into(), json!(8));
    opts.insert(
        "scoring".into(),
        json!([
            null,
            {"territory":null, "stones":[false,true], "captures":null},
            {"territory":[true,false], "stones":[false,false], "captures":[[false,true],null]}
        ]),
    );
    opts.insert(
        "captureCounts".into(),
        json!([[false, true], null, [true, true]]),
    );
    let bound = game.encoder().configure(&game, &opts, None).unwrap();
    let global = &bound.contract.layout.inputs.global;
    let offset = channel(global, "allowSuicide") + 1;
    assert_eq!(
        &global[offset..],
        [
            "scoring.2.stones.1",
            "scoring.3.territory.0",
            "scoring.3.captures.0.1",
            "captureCounts.1.1",
            "captureCounts.3.0",
            "captureCounts.3.1"
        ]
    );
    let inputs = |p: &crate::game::Position<State>| {
        bound.features(&game, p, &[]).unwrap().context[offset..].to_vec()
    };
    let start = game.initial().unwrap();
    let mut taken = play(&game, &start, &[1]);
    assert_eq!(inputs(&taken), [1., -0.25, -3.5, 0., 0.125, 0.]);
    assert_eq!(
        inputs(&play(&game, &start, &[])),
        [1., -0.25, -3.5, 0., 0., 0.]
    );
    taken.state.world.captures[0][1] = 9;
    assert_eq!(inputs(&taken)[3], 1.125);
}

#[test]
fn disabled_masks_preserve_the_layout_and_enabled_masks_require_exact_dimensions() {
    let game = Go::new(config(3)).unwrap();
    let encoder = game.encoder();
    let configure = |scoring, counts| {
        let mut opts = options(0);
        opts.insert("scoring".into(), scoring);
        opts.insert("captureCounts".into(), counts);
        encoder.configure(&game, &opts, None)
    };
    let baseline = encoder.configure(&game, &options(0), None).unwrap();
    let disabled = configure(Value::Null, Value::Null).unwrap();
    assert_eq!(disabled.contract.layout, baseline.contract.layout);
    let start = game.initial().unwrap();
    assert_eq!(
        disabled.features(&game, &start, &[]).unwrap().context,
        baseline.features(&game, &start, &[]).unwrap().context
    );
    for mask in [
        json!([null]),
        json!([[null, null, null], null]),
        json!([null, {"territory":[true]}]),
        json!([{"captures":[null]}, null]),
        json!([{"captures":[null, [true]]}, null]),
        json!([{"stones":[true,null]}, null]),
    ] {
        assert!(configure(mask, Value::Null).is_err());
    }
    for mask in [json!([null]), json!([null, [false]]), json!([null, [0, 1]])] {
        assert!(configure(Value::Null, mask).is_err());
    }
}
