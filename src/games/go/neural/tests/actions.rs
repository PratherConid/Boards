use super::*;
use crate::go::tests::{board, play};

#[test]
fn history_counts_every_action_and_only_the_consumed_draft() {
    let game = Go::new(config(3)).unwrap();
    let mut opts = options(1);
    opts.insert("pastAction".into(), json!(5));
    let codec = game.encoder().configure(&game, &opts, None).unwrap();
    let layout = &codec.contract.layout;
    let stride = layout.inputs.vertex.len();
    let first = channel(&layout.inputs.vertex, "pastAction.1");
    let extras = channel(&layout.inputs.global, "pastAction.1.stone.1");
    assert_eq!(
        first,
        channel(&layout.inputs.vertex, "pastOccupancy.1.empty") + 1
    );
    assert_eq!(stride, first + 5);
    assert_eq!(layout.inputs.global.len(), extras + 5 * 3);
    assert_eq!(layout.inputs.global[extras + 2], "pastAction.1.finish");

    // Read each lag back in policy order: sites 0..9, colors 9 and 10, Finish 11.
    let check = |p, draft: &[usize], newest_first: &[usize]| {
        let x = codec.features(&game, p, draft).unwrap();
        for k in 0..5 {
            let sites = x.nodes.chunks_exact(stride).map(|row| row[first + k]);
            let offset = extras + 3 * k;
            let slots = sites.chain(x.context[offset..offset + 3].iter().copied());
            for (id, value) in slots.enumerate() {
                assert_eq!(value, (newest_first.get(k) == Some(&id)) as u8 as f32);
            }
        }
    };
    let start = game.initial().unwrap();
    check(&start, &[], &[]);
    check(&start, &[3], &[3]);
    let placed = play(&game, &start, &[3, 10]);
    check(&placed, &[], &[11, 10, 3]);
    let passed = play(&game, &placed, &[]);
    check(&passed, &[2], &[2, 11, 11, 10, 3]);
    check(&passed, &[], &[11, 11, 10, 3]);
    let other = play(&game, &placed, &[6]);
    check(&other, &[4], &[4, 11, 6, 11, 10]);
}

#[test]
fn self_capture_preserves_the_action_even_when_the_board_is_unchanged() {
    let mut rules = config(3);
    rules["board"] = board(2, &[]);
    rules["allowSuicide"] = json!(true);
    rules["turns"][0]["stones"] = json!([1]);
    let game = Go::new(rules).unwrap();
    let opts = [("pastAction".into(), json!(2))].into_iter().collect();
    let codec = game.encoder().configure(&game, &opts, None).unwrap();
    let channels = &codec.contract.layout.inputs.vertex;
    let previous = channel(channels, "pastAction.2");
    let start = game.initial().unwrap();
    for site in [0, 1] {
        let next = play(&game, &start, &[site]);
        assert_eq!(start.state.world.cells(), next.state.world.cells());
        let x = codec.features(&game, &next, &[]).unwrap();
        assert_eq!(x.nodes[site * channels.len() + previous], 1.);
        assert_eq!(x.nodes[(1 - site) * channels.len() + previous], 0.);
    }
}
