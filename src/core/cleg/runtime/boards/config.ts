import { Embedding, type BoardConfig, assert } from '../types.js';
import { checkBoardSize } from '../limits.js';
import { zeroAdj } from '../topology.js';
import type { EmbeddedGraph } from '../../../board.js';

export function make(posOrEmb: number[][] | Embedding, adj: Uint8Array[]): BoardConfig {
    const emb = Array.isArray(posOrEmb) ? new Embedding(2, posOrEmb) : posOrEmb;
    const N = emb.pos.length;
    assert(adj.length === N && (N === 0 || adj[0].length === N), 'adj dimensions must match pos length');
    for (let i = 0; i < N; i++)
        for (let j = 0; j < N; j++)
            assert(adj[i][j] === adj[j][i], `adj must be symmetric: [${i}][${j}]`);
    const adlist = adj.map(row => {
        const neighbors: number[] = [];
        for (let j = 0; j < row.length; j++) if (row[j]) neighbors.push(j);
        return neighbors;
    });
    return { emb, adj, adlist, N };
}

export function fromNeighbors(emb: Embedding, adlist: number[][]): BoardConfig {
    const N = adlist.length;
    checkBoardSize(N);
    let adjacency: Uint8Array[] | undefined;
    return { emb, adlist, N, get adj() {
        if (!adjacency) {
            adjacency = zeroAdj(N);
            for (const [id, neighbors] of adlist.entries()) {
                for (const other of neighbors) adjacency[id][other] = 1;
            }
        }
        return adjacency;
    } };
}

export function fromGrid({ vertices, edges }: EmbeddedGraph): BoardConfig {
    const neighbors: number[][] = vertices.map(() => []);
    for (const [a, b] of edges) { neighbors[a].push(b); neighbors[b].push(a); }
    return fromNeighbors(new Embedding(2, vertices.map(vertex => [...vertex.position])),
        neighbors.map(row => row.sort((a, b) => a - b)));
}
