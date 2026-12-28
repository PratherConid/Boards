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
    let limits = Limits {
        capacity: 4,
        batch_size: 3,
        batch_bytes: 2 * input(2).packed_bytes(),
    };
    let queue = Queue::new(limits);
    let mut replies = [2, 2, 3, 1].map(|size| queue.submit(input(size)).unwrap());
    assert!(queue.submit(input(5)).is_err());
    for slots in [[0, 1], [2, 3]] {
        let batch = queue.gather().unwrap();
        assert_eq!(batch.inputs.len(), slots.len());
        assert_eq!(batch.bytes, queue.limits.batch_bytes);
        drop(batch);
        for slot in slots {
            assert!(replies[slot].try_recv().is_err());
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
                pairwise_ahead: None,
                score_margin_distribution: None,
                scores: None,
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
    let a = pool.queue.submit(input(1)).unwrap();
    let first = starts.recv_timeout(TIMEOUT).unwrap();
    let b = pool.queue.submit(input(2)).unwrap();
    let second = starts.recv_timeout(TIMEOUT).unwrap();
    assert_ne!(first, second);
    for (size, worker, reply) in [(2, second, b), (1, first, a)] {
        release[worker].send(()).unwrap();
        let result = futures::executor::block_on(reply).unwrap().unwrap();
        assert_eq!(result.sites.len(), size);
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
    let replies = [1, 1].map(|size| pool.queue.submit(input(size)).unwrap());
    release.send(()).unwrap();
    for reply in replies {
        assert!(!matches!(futures::executor::block_on(reply), Ok(Ok(_))));
    }
    assert!(pool.queue.submit(input(1)).is_err());
    assert_eq!(pool.finish().err().unwrap(), "Backend failed");
}
