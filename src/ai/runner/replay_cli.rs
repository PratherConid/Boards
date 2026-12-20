//! Streaming JSON Lines interface for verification, feature extraction and review.
use super::{
    encoding::EncoderArgs,
    record::Record,
    replay::{Output, Replay},
    Contract,
};
use crate::Result;
use serde_json::Value;
use std::{
    collections::HashSet,
    io::{self, BufRead, Write},
};

pub fn run(mut args: impl Iterator<Item = String>) -> Result<()> {
    let mut features = false;
    let mut encoder = EncoderArgs::default();
    let mut recipes = None;
    let mut learner = None;
    let mut teacher = None;
    let mut extract = None;
    let mut input: Box<dyn BufRead> = Box::new(io::stdin().lock());
    while let Some(key) = args.next() {
        match key.as_str() {
            "--teacher" => {
                let request = args.next().ok_or("Missing expected teacher.")?;
                teacher = Some(
                    serde_json::from_str(&request).map_err(|e| format!("Invalid teacher: {e}"))?,
                );
            }
            "--features" => features = true,
            "--learner" => {
                let path = args.next().ok_or("Missing run manifest.")?;
                let data = std::fs::read(&path).map_err(|e| format!("Cannot open {path}: {e}"))?;
                let mut run: Value = serde_json::from_slice(&data).map_err(|e| e.to_string())?;
                learner = Some(Contract::read(run["spec"].take())?);
            }
            "--input" => {
                let path = args.next().ok_or("Missing dataset file.")?;
                let file =
                    std::fs::File::open(&path).map_err(|e| format!("Cannot open {path}: {e}"))?;
                input = Box::new(io::BufReader::new(file));
            }
            "--extract" => {
                let id = args
                    .next()
                    .ok_or("Missing game index.")?
                    .parse::<usize>()
                    .map_err(|_| "Invalid game index.")?;
                extract = Some((id, args.next().ok_or("Missing destination file.")?));
            }
            "--audit" => {
                let path = args.next().ok_or("Missing audit recipe.")?;
                recipes = Some(super::schedule::Pool::read(&path)?);
            }
            "--encoder" | "--encoder-options" | "--past-occu" | "--n-bound" => {
                let value = args
                    .next()
                    .ok_or_else(|| format!("Missing value for {key}."))?;
                encoder.set(&key, value)?;
            }
            _ => return Err(format!("Unknown replay argument {key}.")),
        }
    }
    if features && extract.is_some() {
        return Err("Choose --features or --extract.".into());
    }
    if learner.is_some() && encoder.specified() {
        return Err("Choose --learner or explicit encoder settings.".into());
    }
    let output = if features {
        Output::Features
    } else if extract.is_some() {
        Output::Snapshot
    } else {
        Output::Summary
    };
    let mut snapshot = None;
    let mut seen = HashSet::new();
    let mut writer = io::BufWriter::new(io::stdout().lock());
    for line in input.lines() {
        let game: Record = serde_json::from_str(&line.map_err(|e| e.to_string())?)
            .map_err(|e| format!("Invalid training record: {e}"))?;
        if !seen.insert((game.run.clone(), game.split.clone(), game.index)) {
            return Err(format!("Duplicate task {}.", game.index));
        }
        if let Some((index, _)) = &extract {
            if *index != game.index {
                continue;
            }
            if snapshot.is_some() {
                return Err("Ambiguous game index.".into());
            }
        }
        if let Some(pool) = &recipes {
            super::regenerate::check(pool, &game)
                .map_err(|e| format!("Recipe audit of task {}: {e}", game.index))?;
        }
        let summary = Replay {
            record: &game,
            output,
            learner: learner.as_ref(),
            teacher: teacher.as_ref(),
            encoder: &encoder,
        }
        .validate()?;
        if extract.is_some() {
            snapshot = Some(summary);
        } else {
            writeln!(writer, "{summary}").map_err(|e| e.to_string())?;
        }
    }
    if seen.is_empty() {
        return Err("No training records.".into());
    }
    if let Some((index, path)) = extract {
        let saved = snapshot.ok_or_else(|| format!("No game at index {index}."))?;
        let mut file = super::create_records(path.as_ref())?;
        serde_json::to_writer_pretty(&mut file, &saved).map_err(|e| e.to_string())?;
        file.flush().map_err(|e| e.to_string())?;
    }
    writer.flush().map_err(|e| e.to_string())
}
