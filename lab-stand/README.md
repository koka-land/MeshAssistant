# NSC-LAB-001 — стенд проверки поведения Chrome

Синтетический стенд. Не производственное расширение, не МЭШ, без реальных данных.
Расширение: `extension/` (`"incognito": "split"`, разрешения `storage`, `alarms`, `cookies`).
Сервер: `server/server.js`, только `127.0.0.1:8765`.

## Подготовка

1. Node.js 18+.
2. Запуск сервера (отдельное окно терминала, оставить открытым):
   `node lab-stand/server/server.js`
3. Chrome: `chrome://extensions` → «Режим разработчика» → «Загрузить распакованное» → папка `lab-stand/extension`.
4. Для расширения включить «Разрешить в режиме инкогнито» (без этого инкогнито-процесса не будет).
5. Скопировать ID расширения. Страница: `chrome-extension://<ID>/probe.html`.

## Ручная проверка

Все проверки выполнять в обычном окне (`N`) и в окне инкогнито (`I`). Тексты ответов страницы probe сохранять в таблицу ниже.

| Шаг | Где | Действие | Ожидание |
|---|---|---|---|
| 1 | N | открыть `probe.html`, «Read» | `instance` записан; `cookieStores` содержит обычный store |
| 2 | I | открыть `probe.html` в инкогнито, «Read» | другой `instance` (изоляция worker) |
| 3 | N | открыть `http://127.0.0.1:8765/set?v=normal`, затем в probe «Write» | cookie `normal` |
| 4 | I | открыть `http://127.0.0.1:8765/set?v=private`, затем в probe «Write» | cookie `private` |
| 5 | N и I | «Read» в обеих | `localLabKeys` видит `lab.local.probe.*` обоих режимов (storage.local общий); `sessionLabKeys` — только свой режим (проверить) |
| 6 | N и I | «Read» | `workerFetchCookie` в N = `normal`, в I = `private` (fetch из worker с `credentials: include`) |
| 7 | N, I | открыть `http://127.0.0.1:8765/page` в обычной вкладке и в инкогнито | эхо cookie на странице совпадает с `workerFetchCookie` того же режима |
| 8 | N | «Pause own queue», затем «Read» в I | `otherModeQueueSeen.paused` в I — `false` (очереди независимы) |
| 9 | N и I | «Read» после ожидания 60 с, затем принудительная остановка worker в `chrome://serviceworker-internals` (Stop), снова «Read» | `restartedSinceLastRead: true`, `sessionLabKeys` сохранились |
| 10 | — | подождать минуту после «Write» в обоих | `alarmFires` и `alarmNames` показывают, видит ли каждый процесс оба будильника |
| 11 | I | закрыть все окна инкогнито, открыть снова, открыть `probe.html`, «Read» | `sessionLabKeys` без `.private` (очистка) или с ним (фиксировать как ограничение); `workerFetchCookie` = `null` (cookie инкогнито очищен) |
| 12 | N | «Read» после шага 11 | обычные ключи и cookie `normal` не изменились |

## Что означают поля `read`

- `instance`, `restartedSinceLastRead` — идентичность и перезапуск worker.
- `localLabKeys`, `sessionLabKeys` — видимость ключей между процессами.
- `cookieStores` — store и число вкладок в каждом.
- `workerFetchCookie` — cookie, который сервер получил от fetch из worker.
- `alarmNames`, `alarmFires` — будильники и срабатывания в этом процессе.

## Результаты (заполняет владелец)

| Проверка | Наблюдение | Вердикт |
|---|---|---|
| 1. Изоляция worker | | |
| 2. Видимость local / session | | |
| 3. session после выгрузки worker | | |
| 4. Очистка после закрытия инкогнито | | |
| 5. Изоляция alarms | | |
| 6. Cookie store: fetch worker и вкладка | | |
| 7. Независимость очередей | | |

## Ограничения

- Стенд не запускает Chrome автоматически: поведение проверяется вручную и фиксируется владельцем.
- `Secure` cookie для `127.0.0.1` должен приниматься Chrome. Если в шаге 3 `workerFetchCookie` всегда `null`, фиксировать как ограничение стенда, а не как результат.
- Механизм очистки `windows.onRemoved` в стенде — только проверка гипотезы, не решение для производства. Перед внедрением нужна отдельная приёмка.
- Значения в `lab.*` синтетические. Приватные данные не пишутся в `storage.local`, кроме маркера видимости `lab.local.probe.*`.
