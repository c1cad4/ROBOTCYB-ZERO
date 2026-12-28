"""Cross-check the fixed Telegram preview against CybCore without HTTP or real inventory."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

if len(sys.argv) != 2:
    raise SystemExit("Expected the path to the CybCore checkout with the offline hive pilot")
core = Path(sys.argv.pop()).resolve(strict=True)
sys.path.insert(0, str(core))
from integrations.hives import HivePilot, TaskConflict

SCRIPT = Path(__file__).with_name("feed-mission.mjs")
FARM = "demo-farm"
NORTH, MEADOW = "demo-north", "demo-meadow"


class SharedInventory(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = json.loads(subprocess.check_output(["node", SCRIPT, "--hives"], timeout=10))

    def open(self, path):
        return HivePilot(path, clock_ms=lambda: 1798416000000,
                         allowed=lambda farm, actor, op: farm == FARM and actor in (NORTH, MEADOW)
                         and op in ("farm.hives.hold", "farm.hives.cancel"))

    def test_both_orders_replays_and_cancellation(self):
        self.assertEqual(len(self.cases), 2)
        for scenario, actors, sizes in zip(self.cases, [(NORTH, MEADOW), (MEADOW, NORTH)],
                                           [(3, 2), (2, 3)], strict=True):
            with self.subTest(first=actors[0]), tempfile.TemporaryDirectory() as tmp:
                self.assertIs(scenario["simulation"], True)
                self.assertEqual(scenario["now"], 1798416000000)
                a, b = actors
                first, second, retry, cancel, again, fresh = scenario["tasks"]
                book = self.open(tmp)
                ack = book.execute(first, farm=FARM, actor=a)
                self.assertEqual(ack["state"], "held")
                self.assertEqual(len(ack["hives"]), sizes[0])
                self.assertEqual(ack["expires_ms"], scenario["now"] + 600000)
                refused = book.execute(second, farm=FARM, actor=b)
                self.assertEqual(refused["state"], "insufficient")
                self.assertEqual(refused["available_at_decision"], scenario["free"])
                self.assertEqual(scenario["free"] + sizes[0], 4)
                book = self.open(tmp)
                self.assertEqual(book.execute(retry, farm=FARM, actor=a), ack)
                self.assertEqual(book.execute(cancel, farm=FARM, actor=a)["state"], "cancelled")
                self.assertEqual(book.execute(again, farm=FARM, actor=b), refused)
                next_ack = book.execute(fresh, farm=FARM, actor=b)
                self.assertEqual(next_ack["state"], "held")
                self.assertEqual(len(next_ack["hives"]), sizes[1])
                self.assertEqual({ack["end"], next_ack["end"]}, {"2029-01-01", "2030-01-01"})

    def test_actor_farm_and_conflicting_payload(self):
        first, second, _, cancel, _, _ = self.cases[0]["tasks"]
        with tempfile.TemporaryDirectory() as tmp:
            book = self.open(tmp)
            book.execute(first, farm=FARM, actor=NORTH)
            with self.assertRaises(PermissionError):
                book.execute(first, farm="elsewhere", actor=NORTH)
            with self.assertRaises(PermissionError):
                book.execute(cancel, farm=FARM, actor=MEADOW)
            with self.assertRaises(TaskConflict):
                book.execute(dict(first, input=second["input"]), farm=FARM, actor=NORTH)
            self.assertEqual(book.execute(second, farm=FARM, actor=MEADOW)["state"], "insufficient")


if __name__ == "__main__":
    unittest.main()
