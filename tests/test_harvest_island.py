from unittest.mock import patch

from maapetit.agent.harvest_vision import CreatureCatchObservation
from maapetit.agent.resident_harvest import ResidentHarvestCoordinator


def test_insect_action_and_recognition_are_distinct(tmp_path):
    coord = ResidentHarvestCoordinator(harvest_stats_on=False, root=tmp_path)
    with patch("maapetit.agent.debug_hud._send_packet") as send, patch.object(
        coord, "resolve_account_key", return_value=None
    ):
        coord.activity("insect")
        attempt = send.call_args.args[0]
        assert attempt["scene"] == "insect" and not attempt["caught"]
        assert "catches" not in attempt
        obs = CreatureCatchObservation("蝴蝶", "insect", "purple", is_new=True)
        coord._apply_observation(None, obs, None)
        event = send.call_args.args[0]
        assert event["caught"] and event["scene"] == "insect"
        assert event["top"] == [("蝴蝶", 1)]
        assert event["catches"] == event["purple"] == event["discoveries"] == 1
        assert "account_key" not in event
        coord.record_assist_fishing_reel(used_background=False)
        assert send.call_args.args[0]["scene"] == "fish"
        send.reset_mock()
        coord._apply_observation(None, obs, None, mode="upgrade")
        send.assert_not_called()
        coord.finish_all()
        assert send.call_args.args[0]["scene"] == "idle"
