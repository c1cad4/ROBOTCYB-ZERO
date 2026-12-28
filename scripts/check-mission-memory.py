"""Check the demo export with an installed CybCore, using only a temporary DB."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from fastapi.testclient import TestClient

if len(sys.argv) != 2:
    raise SystemExit("Expected the path to the local CybCore checkout")
sys.path.insert(0, str(Path(sys.argv.pop()).resolve()))
from app import create_app

SCRIPT = Path(__file__).with_name("feed-mission.mjs")


class MissionMemoryTest(unittest.TestCase):
    def test_replay_and_recall(self):
        task = json.loads(subprocess.check_output(["node", SCRIPT, "--memory-task"], timeout=10))
        self.assertEqual(task["agent_ids"], ["keeper"])
        self.assertTrue(task["source"].startswith("simulation/"))
        with tempfile.TemporaryDirectory() as root:
            database = Path(root) / "demo.sqlite3"
            with TestClient(create_app(database)) as api:
                write = api.post("/tasks", json=task)
                self.assertEqual(write.status_code, 200)
                self.assertEqual(write.json()["state"], "completed")
                denied = dict(task, agent_ids=["keeper", "advisor"], task_id="denied")
                self.assertEqual(api.post("/tasks", json=denied).status_code, 400)
            with TestClient(create_app(database)) as restarted:
                self.assertEqual(restarted.post("/tasks", json=task).json(), write.json())
                altered = dict(task, content="changed")
                self.assertEqual(restarted.post("/tasks", json=altered).status_code, 409)
                recall = restarted.post("/tasks", json={
                    "agent_ids": ["advisor"], "capability": "memory.recall",
                    "query": "simulation", "task_id": "recall-demo",
                })
                self.assertEqual(recall.status_code, 200)
                rows = recall.json()["events"][0]["result"]
                self.assertEqual(len(rows), 1)
                self.assertEqual(rows[0]["source"], task["source"])
                self.assertEqual(rows[0]["content"], task["content"])
                result = json.loads(rows[0]["content"])
                self.assertIs(result["simulation"], True)
                self.assertEqual(result["currency"], "TEST_RUB")
                self.assertEqual(result["net"], result["gross"] - result["spent"])
                selection = json.loads(subprocess.check_output(
                    ["node", SCRIPT, "--recall"], input=json.dumps(rows[0]).encode(), timeout=10
                ))
                self.assertEqual(selection["cold"]["agent"], "demo-north")
                self.assertEqual(selection["learned"]["agent"], "demo-meadow")
                self.assertEqual(selection["learned"]["priorPaid"], 2)
                self.assertNotIn("net", selection["learned"])


if __name__ == "__main__":
    unittest.main()
