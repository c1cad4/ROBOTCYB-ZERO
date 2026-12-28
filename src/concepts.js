// Local topic links for discovery only. Never use to identify a product or price.
const topics=[
  ["пасека",/^(?:пасек|пасеч|пчел|уль[яеюи]|улей|медосбор)/u],
  ["корма",/^(?:комбикорм|корм(?:а|ов|ом|ами|у|е|ы)?$|рацион)/u],
  ["птица",/^(?:куриц|кур[ыау]|куроч|несуш|птиц|птицевод|птичник)/u],
  ["закупки",/^(?:поставщик|закуп|снабжен|продавец|продавц)/u],
  ["оплата",/^(?:платеж|оплат|задолжен|долг(?:а|и|ов|у|ом)?$)/u],
  ["энергия",/^(?:электричеств|энерг|электроснабж|аккумулятор|инвертор)/u],
  ["перевозка",/^(?:доставк|логистик|перевозк|транспортировк)/u],
];
export function concepts(text){
  const found=new Set();
  for(const word of text.toLowerCase().replaceAll("ё","е").match(/[а-я]{3,}/gu)??[]){
    for(const [name,re] of topics)if(re.test(word))found.add(name);
  }
  return found;
}
