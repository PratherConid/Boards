//! Binary float32 and int64 planes, in the order of the common port schema.
use crate::{
    ai::{
        ports::{Ports, Tensor},
        tensors::{Batch, Features, StaticInputs, Structure},
    },
    Result,
};
use serde::Serialize;

pub(super) fn floats(dest: &mut Vec<u8>, values: &[f32]) {
    dest.extend(values.iter().copied().flat_map(f32::to_le_bytes));
}

pub(super) fn indices(dest: &mut Vec<u8>, values: &[i64]) {
    dest.extend(values.iter().copied().flat_map(i64::to_le_bytes));
}

#[derive(Serialize)]
pub(super) struct Counts {
    pub boards: usize,
    pub vertices: usize,
    pub edges: usize,
    pub actions: usize,
}

impl Counts {
    /// A short payload would leave Python waiting for bytes while Rust waits
    /// for a reply. Check both observations and labels before sending.
    pub fn check(&self, port: &Tensor, bytes: usize) -> Result<()> {
        let rows = match port.axis.as_str() {
            "boards" => self.boards,
            "vertices" => self.vertices,
            "edges" => self.edges,
            "actions" => self.actions,
            _ => return Err(format!("Unknown tensor axis {}", port.axis)),
        };
        let stride = match port.dtype.as_str() {
            "int64" => 8,
            "float32" => 4,
            _ => return Err(format!("Unsupported tensor type {}", port.dtype)),
        };
        let expected = port
            .dims
            .iter()
            .copied()
            .chain([stride])
            .try_fold(rows, usize::checked_mul);
        if expected != Some(bytes) {
            return Err(format!("Incorrect tensor size for {}.", port.name));
        }
        Ok(())
    }
}

pub(super) struct Packed {
    pub counts: Counts,
    data: Batch,
}

impl Packed {
    pub fn new<'a>(inputs: impl Iterator<Item = (&'a StaticInputs, &'a Features)>) -> Result<Self> {
        let (mut boards, mut vertices) = (0, 0);
        let data = Batch::pack(inputs.inspect(|(topology, _)| {
            boards += 1;
            vertices += topology.vertices();
        }))?;
        let edges = match &data.structure {
            Structure::Graph { sources, .. } => sources.len(),
            Structure::Grid { .. } => 0,
        };
        Ok(Self {
            data,
            counts: Counts {
                boards,
                vertices,
                edges,
                actions: 0,
            },
        })
    }

    pub fn inputs(&self, buffer: &mut Vec<u8>, ports: &Ports) -> Result<()> {
        let batch = &self.data;
        use Structure::{Graph, Grid};
        for port in &ports.inputs {
            let start = buffer.len();
            let key = (port.name.as_str(), &batch.structure);
            match key {
                ("nodes", _) => floats(buffer, &batch.nodes),
                ("context", _) => floats(buffer, &batch.context),
                ("slots", Grid { slots, .. }) => indices(buffer, slots),
                ("geometry", Grid { geometry, .. }) => floats(buffer, geometry),
                ("sources", Graph { sources, .. }) => indices(buffer, sources),
                ("targets", Graph { targets, .. }) => indices(buffer, targets),
                ("graph", Graph { graph, .. }) => indices(buffer, graph),
                ("degree", Graph { degree, .. }) => floats(buffer, degree),
                ("sizes", Graph { sizes, .. }) => floats(buffer, sizes),
                _ => return Err(format!("Missing input {}", port.name)),
            }
            self.counts.check(port, buffer.len() - start)?;
        }
        Ok(())
    }
}
