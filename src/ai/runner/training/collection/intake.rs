//! A draw ID determines the game and its random streams. The archive ID
//! follows completion order so a long-running game enters replay as fresh.
use super::{
    assignment::Assignment,
    runner::{self, record::Record, schedule::Pool},
    Game, Records, Result,
};
use std::{
    collections::BTreeSet,
    fs::File,
    io::{BufRead, BufReader},
    io::{Seek, SeekFrom},
};

pub(super) struct Intake<'a> {
    assignment: &'a Assignment,
    seed: u64,
    first_game: usize,
    pub games: Vec<Game>,
    pub seen: BTreeSet<usize>,
}

impl<'a> Intake<'a> {
    pub fn new(assignment: &'a Assignment, seed: u64, first_game: usize) -> Self {
        Self {
            assignment,
            seed,
            first_game,
            games: vec![],
            seen: BTreeSet::new(),
        }
    }

    pub fn accept(&mut self, records: &mut Records, r: Record, raw: &[u8]) -> Result<&Game> {
        let contract = &records.model.contract;
        if r.run != self.assignment.run || r.split != "train" || r.seed.value() != self.seed {
            return Err(format!("Wrong scheduled task {}.", r.index).into());
        }
        if !matches!(&r.plan, runner::plan::SearchPlan::SelfPlay(p) if self.assignment.plan_for(r.index) == Some(p))
            || r.encoder.as_deref() != Some(&contract.encoder)
            || r.encoder_options != contract.encoder_options
        {
            return Err(format!("Task {} changed search plan or learner.", r.index).into());
        }
        if !self.seen.insert(r.index) {
            return Err(format!("Duplicate scheduled game {}.", r.index).into());
        }
        let id = self
            .first_game
            .checked_add(self.games.len())
            .ok_or("Game index overflow.")?;
        let game = records.verify(id, r, raw, Some(&self.assignment.teacher), None)?;
        self.games.push(game);
        Ok(self.games.last().unwrap())
    }

    pub fn recover(
        &mut self,
        records: &mut Records,
        file: &mut File,
        pool: &Pool,
    ) -> Result<Vec<usize>> {
        let mut stream = BufReader::new(&mut *file);
        let mut complete = 0;
        let mut raw = vec![];
        let mut indices = vec![];
        loop {
            raw.clear();
            if stream.read_until(b'\n', &mut raw)? == 0 {
                break;
            }
            if !raw.ends_with(b"\n") {
                break;
            }
            let r: Record = serde_json::from_slice(&raw)?;
            runner::regenerate::check(pool, &r)?;
            indices.push(self.accept(records, r, &raw)?.key.2);
            complete += raw.len() as u64;
        }
        // Only a newline publishes a game. Drop a torn last line before append.
        file.set_len(complete)?;
        file.seek(SeekFrom::Start(complete))?;
        indices.sort_unstable();
        Ok(indices)
    }
}
