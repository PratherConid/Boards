use super::*;
use crate::{
    ai::{Prediction, ScoreForecast},
    go::tests::play,
};

#[test]
fn a_small_game_uses_model_slots_but_keeps_its_own_clock_actions_and_pairs() {
    let mut cfg = config(3);
    cfg["seatCount"] = json!(3);
    cfg["scoring"] = json!(&crate::go::Scoring::area(3)[..2]);
    cfg["komi"] = json!([0, 2, 4]);
    cfg["turns"][0]["protected"] = json!([2]);
    cfg["turns"][1]["friendly"] = json!([1]);
    cfg["forcedPassOnly"] = json!(true);
    let game = Go::new(cfg).unwrap();
    let opts = json!({
        "capacity":{"seatCount":4,"colorCount":3,"turnCount":4},
        "scoreRadius":1, "pastAction":1, "pastOccu":1,
        "seatExists":[false,false,true,true], "colorExists":[false,true,true],
        "turns":[
            {"exists":true,"player":[true,false,false,false],
             "stones":[false,true,false],"protected":[false,true,false]},
            {"friendly":[true,false,false]}, {"exists":true}, null
        ],
        "forcedPassOnly":true,
        "scoring":[null,null,{"stones":[true,false,false,false]}]
    });
    let bound = game
        .encoder()
        .configure(&game, opts.as_object().unwrap(), None)
        .unwrap();
    let layout = &bound.contract.layout;
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    {
        // Territory follows all model stone colors. Empty and stones are
        // the entire class set for future occupancy.
        assert_eq!(bound.outputs.ownership.slots(), &[0, 1, 2, 4, 5]);
        assert_eq!(bound.outputs.occupancy.slots(), &[0, 1, 2]);
    }
    let first = play(&game, &game.initial().unwrap(), &[3, 10]);
    let second = play(&game, &first, &[6]);
    let x = bound.features(&game, &second, &[]).unwrap();
    let value = |key| x.context[channel(&layout.inputs.global, key)];
    for key in [
        "turn.0",
        "consecutivePasses.0",
        "seatExists.2",
        "colorExists.2",
        "turns.0.exists",
        "turns.0.player.0",
        "turns.0.stones.2",
        "turns.0.protected.2",
        "turns.1.friendly.1",
        "forcedPassOnly",
        "pastAction.1.finish",
    ] {
        assert_eq!(value(key), 1., "{key}");
    }
    for key in [
        "turn.2",
        "seatExists.3",
        "colorExists.3",
        "komi.3",
        "turns.2.exists",
        "scoring.3.stones.0",
        "pastAction.1.stone.3",
    ] {
        assert_eq!(value(key), 0., "{key}");
    }
    assert_eq!(value("komi.2"), 0.2);
    assert!(!layout
        .inputs
        .global
        .iter()
        .any(|name| name == "seatExists.0"));
    let site = &layout.inputs.vertex;
    assert_eq!(x.nodes[channel(site, "stoneOccupancy.empty")], 1.);
    assert_eq!(
        x.nodes[3 * site.len() + channel(site, "pastOccupancy.1.2")],
        1.
    );

    // Local Finish follows two colors. Model Finish follows three.
    // (0,1), (0,2), (1,2) are pairs 0, 1 and 3 of four seats.
    let prediction = Prediction {
        sites: vec![0.; 9],
        extras: vec![1., 2., 3., 4.],
        scores: Some(vec![1., 2., 3., 4.]),
        pairwise_ahead: Some(
            (0..6)
                .flat_map(|i| {
                    let p = i as f32 / 8.;
                    [p, 0., 1. - p]
                })
                .collect(),
        ),
        score_margin_distribution: Some(
            (0..6)
                .flat_map(|i| {
                    let p = i as f32 / 8.;
                    [p, 1. - p]
                })
                .collect(),
        ),
    }
    .checked(&layout.outputs, 9)
    .unwrap();
    let eval = bound.evaluation(prediction, &[9, 10, 11]).unwrap();
    assert_eq!(eval.logits, [1., 2., 4.]);
    let forecast = eval.forecast;
    assert_eq!(
        forecast.pairwise_ahead,
        [0., 0., 1., 0.125, 0., 0.875, 0.375, 0., 0.625]
    );
    let ScoreForecast::Predicted { points, margins } = forecast.scores else {
        panic!()
    };
    assert_eq!(points, [1., 2., 3.]);
    assert_eq!(margins, [0., 1., 0.125, 0.875, 0.375, 0.625]);
}

#[test]
fn rule_masks_are_checked_at_their_full_path() {
    let game = Go::new(config(3)).unwrap();
    for (opts, key) in [
        (json!({"colorExists":[true]}), "colorExists"),
        (json!({"turns":[null,{"player":[true]}]}), "turns[1].player"),
        (json!({"turns":[[false],null]}), "turns[0]"),
        (
            json!({"playerStoneBudget":[[1,1],[1]]}),
            "playerStoneBudget[1]",
        ),
        (
            json!({"capacity":{"seatCount":2,"colorCount":2,"turnCount":usize::MAX}}),
            "global layout",
        ),
    ] {
        let error = game
            .encoder()
            .configure(&game, opts.as_object().unwrap(), None)
            .err()
            .unwrap();
        assert!(error.contains(key), "{error}");
    }
}
