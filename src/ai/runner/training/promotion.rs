//! Promotion is optional and independent of teacher selection. Compare the
//! exact portable artifact using the native paired schedule on CPU.
use super::{
    files,
    run::Run,
    runner::{
        self, evaluate, options::Tasks, plan::Limit, runtime::Runtime, service::PlayerSpec, Options,
    },
    store::{Candidate, Iteration, Store},
    Result,
};
use serde_json::{json, Value};
use std::fs;

struct Opponent<'a> {
    label: &'a str,
    player: PlayerSpec,
    digest: Option<&'a str>,
    threshold: f64,
}

pub fn compare(
    runtime: &Runtime,
    run: &Run,
    store: &Store,
    work: &Iteration,
    incumbent: Option<&Candidate>,
) -> Result<bool> {
    let cfg = &run.settings;
    let summary = work.folder.join("matches.json");
    let Some(gate) = &cfg.evaluation else {
        files::save(&summary, &json!([]))?;
        return Ok(false);
    };
    let seed = if gate.reuse_openings {
        cfg.seed
    } else {
        cfg.seed.wrapping_add((work.number - 1) as u64)
    };
    let mut opponents = gate
        .opponents
        .iter()
        .map(|(label, &threshold)| Opponent {
            label,
            player: PlayerSpec::parse(label),
            digest: run.opponent_bindings[label].as_deref(),
            threshold,
        })
        .collect::<Vec<_>>();
    if let Some(model) = incumbent {
        let path = store.candidate(model, true)?;
        opponents.push(Opponent {
            label: "incumbent",
            player: PlayerSpec::checkpoint(path),
            digest: Some(&model.onnx),
            threshold: gate.incumbent,
        });
    }
    let candidate = work.folder.join("candidate.onnx");
    let digest = files::hash(&candidate)?;
    let mut results = vec![];
    let mut promoted = true;
    let stage = tempfile::tempdir_in(&work.folder)?;
    for plan in gate.plans() {
        let (key, amount) = match plan.limit(true)? {
            Limit::Visits(n) => ("visits", u64::from(n)),
            Limit::TimeMs(ms) => ("ms", ms),
        };
        for (i, opponent) in opponents.iter().enumerate() {
            let name = format!("match-{key}-{i}.jsonl");
            let path = stage.path().join(&name);
            let stats = runner::generate(Options {
                runtime: Runtime {
                    device: "cpu".into(),
                    ..runtime.clone()
                },
                pool: runner::schedule::Pool::new(gate.sources(&cfg.sources)?)?,
                run: run.id.clone(),
                split: "match".into(),
                branch: None,
                tasks: Tasks::Range(0..gate.pairs * 2),
                max_events: cfg.search.max_events,
                plan,
                utility: cfg.utility.clone(),
                seed,
                model: PlayerSpec::checkpoint(candidate.clone()),
                against: Some(opponent.player.clone()),
                output: Some(path.clone()),
                encoder: Default::default(),
                grid: None,
            })?;
            let scores = evaluate::report(&path, Some([Some(&digest), opponent.digest]))?;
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
            println!("{} at {amount} {key}   {status}", opponent.label);
            results.push(json!({"opponent":opponent.label,"budget":{(key):amount},"threshold":opponent.threshold,
                "passed":passed,"adjustedScore":lower,"scores":scores,"runtime":stats,
                "path":name,"records":files::hash(&path)?,"seed":seed}));
            fs::rename(path, work.folder.join(name))?;
        }
    }
    files::save(&summary, &Value::Array(results))?;
    Ok(promoted)
}
