"""Neural operations and their use in a small native training run."""

import copy
import json
from math import log

from runtime import ROOT, bootstrap, inside
from test_support import RunnerCase, heads, lines, load, metrics, save, small_go, trajectory, weighted_choice
from test_transport import check_transport, replay_inputs

bootstrap()

import torch

from architectures import create_model, resolve
from batches import Batch, LossConfig
from convolution import Residual, pooling_indices
from grid_transform import transform_grid
from networks import GraphNetwork
from optimizer import create_optimizer
from policy import Policies, Policy
from pooling import GridPool
from portable import probe, sample
from ports import input_names, output_names


class Training(RunnerCase):
    def test_adamw_separates_weights_and_biases(self):
        model = torch.nn.Sequential(torch.nn.Conv2d(1, 2, 3), torch.nn.LayerNorm(2), torch.nn.Linear(2, 1))
        optimizer = create_optimizer(model, "adamw", learning_rate=0.5, weight_decay=0.25, bias_decay=0.125)
        # Zero gradients isolate the decoupled decay, including for 1D normalization scales.
        for param in model.parameters():
            torch.nn.init.ones_(param)
            param.grad = torch.zeros_like(param)
        optimizer.step()
        for layer in model:
            torch.testing.assert_close(layer.weight, torch.full_like(layer.weight, 0.875))
            torch.testing.assert_close(layer.bias, torch.full_like(layer.bias, 0.9375))

    def test_sgd_accumulates_gradients_and_decay_in_momentum(self):
        model = torch.nn.Linear(1, 1)
        optimizer = create_optimizer(model, "sgd", learning_rate=0.1, weight_decay=0.25, bias_decay=0)
        for param in model.parameters():
            torch.nn.init.ones_(param)
            param.grad = torch.ones_like(param)
        optimizer.step()
        # The second step keeps 90% of the first gradient and adds decay at the new weight.
        optimizer.step()
        self.assertAlmostEqual(model.weight.item(), 0.875 - 0.1 * (0.9 * 1.25 + 1 + 0.25 * 0.875))
        self.assertAlmostEqual(model.bias.item(), 0.9 - 0.1 * (0.9 + 1))

    def test_mixed_graphs_are_independent_and_equivariant(self):
        layout = {"inputs": {"vertex": ["x", "y"], "global": ["turn"]},
                  "outputs": {"extras": ["finish"], "pairwiseAhead": ["pair.0.1"], "utilities": [],
                              "scoreBins": 0, "scores": [], "occupancyColors": 2, "ownership": []}}
        torch.manual_seed(27)
        cfg = resolve(dict(kind="residual-graph-v1", width=16, layers=2), None, ownership=False,
                      outputs=layout["outputs"], heads=heads())
        self.assertEqual(cfg["policyChannels"], 4)
        network = GraphNetwork(layout, cfg).eval()
        inputs = sample(layout["inputs"], (1, 4, 2))
        x, context, sources, targets, degree, graph, sizes = inputs
        sites, extras, values = network(*inputs).inference()
        # Node 0 has no edges. Check both singleton and connected components.
        for i in range(3):
            mask = graph == i
            keep = mask[sources]
            first = mask.nonzero()[0]
            part = network(x[mask], context[i:i+1], sources[keep] - first, targets[keep] - first,
                           degree[mask], graph[mask] * 0, sizes[i:i+1])
            for actual, expected in zip(part.inference(), (sites[mask], extras[i:i+1], values[i:i+1]), strict=True):
                torch.testing.assert_close(actual, expected)
        order = torch.randperm(len(x))
        inverse = order.argsort()
        changed = network(x[order], context, inverse[sources], inverse[targets], degree[order], graph[order], sizes)
        for actual, expected in zip(changed.inference(), (sites[order], extras, values), strict=True):
            torch.testing.assert_close(actual, expected)

    def test_grid_projects_board_context_only_at_vertices(self):
        cfg = small_go(cnn=True)
        cfg["grid"].update(sideLens=[4, 1])
        cfg["layout"] = {"inputs": {"vertex": ["x"], "global": ["turn"]},
                         "outputs": {"extras": ["finish"], "pairwiseAhead": ["pair.0.1"], "utilities": [],
                                     "scoreBins": 0, "scores": [], "occupancyColors": 2, "ownership": []}}
        cfg["network"] = resolve(dict(cfg["network"], width=1, kernelSize=5), cfg["grid"],
                                 ownership=False, outputs=cfg["layout"]["outputs"], heads=heads())
        model = create_model(cfg)
        with torch.no_grad():
            model.conv_spatial.weight.zero_()
            model.conv_spatial.weight[0, 0].fill_(1)
            model.linear_global.weight.fill_(1)
        slots = torch.tensor([0, 1, 3])
        geometry = torch.tensor([[[1.], [1.], [0.], [1.]]])
        nodes = torch.tensor([[0.], [2.], [0.]])
        grid, _ = model.project_inputs(nodes, torch.tensor([[3.]]), slots, geometry)
        # The 3-wide input kernel reaches the hole at 2 but not the vertex at 3.
        self.assertEqual(grid.flatten().tolist(), [5, 5, 2, 3])

        cfg["layout"]["inputs"]["global"] = []
        spatial_only = create_model(cfg)
        spatial_only.conv_spatial.load_state_dict(model.conv_spatial.state_dict())
        grid, _ = spatial_only.project_inputs(nodes, torch.empty(1, 0), slots, geometry)
        self.assertEqual(grid.flatten().tolist(), [2, 2, 2, 0])

    def test_cnn_pooling_settings(self):
        def settings(**overrides):
            network = dict(kind="residual-cnn-v2", **overrides)
            return resolve(network, {"sideLens": [9, 9]}, ownership=False, heads=heads(),
                           outputs=dict(scoreBins=0, pairwiseAhead=[]))

        net = settings()
        self.assertEqual((net["width"], net["layers"], net["globalPoolingBlocks"], net["globalPoolingChannels"]),
                         (128, 9, 3, 32))
        self.assertEqual(pooling_indices(9, 3), {1, 4, 7})
        self.assertEqual(pooling_indices(10, 4), {1, 3, 6, 8})
        self.assertEqual(pooling_indices(3, 3), {0, 1, 2})
        self.assertEqual(pooling_indices(3, 0), set())
        self.assertEqual(settings(layers=5)["globalPoolingBlocks"], 2)
        self.assertEqual(settings(globalPoolingBlocks=0)["policyChannels"], 32)
        for key, invalid in (("globalPoolingBlocks", [-1, 10, 1.5, True]),
                             ("globalPoolingChannels", [0, 128, 1.5, False]),
                             ("policyChannels", [0, -1, 1.5, True])):
            for value in invalid:
                with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, key):
                    settings(**{key: value})

    def test_global_pooling_crosses_the_board_and_excludes_holes(self):
        block = Residual(torch.nn.Conv2d, width=2, kernel=3, pooled=1)
        with torch.no_grad():
            for parameter in block.parameters():
                parameter.zero_()
            block.first.weight[1, 1, 1, 1] = block.second.weight[0, 0, 1, 1] = 1
            block.global_bias.projection.weight[0] = torch.tensor([2., 1., 3.])
        mask = GridPool(torch.tensor([[[1.], [0.], [1.], [1.], [1.]]]), torch.tensor([0, 2, 3, 4]))
        x = torch.tensor([[[[0., 0., 0., 0., 0.]], [[0., 99., 2., 2., 4.]]]], requires_grad=True)
        output = block(x, mask)[0, 0, 0]
        # Four vertices give mean 2, size-scaled mean -2.4 and maximum 4.
        torch.testing.assert_close(output, torch.tensor([13.6, 0., 13.6, 13.6, 13.6]))
        output[0].backward()
        self.assertEqual(x.grad[0, 1, 0, 1].item(), 0)
        self.assertAlmostEqual(x.grad[0, 1, 0, -1].item(), 3.2, places=5)

    def test_grid_slots_preserve_vertices_and_isolate_boards(self):
        layout = {"inputs": {"vertex": ["x", "y"], "global": ["turn"]},
                  "outputs": {"extras": ["stone", "finish"], "pairwiseAhead": ["pair.0.1"],
                              "utilities": [], "scoreBins": 0, "scores": [], "occupancyColors": 2,
                              "ownership": ["empty", "a", "b"]}}
        for sides in ([5, 3], [2, 3, 6]):
            with self.subTest(sides=sides):
                grid = dict(sideLens=sides, embedScale=1, connPx=2)
                enabled = heads(temporal=True, futurePlies=[2, 5], futureActions=3, softPolicy=True, softFutureActions=1)
                network = resolve(dict(kind="residual-cnn-v2", width=8), grid, ownership=True,
                                  outputs=layout["outputs"], heads=enabled)
                spec = {"grid": grid, "network": network, "layout": layout}
                model = create_model(spec)
                self.assertEqual(len(model.blocks), max(sides))
                self.assertEqual(sum(b.global_bias is not None for b in model.blocks), 2)
                x, context, slots, geometry = probe(spec, (1, 4))
                full = model(x, context, slots, geometry)
                # Reverse the vertex IDs of just the second board.
                part = model(x[1:].flip(0), context[1:], slots[1:].flip(0) - model.cells, geometry[1:])
                torch.testing.assert_close(part.pairwise_ahead, full.pairwise_ahead[1:])
                self.assertEqual(tuple(full.auxiliary.ownership.shape), (5, 3))
                self.assertEqual(tuple(full.auxiliary.future.shape), (5, 2, 3))
                for name in ("ownership", "future"):
                    torch.testing.assert_close(getattr(part.auxiliary, name), getattr(full.auxiliary, name)[1:].flip(0))
                # The second board's four vertices change order, the two extra actions do not.
                def policies(p):
                    return (p.current, *p.future, p.soft, *p.soft_future)

                for single, packed in zip(policies(part.policies), policies(full.policies), strict=True):
                    torch.testing.assert_close(single.sites, packed.sites[1:].flip(0))
                    torch.testing.assert_close(single.extras, packed.extras[1:])

    def test_grid_orientations_move_sites_and_edge_pixels_per_sample(self):
        geometry = torch.zeros(2, 8, 9)
        slots = torch.tensor([0, 3, 9])
        geometry.view(16, 9)[slots, 0] = 1
        geometry[0, 3, 2] = 0.75
        geometry[1, 1, 2] = 0.25
        # Apply different axis cycles and reflections to the same subpixel.
        transforms = [
            dict(order=[2, 0, 1], flips=[False, False, True], offset=0),   # (z, x, 1-y)
            dict(order=[1, 2, 0], flips=[True, False, False], offset=0),   # (1-y, z, x)
        ]
        inputs = dict(slots=slots, geometry=geometry)
        result = transform_grid(inputs, dict(sideLens=[2, 2, 2], connPx=2), transforms)
        moved, image = result["slots"], result["geometry"]
        self.assertEqual(moved.tolist(), [4, 2, 13])
        self.assertEqual(image[0, 2, 7], 0.75)
        self.assertEqual(image[1, 5, 6], 0.25)
        self.assertEqual(image.view(16, 9)[moved, 0].sum(), 3)

    def test_grid_translation_precedes_reflection_and_respects_board_boundaries(self):
        # A sparse 3x1 board and a 4x3 board share a 4x3 grid.
        slots = torch.tensor([2, 0, 12, 23])
        geometry = torch.zeros(2, 12, 2)
        geometry.view(24, 2)[slots, 0] = 1
        geometry[0, 1, 1] = 0.75  # edge through a hole
        inputs = dict(slots=slots, geometry=geometry)
        transforms = [
            dict(order=[0, 1], flips=[True, False], offset=9),
            dict(order=[0, 1], flips=[False, True], offset=0),
        ]
        result = transform_grid(inputs, dict(sideLens=[4, 3], connPx=1), transforms)
        moved, image = result["slots"], result["geometry"]
        self.assertEqual(moved.tolist(), [8, 10, 20, 15])
        want = torch.zeros_like(geometry)
        want.view(24, 2)[moved, 0] = 1
        want[0, 9, 1] = 0.75
        torch.testing.assert_close(image, want)

    def test_cnn_replays_real_3d_geometry_and_exports(self):
        cfg = small_go(cnn=True)
        cfg["network"].update(globalPoolingBlocks=1, globalPoolingChannels=3, policyChannels=5,
                              scoreChannels=7, scoreComponents=1, headScales={"scoreStdev": 12})
        cfg["training"]["auxiliaryTargets"] = dict(futureActions=[0.1, 0.04], futurePosition=[dict(plies=1, weight=0.2)], varianceTime=0,
                                                   temporalScore=0, utility=1)
        cfg["training"].update(scoreMarginCDF=0, scoreCDF=0)
        generator = cfg["sources"]["gameConfigGenerator"]
        generator["board"]["source"] = "cublatB(3, 2, 2);"
        cfg["gameConfigMatcher"]["board"]["cleg"] = ["cublatB(3, 2, 2);"]
        generator["rules"].update({
            "komi": [{"kind": "fixed", "value": 0}, {"kind": "discreteUniform", "min": 0.5, "max": 9.5, "step": 1}],
            "koRule": {"kind": "weightedChoice", "values": ["simple", "positional"], "weights": [1, 3]},
            "allowSuicide": True,
            "playerLimits": [[{"kind": "discreteUniform", "min": 1, "max": 3, "step": 1}, None], [None, None]],
        })
        budgets = [[3, None], [None, None]]
        cfg["encoderOptions"] = {
            "playerStoneBudget": budgets, "scoreRadius": 20,
            "scoring": [{"territory": [True, False]}, None],
            "captureCounts": [None, [True, False]],
        }
        # Vary one coefficient in an otherwise fixed area table.
        area = [dict(territory=row, stones=row.copy(), captures=[[0, 0], [0, 0]]) for row in ([1, 0], [0, 1])]
        generator["rules"]["scoring"] = dict(type="custom", colors=area)
        allowed = copy.deepcopy(area)
        cfg["gameConfigMatcher"]["rules"]["scoring"] = dict(type="custom", colors=allowed)
        area[0]["territory"][0] = {"kind": "uniform", "min": -1, "max": 0}
        allowed[0]["territory"][0] = {"kind": "range", "min": -1, "max": 0}
        cfg["gameConfigMatcher"]["rules"]["playerLimits"][0][0] = {"kind": "range", "min": 1, "max": 3}
        cfg["gameConfigMatcher"]["rules"]["komi"][1] = {"kind": "range", "min": 0.5, "max": 9.5}
        cfg["gameConfigMatcher"]["rules"]["koRule"] = {"kind": "any"}
        cfg["gameConfigMatcher"]["rules"]["allowSuicide"] = {"kind": "oneOf", "values": [True]}
        cfg["grid"] = dict(sideLens=[5, 3, 3], connPx=2, embedScale=2)
        source = self.base / "cube-generator.json"
        save(source, generator)
        cfg["sources"]["gameConfigGenerator"] = source.name
        run = self.train("cube", cfg, "--past-occu", 8, "--past-action", 4, "--temporal-horizons", 0.2, 0.1, 0,
                         "--soft-policy-weight", 3, "--soft-future-actions", "[1.2]")
        manifest = load(run / "run.json")
        self.assertEqual(manifest["settings"]["training"]["gridAugmentation"],
                         dict(orientation=True, translation=True))
        self.assertEqual(manifest["settings"]["sources"]["gameConfigGenerator"], generator)
        spec = manifest["spec"]
        self.assertNotIn("gameConfigGenerator", spec)
        self.assertEqual(spec["gameConfigMatcher"]["rules"]["scoring"], allowed)
        for field in ("komi", "koRule", "allowSuicide"):
            self.assertEqual(spec["gameConfigMatcher"]["rules"][field], cfg["gameConfigMatcher"]["rules"][field])
        self.assertEqual(spec["network"]["globalPoolingChannels"], 3)
        self.assertEqual(spec["network"]["policyChannels"], 5)
        self.assertEqual(spec["network"]["heads"]["futureActions"], 2)
        self.assertTrue(spec["network"]["heads"]["softPolicy"])
        self.assertEqual(spec["network"]["heads"]["softFutureActions"], 1)
        self.assertEqual(spec["network"]["headScales"]["scoreStdev"], 12)
        self.assertEqual(spec["network"]["scoreChannels"], 7)
        self.assertEqual(spec["network"]["scoreComponents"], 1)
        self.assertEqual(spec["network"]["heads"]["horizons"], [0.2, 0.1, 0])
        sums = metrics(run, 1)["training"]["headSums"]
        self.assertTrue({"futurePosition", "futureActions", "scorePDF", "scoreStdev", "utility"} <= sums.keys())
        self.assertGreater(sums["softPolicy"], 0)
        self.assertGreater(sums["softFutureActions"], 0)
        self.assertFalse({"temporalScore", "shortScoreError", "varianceTime", "scoreCDF",
                          "scoreMarginCDF"} & sums.keys())
        self.assertIn("scoreMarginPDF", sums)
        self.assertEqual(spec["layout"]["outputs"]["scoreBins"], 40)
        self.assertEqual(spec["encoderOptions"], {**cfg["encoderOptions"], "nBound": 45, "pastOccu": 8,
                                                  "pastAction": 4})
        raw = trajectory(run, 1)
        replay = self.invoke("replay", "--input", raw, "--audit", run / "run.json",
                             "--features", "--learner", run / "run.json")
        rules = lines(raw)[0]["config"]["rules"]
        decoded = json.loads(replay.splitlines()[0])
        self.assertEqual(list(decoded["futureOccupancy"]), ["1"])
        self.assertNotIn("temporalScores", decoded)
        self.assertNotIn("varianceTime", decoded)
        obs = replay_inputs(decoded)
        nodes, context, slots, geometry = obs
        self.assertEqual(nodes.shape, (12, 6 + 6 + 8 * 3 + 4))
        self.assertEqual(context.shape, (1, 11 + 2 + 4 + 4 * 3))
        channels = spec["layout"]["inputs"]["global"]
        self.assertAlmostEqual(context[0, channels.index("komi.1")].item(), rules["komi"][1] / 20)
        self.assertEqual(context[0, channels.index("koRule." + rules["koRule"])].item(), 1)
        self.assertEqual(rules["scoring"][1], area[1])
        self.assertAlmostEqual(context[0, channels.index("scoring.1.territory.0")].item(),
                               rules["scoring"][0]["territory"][0])
        self.assertEqual(context[0, channels.index("captureCounts.2.0")].item(), 0)
        self.assertEqual(context[0, channels.index("allowSuicide")].item(), 1)
        limit = rules["playerLimits"][0][0]
        self.assertIn(limit, (1, 2, 3))
        self.assertEqual(context[0, channels.index("playerStoneBudget.1.0.2")].item(), 1 - limit / 4)
        self.assertEqual(tuple(geometry.shape), (1, 45, 9))
        self.assertEqual(geometry[:, :, 0].sum(), 12)
        self.assertTrue(geometry[:, :, 1:].any())
        self.assertTrue(geometry[0, slots, 0].all())
        check_transport(self, run / "models/000001", [obs])

    def test_sparse_policy_mask_and_temporal_gradients(self):
        cfg = small_go()
        layout = {"inputs": {"vertex": ["x", "y"], "global": ["turn"]},
                  "outputs": {"extras": ["finish"], "pairwiseAhead": ["ab", "ac", "bc"],
                              "utilities": ["a", "b", "c"], "scoreBins": 128, "scores": ["a", "b", "c"],
                              "occupancyColors": 2,
                              "ownership": ["empty", "stone.a", "stone.b", "territory.a", "territory.b"]}}
        enabled = heads(temporal=True, futureActions=2, futurePlies=[2, 5], varianceTime=True, shortValueError=True, temporalScore=True,
                        shortScoreError=True, scalarScore=True, scoreDistribution=True, scoreStdev=True, utility=True)
        targets = dict(futureActions=[0.2, 0.1], futurePosition=[dict(plies=2, weight=0.125), dict(plies=5, weight=0.25)],
                       temporalScore=0.2, shortScoreError=0.01,
                       scoreStdev=0.3, utility=1.0, varianceTime=0.01, shortValueError=0.03,
                       huber=dict(temporalScore=1., shortScoreError=2., scoreStdev=3., varianceTime=4.,
                                  shortValueError=1.))
        spec = dict(layout=layout, network=resolve(cfg["network"], None, ownership=True,
                                                   outputs=layout["outputs"], heads=enabled))
        model = create_model(spec)
        inputs = dict(zip(input_names(spec), probe(spec, (3, 4)), strict=True))
        batch = Batch(inputs, dict(legal=torch.tensor([0, 7, 4, 5, 6,  0, 1, 7, 3, 4, 5,  7, 2]),
                                   sample=torch.tensor([0, 0, 1, 1, 1,  0, 0, 0, 1, 1, 1,  0, 0]),
                                   target=torch.tensor([.5, .5, .5, 0, .5,  .3, .5, .2, .1, .9, 0,  .25, .75]),
                                   pairMask=torch.ones(2, 3), utilityMask=torch.ones(2, 3),
                                   scoreMask=torch.ones(2, 3), occupancyMask=torch.tensor([[1., 1., 0.], [1.] * 3]),
                                   ownershipMask=torch.tensor([[1., 1., 0., 1., 0.], [1.] * 5]),
                                   pairwiseAhead=torch.eye(3).repeat(2, 1, 1), temporal=torch.full((2, 3, 3, 3), 1/3),
                                   utilities=torch.tensor([[0.9, -0.2, -0.7], [-0.3, 0.7, -0.4]]),
                                   scores=torch.tensor([[3.5, -1., 0.], [0., 0., 0.]]),
                                   scoreMargins=torch.tensor([[4.5, 3.5, -1.], [0., 0., 0.]]),
                                   scoreScale=torch.tensor([2/3, 0.]),
                                   temporalScores=torch.tensor([[[1., 3., 0.]] * 3, [[0., 0., 0.]] * 3]),
                                   hasTemporalScores=torch.tensor([[0., 1., 1.], [0., 0., 0.]]),
                                   varianceTime=torch.ones(2, 3),
                                   futureOccupancy=torch.zeros(7, 2, dtype=torch.long),
                                   owner=torch.zeros(7, dtype=torch.long)), policy_sizes=[5, 6, 2])
        output = model(*batch.inputs)
        divisor = log(8)
        loss_cfg = LossConfig(policy_log_factor=8, policy_weight=1.5, ownership=0.2, value_targets="separate",
                              scalar_score_weight=0.25, score_pdf=0.5, score_cdf=0.1,
                              score_margin_pdf=0.2, score_margin_cdf=0.05,
                              separate_value_weights=[0.1, 0.2, 0.3, 0.6], auxiliary_targets=targets)
        # Count every legal action, including the zero-target site and the extra action.
        current = output.policies.current
        zero = Policy(torch.zeros_like(current.sites), torch.zeros_like(current.extras))
        aux = output.auxiliary._replace(temporal=torch.zeros_like(batch.temporal))
        uniform = output._replace(policies=Policies(zero, (zero, zero)), auxiliary=aux)
        validation = batch.losses(uniform, loss_cfg, validation=True)
        expected = 1.5 * torch.tensor([log(2), log(3)]) / divisor
        torch.testing.assert_close(validation["policy"], expected)
        torch.testing.assert_close(validation["uniformPolicy"], expected)
        # The next choices have three legal actions each. Only row zero has another choice.
        expected = torch.tensor([0.2 * log(3) + 0.1 * log(2), 0.2 * log(3)]) / divisor
        torch.testing.assert_close(validation["futureActions"], expected)
        # A uniform prediction matches the uniform temporal targets exactly.
        # Cross-entropy against the one-hot final result is still log(3).
        torch.testing.assert_close(validation["valueShort"], torch.zeros(2))
        torch.testing.assert_close(validation["valueShortFinal"], torch.full((2,), log(3)))
        losses = batch.losses(output, loss_cfg)
        prediction = dict(zip(output_names(spec), output.inference(), strict=True))
        self.assertNotIn("utilities", prediction)
        torch.testing.assert_close(prediction["scoreMarginDistribution"].sum(-1), torch.ones(2, 3))
        probabilities = prediction["pairwiseAhead"]
        torch.testing.assert_close(probabilities.sum(-1), torch.ones(2, 3))
        expected = -probabilities.diagonal(dim1=1, dim2=2).log().mean(1)
        torch.testing.assert_close(losses["pairwiseAhead"], expected)
        self.assertEqual(output.auxiliary.utilities.shape, (2, 3))
        self.assertTrue((output.auxiliary.utilities.abs() <= 1).all())
        expected = (output.auxiliary.utilities - batch.utilities).square().mean(1)
        torch.testing.assert_close(losses["utility"], expected)
        # Two colors, three seats, three sites. The second row has no scored result.
        error = (output.scores[0] - batch.scores[0]) * (2 / 3)
        torch.testing.assert_close(losses["score"][0], 0.25 * error.square().sum())
        self.assertEqual(losses["score"][1].item(), 0)
        margins = output.margin_log_probs[0]
        radius = layout["outputs"]["scoreBins"] // 2
        # The third margin is halfway between the two negative bin centers.
        target = torch.zeros_like(margins)
        target[0, radius + 4] = target[1, radius + 3] = 1
        target[2, radius - 2:radius] = 0.5
        torch.testing.assert_close(losses["scoreMarginPDF"][0], -0.2 * (target * margins).sum() / 3)
        cdf_error = (margins.exp() - target).cumsum(-1)
        torch.testing.assert_close(losses["scoreMarginCDF"][0], 0.05 * cdf_error.square().sum() / 3)
        self.assertEqual(losses["scoreMarginPDF"][1].item(), 0)
        self.assertEqual(losses["scoreMarginCDF"][1].item(), 0)
        aux = output.auxiliary
        self.assertEqual(aux.future.shape, (7, 2, 3))
        uniform = output._replace(auxiliary=aux._replace(ownership=torch.zeros_like(aux.ownership),
                                                        future=torch.zeros_like(aux.future)))
        per_row = batch.losses(uniform, loss_cfg)
        torch.testing.assert_close(per_row["ownership"], torch.ones(2))
        expected = batch.sizes.sqrt() * (0.125 + 0.25) * torch.tensor([log(2), log(3)])
        torch.testing.assert_close(per_row["futurePosition"], expected)
        # A solo row still learns a score but has no usable pairs or utilities.
        mixed = copy.copy(batch)
        mixed.pair_mask = mixed.utility_mask = torch.tensor([[0.] * 3, [1.] * 3])
        mixed.score_mask = torch.tensor([[1., 0., 0.], [1.] * 3])
        solo = mixed.losses(output, loss_cfg, validation=True)
        for name in ("utility", "pairwiseAhead", "valueShortFinal", "scoreMarginPDF", "varianceTime"):
            self.assertEqual(solo[name][0].item(), 0, name)
        torch.testing.assert_close(solo["score"][0], 0.25 * error[0].square())
        output.scores.retain_grad()
        current.sites.retain_grad()
        current.extras.retain_grad()
        output.auxiliary.utilities.retain_grad()
        output.pairwise_ahead.retain_grad()
        aux.future.retain_grad()
        aux.ownership.retain_grad()
        for key, parent in (("shortValueError", aux), ("shortScoreError", aux.scores)):
            direct, through_target = torch.autograd.grad(losses[key].sum(), (parent.short_error, parent.temporal),
                                                         allow_unused=True, retain_graph=True)
            self.assertTrue(direct.abs().sum() > 0)
            self.assertIsNone(through_target)
        aux.temporal.retain_grad()
        for prediction in (*aux.scores, output.total_log_probs, output.margin_log_probs):
            prediction.retain_grad()
        batch.objective(output, loss_cfg).loss.backward()
        for grad in (aux.future.grad[..., 2], aux.ownership.grad[:, [2, 4]]):
            self.assertEqual(grad[:3].abs().sum().item(), 0)
            self.assertGreater(grad[3:].abs().sum().item(), 0)
        target = batch.policies[0]
        expected = 1.5 * (target.log_probs(current).exp() - target.probabilities) / (batch.count * divisor)
        gradient = torch.cat((current.sites.grad, current.extras.grad.flatten()))
        torch.testing.assert_close(gradient[target.legal], expected)
        torch.testing.assert_close(output.scores.grad[0], 0.25 * error * (2 / 3))
        torch.testing.assert_close(output.scores.grad[1], torch.zeros(3))
        torch.testing.assert_close(output.auxiliary.utilities.grad, (output.auxiliary.utilities - batch.utilities) / 3)
        # Subtracting entropy changes the reported loss but keeps CE's gradient.
        weights = torch.tensor(loss_cfg.separate_value_weights)
        rows_and_pairs = batch.count * batch.pairwise_ahead.shape[1]
        expected = (probabilities - batch.pairwise_ahead) * weights[0] / rows_and_pairs
        torch.testing.assert_close(output.pairwise_ahead.grad, expected)
        expected = (aux.temporal.softmax(-1) - batch.temporal) * weights[1:, None, None] / rows_and_pairs
        torch.testing.assert_close(aux.temporal.grad, expected)
        self.assertEqual(aux.scores.temporal.grad[0, 0].abs().sum().item(), 0)
        for prediction in (*aux.scores, output.total_log_probs, output.margin_log_probs):
            self.assertGreater(prediction.grad[0].abs().sum().item(), 0)
            self.assertEqual(prediction.grad[1].abs().sum().item(), 0)
        serving = model(*batch.inputs, supervised=False)
        self.assertIsNone(serving.auxiliary)
        self.assertIsNone(serving.total_log_probs)
        torch.testing.assert_close(serving.pairwise_ahead, output.pairwise_ahead)
        torch.testing.assert_close(serving.margin_log_probs, output.margin_log_probs)
        torch.testing.assert_close(serving.scores, output.scores)
        with self.assertRaisesRegex(ValueError, "pairwiseAhead"):
            batch.losses(output._replace(pairwise_ahead=output.pairwise_ahead[:, :1]), loss_cfg)
        mask = torch.ones(current.sites.numel() + current.extras.numel(), dtype=torch.bool)
        mask[target.legal] = False
        self.assertTrue(mask.any())
        modified = torch.cat((current.sites, current.extras.flatten())).detach()
        modified[mask] = 1e6
        sites, extras = modified.split((current.sites.numel(), current.extras.numel()))
        torch.testing.assert_close(target.log_probs(current), target.log_probs(Policy(sites, extras.view_as(current.extras))))

    def test_rust_selfplay_through_resident_pytorch(self):
        cfg = small_go()
        targets = load(ROOT / "training/go-run.json")["training"]["auxiliaryTargets"]
        cfg["training"].update(optimizer="adamw", weightDecay=0.003,
                               auxiliaryTargets=dict(targets, varianceTime=0.02))
        second = copy.deepcopy(cfg["sources"])
        second["gameConfigGenerator"]["board"]["source"] = "rectB(4, 5);"
        second["gameConfigGenerator"]["rules"]["turns"][0]["stones"] = [1, 2]
        second["gameConfigGenerator"]["rules"]["globalLimits"] = [3, None]
        cfg["gameConfigMatcher"]["board"]["cleg"].append("rectB(4, 5);")
        cfg["gameConfigMatcher"]["rules"]["turns"][0] = {"kind": "any"}
        cfg["gameConfigMatcher"]["rules"]["globalLimits"][0] = {"kind": "oneOf", "values": [None, 3]}
        cfg["encoderOptions"]["globalStoneBudget"] = [2, None]
        cfg["encoderOptions"]["pastAction"] = 5
        cfg["sources"] = weighted_choice(cfg["sources"], second)
        run = self.train("resident", cfg, "--past-occu", 3, "--games-per-iteration", 6, "--bias-decay", 0.003,
                         "--optimizer", "sgd", "--future-actions", "[0.2,0.1,0.04]")
        self.train("resident", None, "--past-occu", 2, error="--past-occu")
        first = metrics(run, 1)
        self.assertEqual(len(first["dataset"]["rows"]), 6)
        self.assertFalse(first["collection"]["attempts"][0]["runtime"]["inference"])
        for record in lines(trajectory(run, 1)):
            self.assertEqual(record["teachers"][0]["evaluator"], "uniform")

        self.train("resident", None, "--iterations", 2, "--games-per-iteration", 4, "--batch-size", 3,
                   "--nn-server-threads", 2, "--games-per-worker", 2, "--batch-mib", 1,
                   "--inference-timeout-ms", 60000, "--weight-decay", 0)
        optimizer = torch.load(run / "trainer/optimizer.pt", weights_only=True)["optimizer"]
        settings = load(run / "run.json")["settings"]["training"]
        self.assertEqual(settings["optimizer"], "sgd")
        self.assertEqual(settings["auxiliaryTargets"]["futureActions"], [0.2, 0.1, 0.04])
        self.assertEqual(settings["auxiliaryTargets"]["softFutureActions"], [1.6, 0.8])
        self.assertGreater(metrics(run, 2)["training"]["headSums"]["softPolicy"], 0)
        self.assertEqual(settings["auxiliaryTargets"]["varianceTime"], 0.02)
        self.assertIn("momentum_buffer", next(iter(optimizer["state"].values())))
        self.assertEqual([g["weight_decay"] for g in optimizer["param_groups"]], [0, 0.003])
        self.assertEqual(settings["weightDecay"], 0.003)
        report = metrics(run, 2)["collection"]
        attempt, = report["attempts"]
        # Two slots can finish on the last ply or leave one more game live.
        self.assertIn(len(attempt["indices"]), (4, 5))
        self.assertEqual(len(set(attempt["indices"])), report["verifiedGames"])
        self.assertTrue(set(attempt["indices"]) <= set(range(6, 11)))
        self.assertEqual(report["verifiedGames"] + attempt["runtime"]["inProgress"], 5)
        service, = attempt["runtime"]["inference"]
        self.assertEqual(service["runtime"], "PyTorch")
        self.assertEqual(service["model"], "trainer/model.pt")
        self.assertTrue(0 < service["batches"] <= service["evaluated"])
        self.assertLessEqual(service["largestBatch"], 3)
        self.assertEqual(service["batchByteLimit"], 1 << 20)
        self.assertEqual([worker["device"] for worker in service["workers"]], ["cpu", "cpu"])
        for key in ("evaluated", "batches", "forwardUs"):
            self.assertEqual(sum(worker[key] for worker in service["workers"]), service[key])
        self.assertEqual(sum(int(k) * v for k, v in service["batchSizes"].items()), service["evaluated"])
        self.assertAlmostEqual(service["meanBatch"], service["evaluated"] / service["batches"])
        self.assertEqual(sum(service["batchSizes"].values()), service["batches"])
        positions = {}
        raw = trajectory(run, 2)
        results = self.invoke("replay", "--input", raw, "--features", "--learner", run / "run.json")
        for record, replay in zip(lines(raw), results.splitlines(), strict=True):
            self.assertEqual(record["encoderOptions"], {**cfg["encoderOptions"], "pastOccu": 3,
                                                        "includeSelection": True})
            teacher, = record["teachers"]
            self.assertEqual((teacher["kind"], teacher["evaluator"]), ("mcts", "neural"))
            self.assertEqual(teacher["model"], service["model"])
            obs = replay_inputs(json.loads(replay))
            positions[len(obs[0])] = obs
        self.assertEqual(positions.keys(), {16, 20})
        check_transport(self, run / "models/000002", positions.values())

    @staticmethod
    def cnn_for_seats(colors):
        cfg = small_go(cnn=True)
        cfg.pop("encoderOptions")  # The starter masks describe two seats and two colors.
        n = len(colors)
        game = cfg["sources"]["gameConfigGenerator"]
        game["rules"].update(seatCount=n, colorCount=n, turnCount=n, stones=colors, komi=[0] * n,
                             turns=[{"player": i, "stones": [i + 1]} for i in range(n)])
        game["rules"]["scoring"] = dict(type="preset", method="area",
                                       owners=[[seat == color for seat in range(n)] for color in range(n)])
        game["board"]["source"] = "rectB(4, 5);"
        cfg["grid"] = {"sideLens": [4, 5]}
        matcher = cfg["gameConfigMatcher"]
        matcher["board"]["cleg"] = ["rectB(4, 5);", "rectB(randInt(4, 8), 5);"]
        matcher["rules"].update(seatCount=n, colorCount=n, turnCount=n)
        for field in ("turns", "scoring", "komi", "playerLimits", "globalLimits"):
            matcher["rules"][field] = {"kind": "any"}
        return cfg

    def test_solo_has_no_outcome_predictions(self):
        cfg = self.cnn_for_seats(["#112233"])
        cfg["training"]["minRows"] = 1
        cfg["search"].update(games=2, visits=2)
        run = self.train("solo", cfg, "--iterations", 2)
        self.assertFalse(load(run / "run.json")["spec"]["network"]["heads"]["temporal"])
        self.assertEqual(set(metrics(run, 2)["training"]["headSums"]),
                         {"policy", "ownership", "futurePosition", "auxiliaryLoss",
                          "temporalScore", "shortScoreError", "scorePDF", "scoreCDF", "scoreStdev"})
        summary = self.invoke("replay", "--input", trajectory(run, 2), "--features", "--learner", run / "run.json")
        replay = json.loads(summary.splitlines()[0])
        heads = replay["contract"]["layout"]["outputs"]
        self.assertEqual(heads["pairwiseAhead"], [])
        self.assertEqual(heads["utilities"], [])
        self.assertEqual(heads["scores"], ["seat.0"])
        self.assertEqual(len(replay["scores"]), 1)
        self.assertNotIn("scoreMargins", replay)
        self.assertEqual(replay["pairwiseAhead"], [])
        self.assertEqual(len(replay["utilities"]), 1)  # The rules still score the game.
        check_transport(self, run / "models/000002", [replay_inputs(replay)])

    def test_one_model_serves_different_rule_shapes_and_a_separate_match_schedule(self):
        cfg = self.cnn_for_seats(["#112233"])
        duel = self.cnn_for_seats(["#112233", "#334455"])
        triple = self.cnn_for_seats(["#112233", "#334455", "#abcdef"])
        cfg["sources"] = weighted_choice(cfg["sources"], triple["sources"])
        rules = [source["gameConfigMatcher"]["rules"] for source in (cfg, duel, triple)]
        cfg["gameConfigMatcher"]["rules"] = dict(kind="oneOf", values=rules)
        cfg["encoderOptions"] = dict(seatExists=[False, True, True], turns=[None, None, {"exists": True}])
        cfg["training"].update(minRows=1, batch=8, validation=0, auxiliaryTargets=dict(utility=1.))
        cfg["search"].update(games=2, visits=2)
        cfg["evaluation"] = dict(pairs=2, visits=2, opening=0, opponents={"random-no-eye-fill": dict(threshold=0.)},
                                 incumbent=dict(threshold=0.))
        self.train("invalid", cfg, error="two seats")
        save(self.base / "duel.json", duel["sources"]["gameConfigGenerator"])
        cfg["evaluation"].update(sources=[dict(gameConfigGenerator="duel.json")], pairs=1)
        run = self.train("mixed", cfg)
        self.train("mixed", None, "--iterations", 2)
        manifest = run / "run.json"
        for path in (self.base / "mixed.json", manifest):
            described = json.loads(self.invoke("describe", "--config", path))["spec"]
            self.assertEqual(described["layout"], load(manifest)["spec"]["layout"])

        def replay(file):
            rows = self.invoke("replay", "--input", file, "--audit", manifest, "--features", "--learner", manifest)
            return [json.loads(row) for row in rows.splitlines()]

        match = run / "matches" / metrics(run, 2)["matches"][0]["path"]
        self.invoke("replay", "--input", match, "--audit", self.base / "mixed.json")
        rows = replay(trajectory(run, 2)) + replay(match)
        self.assertEqual([len(r["utilities"]) for r in rows], [1, 3, 2, 2])
        for row in rows:
            n = len(row["utilities"])
            self.assertEqual(len(row["pairwiseAhead"]), 3 * n * (n - 1) // 2)
            self.assertEqual(row["contract"], rows[0]["contract"])
        check_transport(self, run / "models/000002", map(replay_inputs, rows[:2]))

    def test_latest_teacher_on_multiplayer_cnn(self):
        # Four seat totals and six pair margins exercise different tensor widths.
        cfg = self.cnn_for_seats(["#112233", "#334455", "#667788", "#99aabb"])
        cfg["network"]["layers"] = 3
        cfg["training"].update(minRows=1, expandWindowPerRow=0, savesEvery=2, averageDecay=0,
                               auxiliaryTargets=dict(softFutureActions=[1.6, 0.8]))
        run = self.train("multi", cfg, "--iterations", 3)
        first = metrics(run, 1)
        self.assertTrue({"scorePDF", "scoreCDF", "scoreMarginPDF", "scoreMarginCDF"}
                        <= first["training"]["headSums"].keys())
        sums = first["training"]["headSums"]
        self.assertIn("softFutureActions", sums)
        self.assertFalse({"futureActions", "softPolicy", "utility"} & sums.keys())
        # Even with ordinary future policies off, replay supplies both offsets.
        rows = self.invoke("replay", "--input", trajectory(run, 1), "--features", "--learner", run / "run.json")
        self.assertEqual(len(json.loads(rows.splitlines()[0])["policyTargets"][0]), 3)
        self.assertIsNone(first["incumbent"])
        self.assertIsNone(first["promoted"])
        self.assertEqual(first["matches"], [])
        self.assertFalse(list((run / "trajectories").glob("*.partial")))
        second = metrics(run, 2)
        self.assertEqual(len(second["dataset"]["rows"]), 4)
        self.assertEqual(second["dataset"]["retained"], dict(training=1, validation=1))
        self.assertEqual(second["collection"]["schedule"]["teacherIteration"], first["candidate"])
        for ext in ("pt", "onnx"):
            self.assertEqual(sorted(p.stem for p in (run / "models").glob(f"*.{ext}")), ["000002", "000003"])
        self.assertEqual(set(torch.load(run / "trainer/optimizer.pt", weights_only=True)), {"optimizer"})

    def test_othello_pointwise_exports_one_pair(self):
        cfg = load(ROOT / "training/othello-run.json")
        cfg["sources"]["gameConfigGenerator"]["dimensions"] = dict(width=4, height=4)
        cfg["search"] = dict(games=1, visits=2, cheapProbability=0,
                             sampling=dict(reduceVisits=False, policySurpriseDataWeight=0, valueSurpriseDataWeight=0))
        # The very last choice alone would have no future action to train on.
        cfg["training"].update(minRows=4, steps=1, batch=16, validation=0, auxiliaryTargets={
            "futureActions": [0.2, 0.1], "futurePosition": [{"plies": 1, "weight": 0.2}],
        })
        run = self.train("othello", cfg, "--iterations", 2)
        spec = load(run / "run.json")["spec"]
        self.assertEqual(spec["network"]["heads"]["futureActions"], 2)
        self.assertFalse(spec["network"]["heads"]["utility"])
        sums = metrics(run, 1)["training"]["headSums"]
        self.assertGreater(sums["futureActions"], 0)
        self.assertGreater(sums["futurePosition"], 0)
        self.assertEqual(spec["layout"]["inputs"]["global"], ["actor"])
        self.assertEqual(spec["layout"]["outputs"], dict(extras=["finish"], pairwiseAhead=["pair.0.1"],
                                                        utilities=[], scoreBins=0, scores=[], occupancyColors=2, ownership=[]))
        replay = json.loads(self.invoke("replay", "--input", trajectory(run, 2), "--features", "--learner", run / "run.json"))
        self.assertEqual(replay["policyTargets"][-1][1:], [[], []])
        self.assertEqual({f["context"][0] for f in replay["features"]}, {0, 1})
        check_transport(self, run / "models/000002", [replay_inputs(replay)])

    def test_match_coverage_is_independent_of_training_weights(self):
        cfg = load(ROOT / "training/othello-run.json")
        self.assertIsNone(cfg["evaluation"])
        sources = [cfg["sources"]]
        for size in (4, 5):
            side = dict(kind="fixed", value=size)
            square = dict(game="othello", dimensions=dict(width=side, height=side))
            sources.append(dict(gameConfigGenerator=square))
        cfg["sources"] = weighted_choice(*sources, weights=[4, 1, 1])
        cfg["evaluation"] = dict(pairs=3, visits=2, opponents={"position-mobility": dict(threshold=0.55)},
                                 incumbent=dict(threshold=0.51))
        cfg["search"].update(games=4, opening=100)
        run = self.train("quota", cfg)
        self.assertEqual(self.training_output.count("counts=["), 4)
        self.assertEqual(self.training_output.count("winners=["), 4)
        self.assertNotIn("territories=", self.training_output)
        settings = load(run / "run.json")["settings"]
        self.assertEqual(settings["evaluation"]["pairsBySource"], [1, 1, 1])
        self.assertEqual(settings["search"]["teacherPolicy"], "latest")
        self.assertEqual(settings["training"]["minRows"], 2048)
        cfg["evaluation"]["pairs"] = 2
        self.train("insufficient", cfg, error="one pair per source")

    def test_write_boundary_and_empty_import(self):
        with self.assertRaisesRegex(ValueError, "outside Boards"):
            inside(ROOT / ".." / "outside.pt")
        empty = self.base / "empty.jsonl"
        empty.touch()
        run = self.train("empty", small_go(), "--retrain", empty, error="Empty retraining source")
        self.assertFalse(run.exists())
