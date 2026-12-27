use super::*;
use crate::graph::Vertex;

#[test]
fn translate_before_rounding_and_use_model_strides() {
    let mut grid = GridSpec {
        side_lens: vec![5, 4, 3],
        embed_scale: 2.,
        conn_px: 0,
    };
    let points: &[&[f64]] = &[&[1.25, -3., -2.], &[0., -3.5, -3.], &[0., -2., -3.]];
    let (slots, extent) = grid.slots(points).unwrap();
    assert_eq!(slots, [48, 0, 15]);
    assert_eq!(extent, [4, 4, 3]);
    let shifted: &[&[f64]] = &[&[6., 0.5, 5.], &[4.75, 0., 4.], &[4.75, 1.5, 4.]];
    assert_eq!(grid.slots(shifted).unwrap(), (slots, extent));
    grid.side_lens[2] = 2;
    assert!(grid.slots(points).unwrap_err().contains("axis 2"));
    assert!(grid.slots(&[&[1., 1.]]).unwrap_err().contains("3D"));
    grid.side_lens = vec![usize::MAX, 2];
    assert!(grid.shape().is_err());
}

#[test]
fn holes_can_carry_edges_but_never_vertices() {
    let grid = GridSpec {
        side_lens: vec![3, 2],
        embed_scale: 1.,
        conn_px: 1,
    };
    let vertex = |i| Vertex {
        label: format!("{i}"),
        position: vec![i as f64, i as f64 / 2.],
    };
    let board = Graph::new(vec![vertex(2), vertex(0)], vec![[0, 1]]).unwrap();
    let image = grid.prepare(&board).unwrap();
    assert_eq!(image.slots, [5, 0]);
    assert_eq!(
        image.geometry,
        [1., 1., 0., 0.5, 0., 0., 0., 0., 0., 0.5, 1., 1.]
    );
    for (x, why) in [(0.4, "larger embedScale"), (0., "identical coordinates")] {
        assert!(grid
            .slots(&[&[0., 0.], &[x, 0.]])
            .unwrap_err()
            .contains(why));
    }
}

#[test]
fn mixed_vertex_counts_use_cell_offsets_and_cache_actual_inputs() {
    use crate::ai::tensors::{Batch, Features, Input, Structure, Topology};
    let spec = GridSpec {
        side_lens: vec![4, 2],
        embed_scale: 1.,
        conn_px: 1,
    };
    let input = |xs: &[f64], edges| {
        let vertices = xs
            .iter()
            .enumerate()
            .map(|(i, &x)| Vertex {
                label: i.to_string(),
                position: vec![x, 0.],
            })
            .collect();
        let board = Graph::new(vertices, edges).unwrap();
        Input {
            topology: Topology::new(&board, Some(&spec)).unwrap(),
            features: Features {
                nodes: vec![0.; xs.len()],
                context: vec![1.],
            },
        }
    };
    let a = input(&[2., 0.], vec![[0, 1]]);
    assert_ne!(a, input(&[0., 2.], vec![[0, 1]]));
    assert_ne!(a, input(&[2., 0.], vec![]));
    assert_eq!(a, input(&[5., 3.], vec![[0, 1]]));
    let b = input(&[0., 3., 1.], vec![]);
    let packed = Batch::pack([a.parts(), b.parts()]).unwrap();
    let Structure::Grid {
        slots, geometry, ..
    } = packed.structure
    else {
        panic!()
    };
    assert_eq!(slots, [2, 0, 8, 11, 9]);
    assert_eq!(geometry.len(), 2 * 8 * 2);
    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    assert_eq!(
        a.packed_bytes() + b.packed_bytes(),
        8 * slots.len() + 4 * (packed.nodes.len() + packed.context.len() + geometry.len())
    );
}
