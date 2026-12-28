// No Telegram, network, keys or database required.
import { compareLeads, demoBoard, demoRun, evidenceText, introduction, memoryTask, missionText } from "../src/missions/demo.js";
import { hiveScenario } from "../src/missions/hives.js";
import { orderBoard, planOrders } from "../src/missions/orders.js";
import { runFeedMission } from "../src/missions/feed.js";

async function readExercise() {
  const parts = [];
  let size = 0;
  for await (const bytes of process.stdin) {
    size += bytes.length;
    if (size > 64 * 1024) throw Error("Exercise too large");
    parts.push(bytes);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

const json = data => console.log(JSON.stringify(data, null, 2));
const [option, ...rest] = process.argv.slice(2);
try {
  if (rest.length) throw Error();
  switch (option) {
    case undefined: {
      const result = demoRun();
      console.log([missionText(result), evidenceText(result), introduction(result)].join("\n\n"));
      break;
    }
    case "--hives": json([hiveScenario("a"), hiveScenario("b")]); break;
    case "--orders": json(orderBoard()); break;
    case "--plan-orders": json(planOrders(await readExercise())); break;
    case "--board": json(demoBoard()); break;
    case "--stdin": json(runFeedMission(await readExercise())); break;
    case "--memory-task": json(memoryTask()); break;
    case "--recall": json(compareLeads(await readExercise())); break;
    default: throw Error();
  }
} catch {
  console.error("Expected a valid local exercise. Use --orders, --plan-orders, --hives, --board, --stdin, --memory-task or --recall.");
  process.exitCode = 1;
}
