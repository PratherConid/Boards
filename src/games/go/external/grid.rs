//! Recognize the grid from edges. Vertex order only selects orientation.
use super::COLORS;
use crate::go::GoAlgoState;
use crate::{
    graph::{column_label, Graph, Grid, ORTHOGONAL},
    Result,
};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
pub struct GoGrid {
    pub width: usize,
    pub height: usize,
    pub points: Vec<String>,
    pub ownership_index: Vec<usize>,
    pub initial: Vec<(&'static str, String)>,
}

impl GoGrid {
    pub(super) fn new(board: &Graph, setup: &[u64]) -> Result<Self> {
        let (Grid { width, height }, cells) = rectangle(board)
            .ok_or("Expected a rectangular grid with ordinary orthogonal edges.")?;
        if setup.iter().any(|&v| v != 0)
            && GoAlgoState::new(board, setup)
                .without_liberties()
                .next()
                .is_some()
        {
            return Err("Every group of setup stones must have a liberty.".into());
        }
        let mut points = vec![String::new(); cells.len()];
        let mut ownership_index = vec![0; cells.len()];
        for (cell, site) in cells.into_iter().enumerate() {
            let (x, y) = (cell % width, cell / width);
            points[site] = column_label(x, y, b"ABCDEFGHJKLMNOPQRSTUVWXYZ");
            // GTP counts from the bottom. Ownership starts at the top left.
            ownership_index[site] = x + width * (height - 1 - y);
        }
        let initial = setup
            .iter()
            .enumerate()
            .filter(|(_, c)| **c != 0)
            .map(|(i, &c)| (COLORS[c as usize - 1], points[i].clone()))
            .collect();
        Ok(Self {
            width,
            height,
            points,
            ownership_index,
            initial,
        })
    }
}

fn distances(board: &Graph, start: usize) -> Option<Vec<usize>> {
    let mut queue = vec![start];
    let mut distance = vec![usize::MAX; board.len()];
    distance[start] = 0;
    for i in 0..board.len() {
        let site = *queue.get(i)?;
        for next in &board.neighbors[site] {
            let next = next.index();
            if distance[next] == usize::MAX {
                distance[next] = distance[site] + 1;
                queue.push(next);
            }
        }
    }
    Some(distance)
}

/// Distances from adjacent corners give a candidate coordinate for each site.
/// Verify every edge and degree, including on boards with permuted vertex IDs.
fn rectangle(board: &Graph) -> Option<(Grid, Vec<usize>)> {
    let corners: Vec<_> = board
        .neighbors
        .iter()
        .enumerate()
        .filter_map(|(i, n)| (n.len() == 2).then_some(i))
        .collect();
    if corners.len() != 4 {
        return None;
    }
    let a = distances(board, corners[0])?;
    let diameter = corners.iter().map(|&i| a[i]).max()?;
    let right = *corners.iter().find(|&&i| a[i] > 0 && a[i] < diameter)?;
    let b = distances(board, right)?;
    let width = a[right] + 1;
    let height = board.len() / width;
    if height < 2 || width * height != board.len() {
        return None;
    }
    let grid = Grid { width, height };
    let mut cells = vec![usize::MAX; board.len()];
    for i in 0..board.len() {
        let twice = (a[i] + a[right]).checked_sub(b[i])?;
        let x = twice / 2;
        let y = a[i].checked_sub(x)?;
        if twice % 2 != 0 || x >= width || y >= height {
            return None;
        }
        let cell = &mut cells[x + y * width];
        if *cell != usize::MAX {
            return None;
        }
        *cell = i;
    }
    for (cell, &site) in cells.iter().enumerate() {
        let actual = &board.neighbors[site];
        let expected = ORTHOGONAL.iter().filter_map(|&d| grid.step(cell, d));
        if actual.len() != expected.clone().count()
            || !expected
                .into_iter()
                .all(|neighbor| actual.contains(&cells[neighbor].into()))
        {
            return None;
        }
    }
    Some((grid, cells))
}
