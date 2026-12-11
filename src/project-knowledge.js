// Shared project facts only. Private Telegram history lives separately in D1.
export const knowledgeUpdated = "2026-12-11";

export const projectKnowledge = {
  robotcyb: {
    title: "RobotCYB",
    match: /robot.?cyb|робот\s*циб|робот\s*сиб|роботц[иы]б/u,
    past: "The owner's original question was how to preserve experience and create a digital continuation of a person. The idea evolved toward bringing a digital assistant into the physical world and making it useful in ordinary life. RobotCYB became an independent local-first platform project. Early iterations included a macOS build and a Windows build, local Qwen models, speech recognition and speech synthesis. These were experiments, with different capabilities on each platform.",
    present: "RobotCYB is an independent, local-first AI platform project focused on turning digital assistance into practical action. Its vision is to connect voice, memory, knowledge and task workflows to everyday life and real infrastructure. In the owner's formulation, RobotCYB is the mind and CicadaFarm is the body. The project's Telegram pilot is ROBOTCYB ZERO; it is one interface to the larger project. Its staging implementation has private chat, separate conversations stored in D1, assignment cards, data export and deletion, Cloudflare Workers AI, and research with Wikipedia links. Project website: https://robotcyb.ai/. The main platform and website repository is c1cad4/robotcyb. Its README says static web publication does not start inference and the Mac API is not connected yet. c1cad4/ROBOTCYB-ZERO is the separate Telegram pilot repository, with bot @robotcyb_bot. Desktop experiments, the public website and the Telegram staging pilot are distinct delivery surfaces.",
    future: "Project plans include faster local voice, voice and text parity across devices, a broader sourced search, a private document library, task-specific assistants, and integrations for day-to-day farm operations.",
    ru: [
      "Откуда взялся. Идея выросла из размышлений о цифровом продолжении человека: как сохранить свой опыт и знания. Позже направление изменилось: цифровой помощник должен прийти в реальную жизнь и помогать с конкретными делами. Отсюда принцип «RobotCYB — разум, CicadaFarm — тело».",
      "Сейчас. RobotCYB — проект цифрового помощника для реальной жизни: голос, знания, память и работа с поручениями. «RobotCYB — разум, CicadaFarm — тело» описывает, как цифровая часть связана с настоящей фермой. ROBOTCYB ZERO — его Telegram-пилот с приватными диалогами, поручениями, экспортом и удалением данных, Workers AI и поиском по Википедии.",
      "Первые разработки. Локальные сборки для macOS и Windows, эксперименты с Qwen, распознаванием речи и синтезом голоса. На Windows отрабатывали запуск на ноутбуке, голос и задержку ответа.",
      "Где найти. Главный сайт — robotcyb.ai, репозиторий платформы и сайта — c1cad4/robotcyb. Сайт и локальный ИИ развиваются отдельно: по README Mac API ещё не подключён. В Telegram есть @robotcyb_bot, код этого пилота — c1cad4/ROBOTCYB-ZERO.",
      "Дальше. Быстрый локальный голос, полноценный веб-поиск, личная база документов, помощники для конкретных задач и интеграции с фермой.",
    ],
    links: ["https://robotcyb.ai/", "https://github.com/c1cad4/robotcyb", "https://github.com/c1cad4/ROBOTCYB-ZERO", "https://t.me/robotcyb_bot"],
  },
  cicadafarm: {
    title: "CicadaFarm / Цикада Ферма",
    match: /cicada|ciada|цикад|ферм/u,
    past: "CicadaFarm started as a real homestead in Primorsky Krai, centred on independent living close to nature. Early work included vegetable growing, poultry housing, water and drainage, and low-voltage solar experiments.",
    present: "CicadaFarm is associated with vegetables, berries, eggs, chickens, turkeys, goats and beekeeping. Project notes describe 12–24 V solar, irrigation, cameras and sensor experiments. Cicada is the farm identity. The phrase «RobotCYB is the mind and CicadaFarm is the body» expresses the owner's vision for bringing digital assistance into physical work.",
    future: "Plans include developing the apiary toward 100 bee colonies, expanding orchard and low-voltage monitoring, improving water and feed infrastructure, and exploring a community in the nearby valley. These are plans, not finished milestones.",
    ru: [
      "Раньше. Цикада Ферма выросла из хозяйства в Приморском крае с идеей самостоятельной жизни рядом с природой.",
      "Сейчас. Проект занимается огородом, ягодами, яйцами, птицей, козами и пчёлами. В хозяйстве развивают солнечное питание 12–24 В, полив, камеры и датчики. «RobotCYB — разум, CicadaFarm — тело» — формулировка замысла владельца.",
      "Дальше. Цель пасеки — 100 пчелосемей. В планах сад, развитие кормовой и водной инфраструктуры, мониторинг хозяйства и проект сообщества в долине.",
    ],
    links: ["https://github.com/c1cad4/cicadafarm-local", "https://c1cad4.github.io/cicadafarm-local/"],
  },
  cyb: {
    title: "Cyb, Cyber, Cyberia и Soft3",
    match: /\b(?:cyb|cyber|cyberia|soft3|cybergraph|cyberlink|bostrom)\b|кибери|киберграф/u,
    past: "Cyb and Cyber have public development histories. The Cyber releases include Bostrom. The Cyb release archive documents the v0.16 generation of the client. A release entry only establishes how that version was reported, not its current production status.",
    present: "Cyb is the digital robot and client of the separate Cyberia ecosystem. Cyber is a public project for collective knowledge and verifiable links. Soft3 is the underlying software stack. Its spec describes signed cyberlinks between files and verification components including Zheng and Nox. Related repositories include cybergraph, soma (machine mind), radio (communication), nu (Nushell source for Cyb), and blog (chronicle and knowledge). There is no established official affiliation between RobotCYB and Cyberia in these sources.",
    future: "Cyberia describes a long-term vision of a digital society organised around shared, verifiable knowledge and superintelligence. Soft3 describes Vault, safe storage and private synchronization, as an implementation target in its specification.",
    ru: [
      "Раньше. Историю Cyber и Cyb можно проследить по открытым репозиториям и релизам, включая Bostrom у Cyber и ветку релизов Cyb v0.16.",
      "Сейчас. Cyb — цифровой робот и клиент Cyberia. Cyber — проект коллективных знаний и проверяемых связей. Soft3 — программный стек. Среди компонентов есть cybergraph, soma, radio, nu, Zheng и Nox.",
      "Дальше. Cyberia описывает концепцию цифрового общества на основе общих проверяемых знаний. В спецификации Soft3 Vault описан как направление для защищённого хранения и приватной синхронизации.",
    ],
    links: [
      "https://github.com/orgs/cyberia-to/repositories",
      "https://github.com/cyberia-to/cyb",
      "https://github.com/cyberia-to/cyber",
      "https://github.com/cyberia-to/soft3",
    ],
  },
  mastercyb: {
    title: "MasterCYB / @mastercyb",
    match: /master\s*cyb|мастер\s*циб/u,
    past: "The public GitHub account mastercyb is credited with publishing Cyb and Cyber/Bostrom releases.",
    present: "MasterCYB is a public contributor and release author in the Cyberia ecosystem. Cite release pages for this attribution. The available evidence does not establish a legal identity, a formal current title, sole ownership of Cyberia, or authorship of RobotCYB.",
    future: "Discuss Cyberia's published plans as project goals. Attribute personal plans to MasterCYB only with a direct public source.",
    ru: [
      "В истории релизов GitHub пользователь mastercyb указан как автор публикаций Cyb и Cyber/Bostrom.",
      "Подтверждённая связь — участие в разработке экосистемы Cyberia и публикация релизов. Для подробностей смотри историю релизов.",
      "Планы Cyberia описывай как планы проекта. Личные планы MasterCYB требуют прямого публичного источника.",
    ],
    links: ["https://github.com/cyberia-to/cyb/releases", "https://github.com/cyberia-to/cyber/releases"],
  },
};

