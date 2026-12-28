"""Score histogram coordinates, conditional mixture and architecture settings."""

import unittest
from math import log

from test_support import heads

import torch

from architectures import resolve
from outputs import BoardHeads
from policy import Policies, Policy
from score_distribution import ScoreMixture, score_distribution


class ScoreDistributions(unittest.TestCase):
    def test_scores_use_each_seats_mean_in_points_without_a_scalar_head(self):
        outputs = dict(scores=["a", "b"], pairwiseAhead=["a.b"], scoreBins=4)
        cfg = resolve(dict(kind="residual-graph-v1", layers=1, width=1, scoreComponents=1), None,
                      ownership=False, heads=heads(scoreDistribution=True), outputs=outputs)
        model = BoardHeads(cfg, outputs)
        self.assertIsNone(model.scalar_score)
        with torch.no_grad():
            # A uniform margin and opposing per-seat preferences, independent of board size.
            hist = model.distribution
            hist.context.weight.zero_()
            hist.context.bias.fill_(2)
            hist.offset.weight.fill_(20)
            hist.logits.weight.copy_(torch.tensor([[0.], [1.], [-1.]]))
        bins = torch.tensor([-1.5, -.5, .5, 1.5])
        mean = bins.softmax(0) @ bins
        expected = torch.stack((mean, -mean)).expand(2, 2)
        sizes = torch.tensor([[3.], [7.]])
        policies = Policies(Policy(torch.zeros(10), torch.zeros(2, 1)))
        for supervised in (True, False):
            out = model(torch.zeros(2, 1), torch.zeros(10, 1), policies, sizes, supervised=supervised, ownership=False)
            torch.testing.assert_close(out.inference()[-1], expected)
            torch.testing.assert_close(out.margin_log_probs.exp(), torch.full((2, 1, 4), .25))

    def test_score_distribution_preserves_seat_totals_and_interpolates_half_points(self):
        scores = torch.tensor([[-10., -1., .25, .5, 20.], [1., 1., 1.25, 1.5, 21.]])
        centers, pdf, cdf = score_distribution(scores, 6)
        torch.testing.assert_close(pdf.sum(-1), torch.ones_like(scores))
        torch.testing.assert_close(pdf.cumsum(-1), cdf)
        torch.testing.assert_close((centers * pdf).sum(-1), scores.clamp(-2.5, 2.5))
        torch.testing.assert_close(pdf[0, 2], torch.tensor([0., 0., .25, .75, 0., 0.]))

    def test_same_parameters_for_every_bin_and_separate_mixtures_per_seat(self):
        head = ScoreMixture(1, 2, bins=4, channels=1, components=2)
        with torch.no_grad():
            head.context.weight.fill_(1)
            head.context.bias.zero_()
            head.offset.weight.fill_(20)  # Cancel the 0.05 input scale.
            head.logits.weight.copy_(torch.tensor([[1.], [-1.], [2.], [-2.]]))
            head.mix.weight.copy_(torch.tensor([[1.], [0.], [0.], [1.]]) * log(3))
            head.mix.bias.zero_()
        board = torch.tensor([[0.], [1.]])
        log_probs = head(board)
        torch.testing.assert_close(head(board, targets=1), log_probs[:, :1])
        # Each component is normalized over bins before mixing. Changing
        # the board shifts the curves and favors opposite components.
        x = torch.tensor([[0., 0., .5, 1.5], [0., .5, 1.5, 2.5]])
        weight = torch.tensor([[.5], [.75]])
        first = weight * x.softmax(-1) + (1 - weight) * (-x).softmax(-1)
        second = (1 - weight) * (2 * x).softmax(-1) + weight * (-2 * x).softmax(-1)
        torch.testing.assert_close(log_probs.exp(), torch.stack((first, second), dim=1))
        (-log_probs[:, :, 0].sum()).backward()
        for name, p in head.named_parameters():
            self.assertTrue(torch.isfinite(p.grad).all() and p.grad.abs().sum() > 0, name)
        wider = ScoreMixture(1, 2, bins=10, channels=1, components=2)
        wider.load_state_dict(head.state_dict())
        torch.testing.assert_close(wider(board).logsumexp(-1), torch.zeros(2, 2))

    def test_histogram_settings_only_apply_when_enabled(self):
        def settings(enabled=True, margins=False, **network):
            return resolve(dict(kind="residual-graph-v1", layers=1, **network), None,
                           ownership=False, heads=heads(scoreDistribution=enabled),
                           outputs=dict(scoreBins=458, pairwiseAhead=["a.b"] if margins else []))

        defaults = settings()
        self.assertEqual((defaults["scoreChannels"], defaults["scoreComponents"]), (64, 6))
        self.assertEqual(settings(width=5)["scoreChannels"], 3)
        self.assertFalse({"scoreChannels", "scoreComponents"} & settings(False).keys())
        self.assertEqual(settings(False, margins=True, width=8)["scoreChannels"], 4)
        for key in ("scoreChannels", "scoreComponents"):
            for value in (0, -1, True, 1.5):
                with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, key):
                    settings(**{key: value})
