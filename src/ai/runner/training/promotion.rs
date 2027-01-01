//! Promotion is optional and independent of teacher selection. Compare the
//! exact portable artifact using the native paired schedule on CPU.
use super::{
    checkpoint, files,
    logging::Log,
    runner::{
        self, evaluate,
        options::{Output, Tasks},
        plan::Limit,
        runtime::Runtime,
        service::PlayerSpec,
        Options,
    },
    settings::Evaluation,
    store::Iteration,
    Result,
};
use serde_json::{json, Value};
use std::fs;

struct Opponent<'a> {
    label: &'a str,
    player: PlayerSpec,
    threshold: f64,
}

impl super::Play<'_> {
    pub(super) fn compare(
        &self,
        gate: &Evaluation,
        work: &Iteration,
        incumbent: Option<usize>,
        log: Log,
    ) -> Result<(bool, Vec<Value>)> {
        let cfg = &self.run.settings;
        let folder = files::directory(&self.store.root.join("matches"))?;
        let seed = if gate.reuse_openings {
            cfg.seed
        } else {
            cfg.seed.wrapping_add((work.number - 1) as u64)
        };
        let mut opponents = gate
            .opponents
            .iter()
            .map(|(label, opponent)| Opponent {
                label,
                player: PlayerSpec::parse(label, opponent.search.clone()),
                threshold: opponent.threshold,
            })
            .collect::<Vec<_>>();
        if incumbent.is_some() {
            opponents.push(Opponent {
                label: "incumbent",
                player: PlayerSpec::checkpoint(
                    &self.store.root,
                    checkpoint::OPPONENT.into(),
                    gate.incumbent.search.clone().unwrap_or_default(),
                ),
                threshold: gate.incumbent.threshold,
            });
        }
        let candidate = PlayerSpec::checkpoint(
            &self.store.root,
            checkpoint::staged(work.number, "model.onnx"),
            gate.candidate.clone(),
        );
        let mut results = vec![];
        let mut promoted = true;
        let stage = tempfile::tempdir_in(&folder)?;
        for plan in gate.plans() {
            let (key, amount) = match plan.match_limit()? {
                Limit::Visits(n) => ("visits", u64::from(n)),
                Limit::TimeMs(ms) => ("ms", ms),
            };
            for (i, opponent) in opponents.iter().enumerate() {
                log.line(format_args!(
                    "Match   opponent={}   pairs={}   {key}={amount}",
                    opponent.label, gate.pairs
                ));
                let name = format!("{:06}-{key}-{i}.jsonl", work.number);
                let path = stage.path().join(&name);
                let stats = runner::generate(Options {
                    runtime: Runtime {
                        device: "cpu".into(),
                        selfplay_gpus: vec![],
                        ..self.runtime.clone()
                    },
                    pool: self.pool.clone(),
                    run: self.run.id.clone(),
                    split: "match".into(),
                    branch: None,
                    tasks: Tasks::Range(0..gate.pairs * 2),
                    max_events: cfg.search.max_events,
                    plan: plan.clone(),
                    utility: cfg.utility.clone(),
                    seed,
                    model: candidate.clone(),
                    against: Some(opponent.player.clone()),
                    output: Some(Output::New(path.clone())),
                    record_scores: false,
                    encoder: Default::default(),
                    grid: None,
                })?;
                let scores = evaluate::report(&path)?;
                if scores.sources.len() != gate.pairs_by_source.len()
                    || gate
                        .pairs_by_source
                        .iter()
                        .enumerate()
                        .any(|(i, n)| scores.sources.get(&i).map(|s| s.scheduled_pairs) != Some(*n))
                {
                    return Err("Match schedule did not cover the requested sources.".into());
                }
                let overall = &scores.overall.scores;
                let lower = overall
                    .score
                    .filter(|_| overall.excluded_pairs == 0)
                    .map(|s| s - gate.confidence_penalty * overall.paired_se.unwrap_or(0.));
                let passed = lower.is_some_and(|s| s >= opponent.threshold);
                promoted &= passed;
                let status = if lower.is_some() {
                    format!("score {:.3}   passed {passed}", overall.score.unwrap())
                } else {
                    format!("inconclusive, {} excluded pairs", overall.excluded_pairs)
                };
                log.line(format_args!(
                    "{} at {amount} {key}   {status}",
                    opponent.label
                ));
                log.inference(&stats);
                results.push(json!({"opponent":opponent.label,"budget":{(key):amount},"threshold":opponent.threshold,
                "passed":passed,"adjustedScore":lower,"scores":scores,"runtime":stats,
                "path":name,"seed":seed}));
                fs::rename(path, folder.join(name))?;
            }
        }
        Ok((promoted, results))
    }
}
