import { analytics, budgetNotice } from "./analytics.js";
import { everydayStore, parsePurchase, purchaseTitle } from "./everyday.js";

const title = "Учёт RobotCYB";
const money = n => (n / 100).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ₽";
const amount = text => Math.round(Number(text.replace(",", ".")) * 100);
const format = text => text.trim().replace(/\s+/gu, " ").toLowerCase();
const commands = [
  "Мои дела — /manager · Касса в Excel — /cashxlsx",
  "Учёт · суммы в рублях",
  "Поставщики — /contacts · Кому пора написать?",
  "Бюджет на месяц 15000 · /budget · Убери бюджет",
  "Прогноз запасов · Когда закончится пшеница?",
  "Сравни поставщиков: А 40 кг за 1350 доставка 100; Б 30 кг за 990 доставка 0",
  "Доход 3000 яйца",
  "Расход 500 доставка",
  "Сохранённые покупки уже входят в расходы.",
  "Я должен 1200 Ивану · Вернул 500 Ивану",
  "Мне должны 400 Антон · Мне вернули 100 Антон",
  "Приход 40 кг пшеница · Списать 5 кг пшеница",
  "Для остатков используй одно название и единицу. Покупки на склад заноси отдельно.",
  "Отчёт за неделю · Отчёт за месяц · Баланс · Долги · Запасы",
  "Сравни поставщиков: А 40 кг за 1350; Б 30 кг за 990",
  "Себестоимость 150 шт за 2400",
  "Прибыль: выручка 3000 затраты 2400",
  "Минимум 50 кг пшеница · Что докупить?",
].join("\n");

export async function undoEntry(db, owner, id, render) {
  const result = await db.prepare(`UPDATE everyday_items SET state = 'sent'
    WHERE owner_id = ? AND id = ? AND kind = 'note' AND title = ? AND state = 'saved'`)
    .bind(owner, id, title).run();
  return render(result.meta.changes ? "Операция отменена." : "Активная операция не найдена.");
}

export function suppliers(input) {
  const delivery = /доставка/iu.test(input);
  const offers = input.split(/[;\n]/u).map(part => {
    const match = /^(.{1,60}?)\s+(\d{1,7}(?:[.,]\d{1,2})?)\s*(кг|шт|л)\s+за\s+(\d{1,9}(?:[.,]\d{1,2})?)\s*₽?(?:\s*[, +]+доставка\s+(\d{1,9}(?:[.,]\d{1,2})?)\s*₽?)?$/iu.exec(part.trim());
    if (!match || !amount(match[2]) || !amount(match[4]) || (delivery && !match[5]) || (match[3].toLowerCase()==="шт" && amount(match[2])%100)) return null;
    return { name: match[1], unit: match[3].toLowerCase(), price: (amount(match[4])+amount(match[5]??"0")) * 100 / amount(match[2]) };
  });
  if (offers.length < 2 || offers.length > 10 || offers.some(x => !x || x.unit !== offers[0].unit)) {
    if(delivery) return "Укажи одинаковые единицы и доставку для каждого предложения. Для бесплатной напиши «доставка 0».";
    return "Укажи от 2 до 10 предложений в одной единице. Пример в /business.";
  }
  offers.sort((a,b)=>a.price-b.price);
  const unit=offers[0].unit;
  const lines=["Цена за "+unit+(delivery?" с доставкой за указанную партию":" без доставки"),
    ...offers.map(x=>x.name+" — "+money(x.price))];
  const diff=Math.round(offers[1].price)-Math.round(offers[0].price);
  lines.push(diff ? "«"+offers[0].name+"» дешевле на "+money(diff)+"/"+unit+" по сравнению с «"+offers[1].name+"»." : "Два лучших предложения равны с точностью до копейки.");
  return lines.join("\n");
}

