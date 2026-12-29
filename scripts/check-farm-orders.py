"""Drive the local SCOUT/RobotCYB/BOB exercise against an independent SQLite ledger."""
import copy
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

if len(sys.argv) != 2:
    raise SystemExit('Expected the CybCore checkout containing integrations/farm_orders.py')
sys.path.insert(0, str(Path(sys.argv.pop()).resolve(strict=True)))
from integrations.farm_orders import FarmPilot, HOLD, TaskConflict

SCRIPT = Path(__file__).with_name('feed-mission.mjs')
NORTH, SOUTH = 'demo-north', 'demo-south'
OWNER = dict(farm='demo-farm', operator='owner')


def run_node(board=None):
    mode = '--orders' if board is None else '--plan-orders'
    return json.loads(subprocess.check_output(
        ['node', SCRIPT, mode], timeout=10, input=json.dumps(board).encode() if board else None))


class FarmRoundTrip(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = folder.name
        self.board = run_node()
        self.now = self.board['now']
        self.opt_in = {NORTH, SOUTH}
        self.restart()
        self.open_lot('friday')

    def restart(self):
        self.book = FarmPilot(
            self.folder, clock_ms=lambda: self.now,
            allowed=lambda farm, actor, op: farm == OWNER['farm'] and
            (actor in (NORTH, SOUTH) if op == HOLD else actor == OWNER['operator']),
            consented=lambda farm, actor, lot: farm == OWNER['farm'] and actor in self.opt_in
            and lot in ('friday', 'saturday'))

    def open_lot(self, lot):
        stock = self.board['stock']
        opening = {k: v for k, v in stock.items() if k not in ('pack', 'free', 'held', 'issued')}
        opening['lot'] = lot
        self.book.record(opening, **OWNER)
        self.board['stock'] = self.book.snapshot(lot, **OWNER)
        for row in self.board['consent'] + self.board['requests']:
            row['lot'] = lot
        self.board['experience'] = self.book.experience(lot, [NORTH, SOUTH], **OWNER)

    def hold(self, task, buyer, route='telegram'):
        return self.book.hold(task, farm=OWNER['farm'], buyer=buyer, channel=route)

    def test_two_channels_one_decision_and_independent_quantity_change(self):
        plan = run_node(self.board)
        first, second = plan['jobs']
        self.assertEqual(self.hold(first['task'], NORTH), first['decision'])
        self.restart()
        self.assertEqual(self.hold(first['task'], NORTH, 'site'), first['decision'])
        self.assertEqual(self.hold(second['task'], SOUTH), second['decision'])
        self.assertEqual(second['decision']['available_packs_at_decision'], 4)
        self.assertEqual(self.book.snapshot('friday', **OWNER)['free'], plan['free'])
        changed = copy.deepcopy(self.board)
        changed['requests'] = [dict(changed['requests'][2], packs=4)]
        changed['stock'] = self.book.snapshot('friday', **OWNER)
        with self.assertRaises(TaskConflict):
            self.hold(run_node(changed)['jobs'][0]['task'], SOUTH)
        # A new, explicit simulated request from the buyer, never an automatic reduction.
        changed['requests'][0]['id'] = 'south-new'
        job, = run_node(changed)['jobs']
        self.assertEqual(self.hold(job['task'], SOUTH), job['decision'])
        self.assertEqual(self.book.snapshot('friday', **OWNER)['free'], 0)

    def test_reviewed_handover_changes_the_next_tie_after_restart(self):
        board = copy.deepcopy(self.board)
        board['requests'] = [dict(board['requests'][2], id='earlier')]
        job, = run_node(board)['jobs']
        self.assertEqual(self.hold(job['task'], SOUTH), job['decision'])
        self.assertEqual(self.book.experience('friday', [SOUTH], **OWNER), {})
        for _ in range(2):
            self.restart()
            self.assertEqual(self.book.review(**OWNER, buyer=SOUTH, order='earlier',
                                             proof='collection-1', outcome='fulfilled'), 'fulfilled')
        self.restart()
        self.open_lot('saturday')
        self.assertEqual(self.board['experience'], {SOUTH: 1})
        baseline = run_node(dict(self.board, experience={}))
        self.assertEqual(baseline['jobs'][0]['task']['issuer'], NORTH)
        plan = run_node(self.board)
        for buyer, row in zip((SOUTH, NORTH), plan['jobs'], strict=True):
            self.assertEqual(self.hold(row['task'], buyer), row['decision'])
        self.assertEqual(self.book.snapshot('saturday', **OWNER)['free'], 50)

    def test_consent_withdrawal_between_planning_and_holding(self):
        first = run_node(self.board)['jobs'][0]
        self.opt_in.remove(NORTH)
        with self.assertRaises(PermissionError):
            self.hold(first['task'], NORTH)
        self.assertEqual(self.book.snapshot('friday', **OWNER)['free'], 120)
        self.board['consent'][0]['active'] = False
        remaining, = run_node(self.board)['jobs']
        self.assertEqual(self.hold(remaining['task'], SOUTH), remaining['decision'])

    def test_prior_commitments_waste_and_honey_in_grams(self):
        self.board['stock'].update(product='honey_g', collected=6050, family=500, waste=40,
                                   committed=1500)
        for row in self.board['requests']:
            row.update(product='honey_g', pack=500)
        self.open_lot('saturday')
        plan = run_node(self.board)
        for buyer, row in zip((NORTH, SOUTH), plan['jobs'], strict=True):
            self.assertEqual(self.hold(row['task'], buyer), row['decision'])
        self.assertEqual(self.book.snapshot('saturday', **OWNER)['free'], 10)


if __name__ == '__main__':
    unittest.main(verbosity=2)
