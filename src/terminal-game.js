export const terminalUrl = "https://robotcyb-zero-staging.dmitry-suh.workers.dev/terminal";

const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hack RobotCYB</title><link rel="stylesheet" href="/terminal/style.css"><script src="/terminal/game.js" defer></script></head>
<body><main>
<header><span>◆ ROBOTCYB</span><span id="score">0 DATA</span></header>
<section class="console"><div class="orb" aria-hidden="true">⌁</div>
<h1>Терминал</h1><p>Восстанови связь с полевым модулем. Открой узлы в порядке сигнала.</p>
<div id="pattern" class="pattern" aria-label="Последовательность сигнала"></div>
<div id="board" class="board"></div>
<p id="status" role="status" aria-live="polite"></p>
<button id="restart" class="primary" type="button">Новый сигнал</button>
</section>
</main></body></html>`;

const css = `:root{color-scheme:dark;font:16px ui-monospace,SFMono-Regular,Consolas,monospace;background:#0a0b0e;color:#dbf4ea}
*{box-sizing:border-box}body{margin:0;min-height:100dvh;background:radial-gradient(ellipse at top,#15362c 0,transparent 58%)}
main{width:min(100%,36rem);margin:auto;padding:1.2rem max(1rem,env(safe-area-inset-left)) 2rem}header{display:flex;justify-content:space-between;color:#55ffba;border-bottom:1px solid #2a6651;padding:.9rem 0;font-weight:700}
.console{margin-top:1.15rem;border:1px solid #2a6651;border-radius:1rem;padding:clamp(1rem,5vw,2rem);background:#101618;text-align:center}
.orb{display:grid;place-items:center;margin:auto;width:4rem;height:4rem;border:1px solid #55ffba;border-radius:50%;font-size:2rem;color:#55ffba;box-shadow:0 0 1.5rem #35e9ab40}
h1{font-size:clamp(2rem,8vw,3rem);margin:.6rem 0}p{line-height:1.45;color:#b3cbc2}.pattern,.board{display:grid;gap:.45rem}.pattern{display:flex;justify-content:center;margin:1.05rem 0}.pattern span{padding:.35rem .5rem;border:1px solid #477666;border-radius:.3rem;color:#79ffce}
.board{grid-template-columns:repeat(4,minmax(0,1fr))}button{font:inherit;cursor:pointer}button:focus-visible{outline:2px solid #fff;outline-offset:3px}
.node{min-height:3.2rem;border:1px solid #366b5a;background:#132521;border-radius:.4rem;color:#ddfff2;font-weight:700}.node:disabled{opacity:.55;cursor:default}.node[data-hit]{background:#24694d;color:white}.node[data-miss]{background:#77372f;color:white}.primary{width:100%;padding:.85rem;border:0;border-radius:.45rem;background:#79ffce;color:#0a2017;font-weight:700}
#status{min-height:3em;margin:.9rem 0}.pattern [data-hit]{background:#24694d;color:white}`;

const js = `const byId = (id) => document.getElementById(id);
const board = byId("board"), pattern = byId("pattern"), status = byId("status");
const nodes = ["A1","B4","C7","D2","E3","F6","G5","H8","J2","K9","M1","N6"];
let score = 0;
try {
  const saved = Number(localStorage.getItem("robotcyb-terminal-data"));
  if (Number.isSafeInteger(saved) && saved > 0) score = saved;
} catch {}
let sequence, index, misses;
function reset() {
  const available = [...nodes];
  sequence = Array.from({ length: 4 }, () =>
    available.splice(Math.floor(Math.random() * available.length), 1)[0]);
  index = misses = 0;
  pattern.replaceChildren(...sequence.map((code) => {
    const cell = document.createElement("span");
    cell.textContent = code;
    return cell;
  }));
  board.replaceChildren(...nodes.map((code) => {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "node";
    cell.textContent = code;
    cell.addEventListener("click", () => select(cell, code));
    return cell;
  }));
  byId("score").textContent = score + " DATA";
  status.textContent = "Шаг 1 из 4 · две ошибки до потери сигнала.";
}
function end(text) {
  status.textContent = text;
  for (const cell of board.children) cell.disabled = true;
  byId("restart").focus();
}
function select(cell, code) {
  if (cell.disabled) return;
  if (code !== sequence[index]) {
    cell.dataset.miss = "";
    if (!sequence.includes(code)) cell.disabled = true;
    if (++misses === 2) end("Сигнал потерян. Открой новый.");
    else status.textContent = "Узел вне последовательности. Осталась одна ошибка.";
    return;
  }
  delete cell.dataset.miss;
  cell.dataset.hit = "";
  cell.disabled = true;
  pattern.children[index++].dataset.hit = "";
  if (index < sequence.length) {
    status.textContent = "Шаг " + (index + 1) + " из 4.";
    [...board.children].find((node) => !node.disabled)?.focus();
    return;
  }
  const reward = misses ? 60 : 100;
  score = Math.min(Number.MAX_SAFE_INTEGER, score + reward);
  try { localStorage.setItem("robotcyb-terminal-data", String(score)); } catch {}
  byId("score").textContent = score + " DATA";
  end("Связь восстановлена. +" + reward + " DATA.");
}
byId("restart").addEventListener("click", reset);
reset();`;

const assets = new Map([
  ["/terminal", [html, "text/html"]],
  ["/terminal/style.css", [css, "text/css"]],
  ["/terminal/game.js", [js, "application/javascript"]],
]);

export function terminalResponse(path) {
  const asset = assets.get(path);
  if (!asset) return null;
  return new Response(asset[0], { headers: {
    "Content-Type": asset[1] + "; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'",
    "X-Content-Type-Options": "nosniff",
  } });
}
