"""Score histogram coordinates, conditional mixture and architecture settings."""

import unittest
from math import log

from test_support import heads

import torch

from architectures import resolve
from auxiliary import score_distribution
from score_distribution import ScoreMixture


class ScoreDistributions(unittest.TestCase):
    def test_score_distribution_preserves_seat_totals_and_interpolates_half_points(self):
        scores = torch.tensor([[-10., -1., .25, .5, 20.], [1., 1., 1.25, 1.5, 21.]])
        centers, pdf, cdf = score_distribution(scores, 6)
        torch.testing.assert_close(pdf.sum(-1), torch.ones_like(scores))
        torch.testing.assert_close(pdf.cumsum(-1), cdf)
        torch.testing.assert_close((centers * pdf).sum(-1), scores.clamp(-2.5, 2.5))
        torch.testing.assert_close(pdf[0, 2], torch.tensor([0., 0., .25, .75, 0., 0.]))

    def test_same_parameters_for_every_bin_and_separate_mixtures_per_seat(self):
        head = ScoreMixture(1, 2, radius=2, channels=1, components=2)
        with torch.no_grad():
            head.context.weight.fill_(1)
            head.context.bias.zero_()
            head.offset.weight.fill_(20)  # Cancel the 0.05 input scale.
            head.logits.weight.copy_(torch.tensor([[1.], [-1.], [2.], [-2.]]))
            head.mix.weight.copy_(torch.tensor([[1.], [0.], [0.], [1.]]) * log(3))
            head.mix.bias.zero_()
        board = torch.tensor([[0.], [1.]])
        log_probs = head(board)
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
        wider = ScoreMixture(1, 2, radius=5, channels=1, components=2)
        wider.load_state_dict(head.state_dict())
        torch.testing.assert_close(wider(board).logsumexp(-1), torch.zeros(2, 2))

    def test_histogram_settings_only_apply_when_enabled(self):
        def settings(enabled=True, **network):
            return resolve(dict(kind="residual-graph-v1", layers=1, **network), None,
                           ownership=False, heads=heads(scoreDistribution=enabled), future_colors=2,
                           score_board_size=169)

        defaults = settings()
        self.assertEqual((defaults["scoreRadius"], defaults["scoreChannels"], defaults["scoreComponents"]),
                         (229, 64, 6))
        self.assertEqual(settings(width=5)["scoreChannels"], 3)
        self.assertFalse({"scoreRadius", "scoreChannels", "scoreComponents"} & settings(False).keys())
        for key in ("scoreChannels", "scoreComponents", "scoreRadius"):
            for value in (0, -1, True, 1.5):
                with self.subTest(key=key, value=value), self.assertRaisesRegex(ValueError, key):
                    settings(**{key: value})