export function projectContext(prompt) {
  const subject = prompt.toLowerCase();
  const matches = Object.values(projectKnowledge).filter((entry) => entry.match.test(subject));
  if (!matches.length) return "";
  return "\nUse this dated project reference when relevant. Separate history, current capabilities, and plans. State uncertainty about later changes. Never confuse RobotCYB with Cyb or infer affiliation, personal identity, or ownership. Cite only supplied URLs for this project reference.\n" +
    matches.map(({ title, past, present, future, links }) =>
      `[${title}; ${knowledgeUpdated}] Past: ${past}\nPresent: ${present}\nFuture plans: ${future}\nSources: ${links.join(" ")}`).join("\n\n");
}

export function knowledgeCard(topic, russian) {
  const key = topic.toLowerCase().trim();
  const entry = Object.hasOwn(projectKnowledge, key) ? projectKnowledge[key] :
    key ? Object.values(projectKnowledge).find((item) => item.match.test(key)) : null;
  if (!entry) {
    return russian
      ? "База знаний RobotCYB\n/knowledge robotcyb — история и планы\n/knowledge cicadafarm — Цикада Ферма\n/knowledge cyb — Cyberia и Soft3\n/knowledge mastercyb — автор релизов Cyb и Cyber"
      : "RobotCYB project knowledge\n/knowledge robotcyb\n/knowledge cicadafarm\n/knowledge cyb\n/knowledge mastercyb";
  }
  const paragraphs = russian ? entry.ru :
    ["Past. " + entry.past, "Present. " + entry.present, "Plans. " + entry.future];
  return `${entry.title} · ${knowledgeUpdated}\n\n${paragraphs.join("\n\n")}\n\n${entry.links.join("\n")}`;
}

