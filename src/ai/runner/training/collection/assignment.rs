//! An iteration owns a completion target and a teacher. A game keeps its
//! original draw index and visit plan even when it spans several iterations.
use super::{files, Iteration, Result, Run, SearchPlan, Teacher};
use crate::ai::runner::{lineup::Selection, plan::SelfPlay, training::settings::TeacherPolicy};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize)]
struct Continuing {
    plan: SelfPlay,
    indices: BTreeSet<usize>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Assignment {
    pub run: String,
    iteration: usize,
    pub start_index: usize,
    pub games: usize,
    pub plan: SelfPlay,
    pub teacher: Selection,
    teacher_policy: TeacherPolicy,
    teacher_iteration: usize,
    teacher_age: usize,
    continuing: Vec<Continuing>,
}

impl Assignment {
    pub fn open(
        run: &Run,
        work: &Iteration,
        start: usize,
        teacher: &Teacher,
        parked: &BTreeMap<usize, SearchPlan>,
    ) -> Result<Self> {
        let path = work.assignment();
        if path.try_exists()? {
            let record: Self = files::read(&path)?;
            if record.run != run.id
                || record.iteration != work.number
                || record.start_index != start
                || record.games == 0
                || record.teacher_iteration != teacher.iteration
                || record.teacher.id != teacher.binding.id
                || record.teacher.model != teacher.binding.model
                || record.teacher.encoder != teacher.binding.encoder
            {
                return Err(
                    "Interrupted collection does not match the next tasks and teacher.".into(),
                );
            }
            record.plan.validate()?;
            return Ok(record);
        }
        let search = &run.settings.search;
        let mut continuing: Vec<Continuing> = Vec::new();
        // Normally every game has the same plan. An interrupted round may
        // still be finishing its saved plan after a CLI budget override.
        for (&index, plan) in parked {
            let SearchPlan::SelfPlay(plan) = plan else {
                return Err("A paired match cannot span training rounds.".into());
            };
            if let Some(group) = continuing.iter_mut().find(|g| &g.plan == plan) {
                group.indices.insert(index);
            } else {
                continuing.push(Continuing {
                    plan: plan.clone(),
                    indices: [index].into(),
                });
            }
        }
        let assignment = Self {
            run: run.id.clone(),
            iteration: work.number,
            start_index: start,
            games: search.games,
            plan: search.plan.clone(),
            teacher: teacher.binding.clone(),
            teacher_policy: search.teacher_policy,
            teacher_iteration: teacher.iteration,
            teacher_age: work.number - 1 - teacher.iteration,
            continuing,
        };
        files::save(&path, &assignment)?;
        Ok(assignment)
    }

    pub fn plan_for(&self, index: usize) -> Option<&SelfPlay> {
        if index >= self.start_index {
            Some(&self.plan)
        } else {
            self.continuing
                .iter()
                .find(|g| g.indices.contains(&index))
                .map(|g| &g.plan)
        }
    }
}
