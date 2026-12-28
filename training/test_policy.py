"""Numerical checks of shared policy features and search targets."""

import unittest
from math import log

from test_support import heads

import torch

from policy import Policies, Policy, PolicyHead
from policy_loss import PolicyTarget, auxiliary_policy_losses
from pooling import GraphPool, GridPool


class PolicyTests(unittest.TestCase):
    def test_policy_context_can_reverse_site_preferences_and_score_extras(self):
        head = PolicyHead(width=3, channels=2, extras=1, heads=heads(futureActions=2))
        with torch.no_grad():
            for parameter in head.parameters():
                parameter.zero_()
            # The board maximum suppresses the first local feature and raises the extra logit.
            head.features.weight[:3].copy_(torch.eye(3))
            head.global_bias.projection.weight[0, 4] = -1
            head.extra_hidden.weight[0, 4] = 1
            head.projection.sites.weight[0].fill_(1)
            head.projection.sites.weight[1:].copy_(torch.eye(2))
            head.projection.extras.weight.fill_(1)
        rows = torch.tensor([[[2., 0, 0], [0, 1.5, 0], [0, 0, z], [0, 0, 99]] for z in (0, 1)],
                            requires_grad=True)
        grid = GridPool(torch.tensor([[[1.], [1.], [1.], [0.]]] * 2), torch.tensor([0, 1, 2, 4, 5, 6]))
        policies = head(rows, grid, supervised=True)
        sites = policies.current.sites.view(2, 3)
        torch.testing.assert_close(sites[:, :2], torch.tensor([[2., 1.5], [1., 1.5]]))
        torch.testing.assert_close(policies.current.extras, torch.tensor([[0.], [1.]]))
        left, right = policies.future
        torch.testing.assert_close(left.sites + right.sites, policies.current.sites)
        for policy in policies.future:
            torch.testing.assert_close(policy.extras, policies.current.extras)
        graph = GraphPool(torch.arange(2).repeat_interleave(3), grid.count)
        torch.testing.assert_close(head(rows[:, :3].reshape(-1, 3), graph, supervised=True), policies)
        torch.testing.assert_close(head(rows, grid, supervised=False), Policies(policies.current))
        sites[1, 0].backward()
        self.assertEqual(rows.grad[1, 2, 2].item(), -1)
        self.assertEqual(rows.grad[:, 3].abs().sum().item(), 0)

    def test_search_distributions_masks_and_gradients_across_offsets(self):
        # Two and three sites, then two extras per board. Different moves
        # become legal at each offset. Only row zero reaches offset two.
        labels = dict(legal=torch.tensor([0, 1, 5, 2, 7,  1, 6, 3, 4, 8,  0, 5]),
                      sample=torch.tensor([0, 0, 0, 1, 1,  0, 0, 1, 1, 1,  0, 0]),
                      target=torch.tensor([.75, .25, 0, .6, .4,  .2, .8, .1, 0, .9,  .7, .3]))
        targets = PolicyTarget.unpack(labels, [5, 5, 2, 0], 2)
        logits = torch.linspace(-3, 3, 54).view(6, 9).requires_grad_()
        p = [Policy(row[:5], row[5:].view(2, 2)) for row in logits]
        policies = Policies(p[0], (p[1], p[2]), p[3], (p[4], p[5]))
        cfg = dict(futureActions=[0.2, 0.1], softPolicy=8, softFutureActions=[1.6, 0.8])
        losses = auxiliary_policy_losses(targets, policies, cfg, log(8))
        losses["policy"] = targets[0].loss(p[0]) / log(8)

        def expected(i, actions, probabilities):
            mass = torch.tensor(probabilities)
            if i >= 3:
                mass = (mass + 1e-7).pow(0.25)
            return -(mass / mass.sum() * logits[i, actions].log_softmax(0)).sum() / log(8)

        for i, current, future, scale in ((0, "policy", "futureActions", 1),
                                          (3, "softPolicy", "softFutureActions", 8)):
            now = torch.stack((expected(i, [0, 1, 5], [.75, .25, 0]), expected(i, [2, 7], [.6, .4])))
            later = torch.stack((.2 * expected(i+1, [1, 6], [.2, .8]) + .1 * expected(i+2, [0, 5], [.7, .3]),
                                 .2 * expected(i+1, [3, 4, 8], [.1, 0, .9])))
            torch.testing.assert_close(losses[current], scale * now)
            torch.testing.assert_close(losses[future], scale * later)
            actual_grad, = torch.autograd.grad((losses[current] + losses[future]).sum(), logits)
            expected_grad, = torch.autograd.grad(scale * (now + later).sum(), logits)
            torch.testing.assert_close(actual_grad, expected_grad)

        for soft in (False, True):
            missing = targets[3].loss(p[0], soft=soft)
            torch.testing.assert_close(missing, torch.zeros(2))
            grad, = torch.autograd.grad(missing.sum(), logits)
            torch.testing.assert_close(grad, torch.zeros_like(grad))