export function projectComparison(question, russian) {
  const subject = question.normalize("NFKC").toLowerCase().trim();
  const names = subject.replace(projectKnowledge.robotcyb.match, " ");
  if (subject.length > 200 || !projectKnowledge.robotcyb.match.test(subject) ||
      !/\bcyb\b|\bcyb\.ai\b|(?:^|\s)циб(?:\s|[?.!,]|$)/u.test(names) ||
      !/отлич|разниц|сравни|\bdiffer\w*\b|\bcompar\w*\b|\bversus\b|\bvs\b/u.test(subject)) return null;

  return russian ? [
    "RobotCYB — проект цифрового помощника для реальной жизни. Мы соединяем голос, память, знания и поручения, чтобы помощник был полезен в повседневных делах и на ферме. Идея проекта: «RobotCYB — разум, CicadaFarm — тело». Он вырос из идеи сохранить человеческий опыт и перенести цифровую помощь в реальную жизнь. У проекта есть сайт robotcyb.ai, локальные сборки и Telegram-пилот. Локальный голос и интеграции с хозяйством продолжают развиваться.",
    "Cyb — цифровой робот и клиент команды Cyberia. Он развивается как интерфейс к их экосистеме, в которой Cyber и Soft3 отвечают за работу с коллективными знаниями и проверяемыми связями.",
    "Главное различие в том, для чего их строят. RobotCYB помогает человеку работать со своими делами и связывает ИИ с реальным хозяйством. Cyb даёт человеку интерфейс к общей сети и знаниям Cyberia.",
    "https://robotcyb.ai/\nhttps://github.com/c1cad4/robotcyb\nhttps://github.com/cyberia-to/cyb",
  ].join("\n\n") : [
    "RobotCYB is a local-first AI assistant project for practical work and everyday life. It combines work on voice, memory, knowledge and assignments. The guiding idea is that RobotCYB is the mind and CicadaFarm is the body. It grew from the idea of preserving human experience and bringing digital assistance into physical life. The project has a website, desktop experiments and a Telegram pilot. Local voice and farm integrations are still developing.",
    "Cyb is the digital robot and client of Cyberia. It is an interface to their broader ecosystem, where Cyber and Soft3 support collective knowledge and verifiable links.",
    "The main difference is purpose: RobotCYB connects AI to personal work and real-world operations. Cyb connects people to Cyberia's shared network and knowledge.",
    "https://robotcyb.ai/\nhttps://github.com/c1cad4/robotcyb\nhttps://github.com/cyberia-to/cyb",
  ].join("\n\n");
}