export async function report(db, owner, query, now) {
  const shopping = query === "что докупить";
  const stock = query === "запасы" || shopping;
  const minimum = new Map();
  const debt = query === "долги";
  const days = query.endsWith("неделю") ? 7 : query.endsWith("месяц") ? 30 : 0;
  const from = days ? now - days * 86400000 : 0;
  const { results } = await db.prepare(`SELECT title,content FROM everyday_items
    WHERE owner_id = ? AND kind = 'note' AND state = 'saved' AND title IN (?,?)
    AND created_at BETWEEN ? AND ? ORDER BY created_at DESC, message_id DESC LIMIT 5001`)
    .bind(owner, title, purchaseTitle, from, now).all();
  if (results.length > 5000) return "Слишком много операций. Выбери более короткий период.";
  const totals = new Map();
  let income = 0, expense = 0, purchases = 0;
  for (const row of results) {
    if (row.title === purchaseTitle) {
      const purchase = parsePurchase(row.content);
      if (!purchase && !stock && !debt) return "Есть покупка с неясной суммой. Проверь записи перед подсчётом.";
      purchases += purchase?.total ?? 0;
      continue;
    }
    const { type, label, value, unit } = JSON.parse(row.content);
    if (type === "доход") income += value;
    if (type === "расход") expense += value;
    if (stock && unit) {
      const key = label + " · " + unit;
      if (type === "минимум") {
        if (!minimum.has(key)) minimum.set(key, value);
        continue;
      }
      totals.set(key, (totals.get(key) ?? 0) + (type === "приход" ? value : -value));
    }
    if (debt && ["я должен", "мне должны", "вернул", "мне вернули"].includes(type)) {
      const key = (type.startsWith("мне") ? "Мне должны · " : "Я должен · ") + label;
      totals.set(key, (totals.get(key) ?? 0) + (type.includes("вернул") ? -value : value));
    }
  }
  if (shopping) {
    if (!minimum.size) return "Задай запас, например «Минимум 50 кг пшеница».";
    const lines = [];
    for (const [key, limit] of minimum) {
      const current = totals.get(key) ?? 0;
      if (current < 0) lines.push(key + " — проверь отрицательный остаток");
      else if (current < limit) lines.push(key + " — докупить " + (limit - current) / 100);
    }
    return lines.join("\n") || "По заданным минимумам пополнение не нужно.";
  }
  if (stock || debt) {
    const lines = [...totals].filter(([,n]) => n).map(([key,n]) =>
      key + " — " + (stock ? n / 100 : money(n)) + (n < 0 ? " · проверь записи" : ""));
    return lines.length ? lines.join("\n") : "Ненулевых остатков нет.";
  }
  return [days ? "Последние " + days + " суток" : "За всё время", "Доходы — " + money(income),
    "Покупки — " + money(purchases), "Другие расходы — " + money(expense),
    "Разница — " + money(income - expense - purchases), "Долги и склад учитываются отдельно."].join("\n");
}

export async function businessReply(db, message, text, now, render) {
  const owner = message.from.id;
  const query = format(text).replace(/[?!]+$/u, "");
  if (await analytics(db,owner,query,now,render) !== false) return true;
  if (query === "/business" || query === "учёт") return render(commands);
  if (["отчёт за неделю","отчёт за месяц","баланс","долги","запасы","что докупить"].includes(query.replace("отчет","отчёт"))) {
    const answer = await report(db, owner, query.replace("отчет","отчёт"), now);
    for (let i = 0; i < answer.length; i += 3600) await render(answer.slice(i, i + 3600));
    return true;
  }
  const compare = /^сравни поставщиков\s*:\s*(.+)$/isu.exec(text);
  if (compare) return render(suppliers(compare[1]));
  const profit = /^прибыль:? выручка (\d{1,9}(?:[.,]\d{1,2})?) затраты (\d{1,9}(?:[.,]\d{1,2})?)$/u.exec(query);
  if (profit) {
    const difference = amount(profit[1]) - amount(profit[2]);
    return render((difference < 0 ? "Убыток" : "Прибыль") + " по указанным суммам — " + money(Math.abs(difference)));
  }
  const cost = /^себестоимость (\d{1,7}) (шт|кг|л) за (\d{1,9}(?:[.,]\d{1,2})?)$/u.exec(query);
  if (cost && +cost[1]) return render("На 1 " + cost[2] + " — " + money(amount(cost[3]) / Number(cost[1])));
  const cash = /^(доход|расход|я должен|мне должны|вернул|мне вернули) (\d{1,9}(?:[.,]\d{1,2})?)\s*(?:₽|руб\.?)? (.{1,80})$/u.exec(query);
  const stock = /^(приход|списать|минимум) (\d{1,7}(?:[.,]\d{1,2})?)\s*(кг|шт|л) (.{1,80})$/u.exec(query);
  if (!cash && !stock) return false;
  const [,type,number] = cash ?? stock;
  const value = amount(number);
  const unit = stock?.[3];
  const label = stock?.[4] ?? cash[3];
  if (!value || (unit === "шт" && value % 100)) return render("Проверь количество. Штуки записываю целыми числами.");
  const items = everydayStore(db);
  const row = await items.draft(owner, message.message_id, "note", title, JSON.stringify({ type, label, value, unit }), now);
  if (row.title !== title || row.state !== "draft") return true;
  if (!await items.save(owner, row.id, now)) return true;
  return render("Записал · " + type + " · " + label + " · " + (unit ? value / 100 + " " + unit : money(value)) + (type==="расход" ? await budgetNotice(db,owner,now) : ""),
    [[{ text: "Отменить запись", callback_data: "undoentry:" + row.id }]]);
}
