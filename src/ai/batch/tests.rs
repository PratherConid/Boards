use super::*;
use crate::ai::tensors::{Features, StaticInputs, Topology};
use std::{sync::mpsc::sync_channel, time::Duration};

const TIMEOUT: Duration = Duration::from_secs(5);

fn input(n: usize) -> Arc<Input> {
    Arc::new(Input {
        features: Features {
            nodes: vec![0.; n],
            context: vec![],
        },
        topology: Topology::prepare(StaticInputs::Graph {
            sources: vec![],
            targets: vec![],
            degree: vec![0; n],
        }),
    })
}

#[test]
fn fifo_keeps_duplicates_and_the_first_input_that_did_not_fit() {
    let (answer, replies) = sync_channel(4);
    let limits = Limits {
        capacity: 4,
        batch_size: 3,
        batch_bytes: 2 * input(2).packed_bytes(),
    };
    let queue = Queue::new(limits);
    for (slot, size) in [2, 2, 3, 1].into_iter().enumerate() {
        queue.submit(slot, input(size), &answer).unwrap();
    }
    assert!(queue.submit(4, input(5), &answer).is_err());
    for slots in [[0, 1], [2, 3]] {
        let batch = queue.gather().unwrap();
        assert_eq!(batch.inputs.len(), slots.len());
        assert_eq!(batch.bytes, queue.limits.batch_bytes);
        drop(batch);
        for slot in slots {
            let (dest, status) = replies.try_recv().unwrap();
            assert_eq!(dest, slot);
            assert_eq!(status.unwrap_err(), "Inference worker stopped.");
        }
    }
}

#[test]
fn independent_workers_can_reply_out_of_order_to_the_same_search_thread() {
    let (entered, starts) = sync_channel(2);
    let mut release = Vec::new();
    let workers = (0..2).map(|i| {
        let (tx, rx) = sync_channel(1);
        release.push(tx);
        let entered = entered.clone();
        (format!("cuda:{i}"), move |inputs: &[Arc<Input>]| {
            entered.send(i).unwrap();
            rx.recv_timeout(TIMEOUT).unwrap();
            Ok(vec![Arc::new(Prediction {
                sites: vec![0.; inputs[0].vertices()],
                extras: vec![],
                pairwise_ahead: vec![],
                utilities: vec![],
                scores: vec![],
            })])
        })
    });
    let pool = Pool::start(
        Limits {
            capacity: 2,
            batch_size: 2,
            batch_bytes: 1024,
        },
        workers,
    )
    .unwrap();
    let (tx, replies) = sync_channel(2);
    pool.queue.submit(0, input(1), &tx).unwrap();
    let first = starts.recv_timeout(TIMEOUT).unwrap();
    pool.queue.submit(1, input(2), &tx).unwrap();
    let second = starts.recv_timeout(TIMEOUT).unwrap();
    assert_ne!(first, second);
    for (expected, worker) in [(1, second), (0, first)] {
        release[worker].send(()).unwrap();
        let (slot, result) = replies.recv_timeout(TIMEOUT).unwrap();
        assert_eq!(slot, expected);
        assert_eq!(result.unwrap().sites.len(), slot + 1);
    }
    let report = serde_json::to_value(pool.finish().unwrap()).unwrap();
    assert_eq!(report["evaluated"], 2);
    assert_eq!(report["batchSizes"]["1"], 2);
    for i in 0..2 {
        assert_eq!(report["workers"][i]["evaluated"], 1);
        assert_eq!(report["workers"][i]["device"], format!("cuda:{i}"));
    }
}

#[test]
fn failed_batch_wakes_queued_games_and_stops_admission() {
    let (release, gate) = sync_channel(1);
    let fail = move |_: &[Arc<Input>]| {
        gate.recv_timeout(TIMEOUT).unwrap();
        Err("Backend failed".into())
    };
    let limits = Limits {
        capacity: 2,
        batch_size: 1,
        batch_bytes: 1024,
    };
    let pool = Pool::start(limits, [("cpu".into(), fail)]).unwrap();
    let (tx, replies) = sync_channel(2);
    for slot in 0..2 {
        pool.queue.submit(slot, input(1), &tx).unwrap();
    }
    release.send(()).unwrap();
    for expected in 0..2 {
        let (slot, result) = replies.recv_timeout(TIMEOUT).unwrap();
        assert_eq!(slot, expected);
        assert!(result.is_err());
    }
    assert!(pool.queue.submit(0, input(1), &tx).is_err());
    assert_eq!(pool.finish().err().unwrap(), "Backend failed");
}
