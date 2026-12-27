//! A KataGo network is a player with its own search. Only the command line
//! can launch the program. A trajectory contains no executable instructions.
mod wire;

use super::external::{kata_area_rules, ExternalScoring, GoGrid, StandardGo, COLORS};
use crate::{
    ai::{
        connection::Connection,
        process,
        runner::external::{self, Limit, Reply, Turn},
    },
    event::RuleEvent,
    game::GameMetadata,
    moves::Selection,
    Result,
};
use futures::{executor::block_on, future::LocalBoxFuture};
use serde_json::{json, Value};
use std::{
    num::NonZeroU64,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use wire::{Analysis, Expected};

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Launch {
    pub executable: PathBuf,
    pub model: PathBuf,
    pub gpu: Option<usize>,
}

pub(crate) struct Engine {
    connection: Connection<Analysis>,
    model: String,
}

pub(crate) fn validate(game: &str, budget: Limit) -> Result<()> {
    if game != "go" {
        return Err("KataGo analysis requires a Go game.".into());
    }
    // KataGo expands only the root on its first visit. Analysis reports
    // ranked moves only for visited children.
    if matches!(budget, Limit::Visits(0..=1)) {
        return Err("KataGo analysis needs at least two visits to rank a move.".into());
    }
    Ok(())
}

impl Launch {
    pub fn start(
        &self,
        root: &Path,
        budget: Limit,
        games: usize,
        batch: usize,
        timeout: Option<NonZeroU64>,
    ) -> Result<Engine> {
        let model = self.model.to_str().ok_or("Non-UTF-8 KataGo model path.")?;
        let path = self
            .model
            .canonicalize()
            .map_err(|e| format!("Cannot open KataGo model {model}: {e}"))?;
        let mut overrides = vec![
            format!("numAnalysisThreads={games}"),
            format!("nnMaxBatchSize={batch}"),
        ];
        let mut deadline = Duration::from_secs(120);
        match budget {
            Limit::Visits(n) => overrides.push(format!("maxVisits={n}")),
            Limit::TimeMs(ms) => {
                let time = Duration::from_millis(ms);
                deadline += time;
                overrides.push(format!("maxTime={}", time.as_secs_f64()));
            }
        }
        if let Some(gpu) = self.gpu {
            overrides.push(format!("cudaDeviceToUse={gpu}"));
        }
        // Resolve paths before changing the child's working directory. Keep
        // bare executable names available for PATH lookup.
        let executable = if self.executable.components().count() > 1 {
            self.executable
                .canonicalize()
                .map_err(|e| format!("Cannot open KataGo executable: {e}"))?
        } else {
            self.executable.clone()
        };
        let child = process::spawn(
            Command::new(executable)
                .current_dir(root)
                .args([
                    "analysis",
                    "-config",
                    "training/katago-analysis.cfg",
                    "-model",
                ])
                .arg(path)
                .arg("-override-config")
                .arg(overrides.join(",")),
        )?;
        let connection = Connection::start(
            child,
            timeout.map_or(deadline, |ms| Duration::from_millis(ms.get())),
        );
        block_on(connection.request(json!({"action":"query_models"}), Expected::Loaded))?;
        Ok(Engine {
            connection,
            model: model.to_owned(),
        })
    }
}

struct Player<'a> {
    engine: &'a Engine,
    grid: GoGrid,
    setup: Value,
}

impl external::Engine for Engine {
    fn protocol(&self) -> &'static str {
        "katago-analysis"
    }
    fn model(&self) -> &str {
        &self.model
    }

    fn finish(self: Box<Self>) -> Result<()> {
        self.connection.finish()
    }

    fn bind(&self, metadata: GameMetadata<'_>) -> Result<Box<dyn external::Player + '_>> {
        let GameMetadata::Go(go) = metadata else {
            return Err("KataGo analysis requires Go.".into());
        };
        let (grid, setup) = setup(go.standard?)?;
        Ok(Box::new(Player {
            engine: self,
            grid,
            setup,
        }))
    }
}

fn setup(game: StandardGo) -> Result<(GoGrid, Value)> {
    let grid = game.grid?;
    if grid.width != grid.height {
        return Err("KataGo benchmarks require a square board.".into());
    }
    if game.scoring != ExternalScoring::Area || game.suicide {
        // KataGo's suicide switch covers only multi-stone captures.
        return Err("Use area scoring with suicide disabled for KataGo matches.".into());
    }
    if game.komi.abs() > 400. || (game.komi * 2.).fract() != 0. {
        return Err("KataGo needs a komi difference in half-points from -400 to 400.".into());
    }
    let query = json!({
        "boardXSize":grid.width, "boardYSize":grid.height, "komi":game.komi,
        "initialPlayer":game.first, "initialStones":grid.initial,
        "rules": kata_area_rules(game.ko)
    });
    Ok((grid, query))
}

impl external::Player for Player<'_> {
    fn choose<'a>(&'a self, turn: Turn<'a>) -> LocalBoxFuture<'a, Result<Reply>> {
        Box::pin(async move {
            // Include the entire branch, including the opening, for superko.
            let mut moves = Vec::with_capacity(turn.history.len());
            for event in turn.history {
                let RuleEvent::Move { actor, r#move, .. } = event else {
                    return Err("Cannot replay this Go event in KataGo.".into());
                };
                let point = match r#move.fields.get("at") {
                    Some(Selection::Vertex { id }) => self.grid.points[id.index()].as_str(),
                    None if r#move.fields.is_empty() => "pass",
                    _ => return Err("Unexpected Go move.".into()),
                };
                moves.push((COLORS[actor.index()], point));
            }
            let expected = Expected::Move {
                turn: moves.len(),
                color: COLORS[turn.actor.index()],
            };
            let mut query = self.setup.clone();
            query["moves"] = json!(moves);
            let played = self
                .engine
                .connection
                .request(query, expected)
                .await?
                .ok_or("Missing KataGo move.")?;
            let selections = if played.point.eq_ignore_ascii_case("pass") {
                vec![]
            } else {
                let site = self
                    .grid
                    .points
                    .iter()
                    .position(|p| *p == played.point)
                    .ok_or_else(|| format!("Invalid KataGo coordinate: {}", played.point))?;
                vec![site]
            };
            Ok(Reply {
                selections,
                visits: played.visits,
            })
        })
    }
}

#[test]
fn benchmark_checks_the_resolved_grid_and_preserves_the_opening() -> Result<()> {
    use super::{tests::rules, Go};
    let inspect = |config| setup(Go::new(config)?.standard()?);
    let rectangle = rules(6, &[[0, 1], [0, 2], [1, 3], [2, 3], [2, 4], [3, 5], [4, 5]]);
    assert!(matches!(inspect(rectangle), Err(e) if e.contains("square")));

    let mut square = rules(4, &[[0, 1], [0, 2], [1, 3], [2, 3]]);
    square["setup"] = json!([2, 0, 0, 1]);
    square["turns"].as_array_mut().unwrap().reverse();
    square["komi"] = json!([1, 6.5]);
    let (_, query) = inspect(square)?;
    assert_eq!(query["initialStones"], json!([["W", "A1"], ["B", "B2"]]));
    assert_eq!(query["initialPlayer"], "W");
    assert_eq!(query["komi"], 5.5);
    assert_eq!(query["rules"]["ko"], "POSITIONAL");
    Ok(())
}
