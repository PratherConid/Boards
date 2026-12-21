//! Recovery finishes the interrupted collection with its original task
//! range and search plan. New overrides apply to the next collection.
use super::{files, Iteration, Result, Run, Schedule, SearchPlan, Teacher};
use crate::ai::runner::{lineup::Selection, plan::SelfPlay, training::settings::TeacherPolicy};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Assignment {
    run: String,
    iteration: usize,
    start_index: usize,
    games: usize,
    plan: SelfPlay,
    teacher: Selection,
    teacher_policy: TeacherPolicy,
    teacher_iteration: usize,
    teacher_age: usize,
}

impl<'a> Schedule<'a> {
    pub(super) fn open(
        run: &'a Run,
        work: &Iteration,
        start: usize,
        teacher: &'a Teacher,
    ) -> Result<Self> {
        let path = work.folder.join("collection.json");
        let search = &run.settings.search;
        let saved = if path.try_exists()? {
            let record: Assignment = files::read(&path)?;
            if record.run != run.id
                || record.iteration != work.number
                || record.start_index != start
                || record.games == 0
                || record.teacher != teacher.binding
            {
                return Err(
                    "Interrupted collection does not match the next tasks and teacher.".into(),
                );
            }
            SearchPlan::SelfPlay(record.plan).validate()?;
            record
        } else {
            let record = Assignment {
                run: run.id.clone(),
                iteration: work.number,
                start_index: start,
                games: if work.number == 1 {
                    search.initial_games
                } else {
                    search.games
                },
                plan: search.plan,
                teacher: teacher.binding.clone(),
                teacher_policy: search.teacher_policy,
                teacher_iteration: teacher.iteration,
                teacher_age: work.number - 1 - teacher.iteration,
            };
            files::save(&path, &record)?;
            record
        };
        Ok(Self {
            run,
            teacher,
            tasks: start
                ..start
                    .checked_add(saved.games)
                    .ok_or("Task index overflow.")?,
            plan: SearchPlan::SelfPlay(saved.plan),
        })
    }
}
