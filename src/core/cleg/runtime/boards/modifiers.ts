import type { BoardConfig, BoardModifier } from '../types.js';
import type { ClegRandom } from '../random.js';
import {
    rectify, truncate, edgeSplit, mergeClose, scaleBoard, nodeInducedSubgraph, edgeInducedSubgraph,
} from './transforms.js';
import { triangleForm, quadForm, quadDiagForm, quadKnightForm, quadBishopForm, genericForm } from './forms.js';
import { genericLocalReplace, globalCentralize } from './replacements.js';
import { selectNode, selectEdge } from '../selectors/evaluate.js';

export function applyModifier(bc: BoardConfig, modifier: BoardModifier, random: ClegRandom): BoardConfig {
    switch (modifier.kind) {
        case 'Rectify': return rectify(bc);
        case 'Truncate': return truncate(bc);
        case 'EdgeSplit': return edgeSplit(bc, modifier.splitN);
        case 'MergeClose': return mergeClose(bc, modifier.dist);
        case 'TriangleForm': return triangleForm(bc, modifier.w, random, modifier.sel);
        case 'QuadForm': return quadForm(bc, modifier.w, random, modifier.sel);
        case 'QuadDiagForm': return quadDiagForm(bc, modifier.w, random, modifier.sel);
        case 'QuadKnightForm': return quadKnightForm(bc, modifier.w, random, modifier.sel);
        case 'QuadBishopForm': return quadBishopForm(bc, modifier.w, random, modifier.sel);
        case 'Form': return genericForm(bc, modifier.w, modifier.sels, random);
        case 'LocalReplace': return genericLocalReplace(bc, modifier.selectors, random);
        case 'GlobalCentralize': return globalCentralize(bc);
        case 'Scale': return scaleBoard(bc, modifier.factor);
        case 'NodeInducedSubgraph': return nodeInducedSubgraph(bc, selectNode(bc.adj, bc.emb.pos, modifier.sel, random));
        case 'EdgeInducedSubgraph': return edgeInducedSubgraph(bc, selectEdge(bc.adj, bc.emb.pos, modifier.sel, random));
    }
}

/** Applies every modifier in `modifiers`, in order, to `bc`. */
export function applyModifiers(bc: BoardConfig, modifiers: BoardModifier[], random: ClegRandom): BoardConfig {
    return modifiers.reduce((current, m) => applyModifier(current, m, random), bc);
}
