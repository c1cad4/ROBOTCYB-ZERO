# RobotCYB HUB and games — staged rollout

Live Mini App: https://c1cad4.github.io/signal-001/hub.html
Main App deep link: https://t.me/robotcyb_bot?startapp=hub

The navigation module is additive. Set HUB_NAVIGATION_ENABLED=on only after staging acceptance. It is off by default. No DB migrations, wallet access, tokens, profile data or psychological scores are needed.

Commands: /hub, /games, /play, /eye, /game. Private chats only for unqualified commands; in groups explicitly address @robotcyb_bot. Public navigation intentionally exposes only fixed public links. Existing commands remain unchanged. The command UI supports RU/EN/ZH using the client's language code.

Classic Gaming API is gated independently by SIGNAL_GAME_SHORT_NAME. Register SIGNAL 001 using BotFather /newgame with a distinct classic short name, then set the exact registered name in the isolated worker environment. The handler supports sendGame, game callback URL and explicit inline query "signal 001". No high score system yet. Do not promise shared scores until server-side validation and persistence exist.

Before enabling:
1. Confirm which deployed worker and commit serve the actual bot. Do not deploy the pilot main branch over production. 
2. Run npm test under Node 24, staging tests with a dedicated test bot and environment, then smoke-test existing callbacks and access boundaries.
3. For staging use a game registered with that staging bot, or keep classic registration unset. Test group mention with the configured test bot username (current group suffix is explicitly robotcyb_bot).
4. Confirm Telegram webhook subscriptions include message, callback_query and inline_query; preserve all existing event subscriptions and secret. Do not change production webhook as part of this PR.
5. Publish the command list only once commands are live; add RU/EN/ZH descriptions without removing existing commands.
6. Classic games: test a real game message, inline query, and callback launch on Telegram clients. The game has local progress only. Keep Bot-to-Bot communication, Group Privacy, secretary/management permissions unchanged until separately reviewed.
7. Rollback: unset HUB_NAVIGATION_ENABLED; leave Main App and Menu Button in place. The three current Mini Apps remain accessible.
