// Instructions for a verified, isolated council round; never grants an action.
export const councilScoutSuffix = " [room-council]";
export const councilScoutRole = "исследователь спроса; опиши один способ проверить реальные заявки или повторные покупки. Укажи наблюдаемую метрику, предложенный порог и недостающие данные. Не подменяй покупки интересом.";
export const councilBobRole = "проверяющий расходы и риски; опиши один отдельный эксперимент для себестоимости, доставки или риска непроданных остатков. Укажи наблюдаемую метрику, предложенный порог и недостающие данные. Не повторяй исследование спроса.";
export const decisionInstruction = "Ответь только JSON с полями status, evidence, metric, missing, next. status: wait, missing или expand. evidence: что реально подтверждено, не предположение. metric: единица измерения и порог решения; если порог неизвестен, скажи это. missing: какие данные отсутствуют (пусто лишь при их наличии). next: один следующий обратимый шаг. Не выдавай обсуждение или прогноз за измерение. Значения строк до 200 символов.";
const fields = ["evidence", "metric", "missing", "next"];
const sanitize = s => typeof s === "string" && s.length <= 240 && !/https?:|www\.|t\.me|@|\/|\p{Cf}/iu.test(s)
  ? s.replace(/\s+/gu," ").trim() : null;
export function councilDecision(raw) {
  let obj;
  try { obj=JSON.parse(raw); } catch { return null; }
  if(!obj || !["wait","missing","expand"].includes(obj.status))return null;
  const [evidence,metric,missing,next]=fields.map(k=>sanitize(obj[k]));
  if(!evidence||!metric||missing===null||!next)return null;
  // Telegram opinions are not independent evidence. Expansion cannot be confirmed here.
  const status=obj.status==="wait"?"Подождать":"Не хватает подтверждённых данных";
  return [`Рекомендация: ${status}`,`Основание совета: ${evidence}`,`Метрика и порог: ${metric}`,`Проверить: ${missing || "исходные данные независимо"}`,`Следующий шаг: ${next}`].join("\n");
}
