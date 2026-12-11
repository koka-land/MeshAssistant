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
| 2 | I | открыть `probe.html` в инкогнито, «Read» | `workerIncognito: true`, другой `instance` (изоляция worker) |
| 3 | N | открыть `http://127.0.0.1:8765/set?v=normal`, затем в probe «Write» | cookie `normal` |
| 4 | I | открыть `http://127.0.0.1:8765/set?v=private`, затем в probe «Write» | cookie `private` |
| 5 | N и I | «Read» в обеих | `localLabKeys` и `sessionLabKeys` видят ключи обоих режимов: оба storage-area общие |
| 6 | N и I | «Read» | Сверить результаты владельца ниже. В incognito `cookieDefault` и фактический fetch правильные, но `getAllCookieStores()` не возвращает store вкладки probe, поэтому явная проверка не подтверждена. |
| 7 | N, I | открыть `http://127.0.0.1:8765/page` в обычной вкладке и в инкогнито | эхо cookie на странице совпадает с `workerFetchCookie` того же режима |
| 8 | N | «Pause own queue», затем «Read» в I | `otherModeQueueSeen.paused` в I — `false` (очереди независимы) |
| 9 | N и I | «Read» после ожидания 60 с, затем принудительная остановка worker в `chrome://serviceworker-internals` (Stop), снова «Read» | `restartedSinceLastRead: true`, `sessionLabKeys` сохранились |
| 10 | — | подождать минуту после «Write» в обоих | `alarmFires` и `alarmNames` показывают, видит ли каждый процесс оба будильника |
| 11 | I | закрыть все окна инкогнито, затем открыть новое и probe, «Read» | Фактический результат: cookies и alarms очищены, но приватные ключи `storage.session` сохранились; очистка не сработала. |
| 12 | N | «Read» после шага 11 | обычные ключи и cookie `normal` не изменились |

## Что означают поля `read`

- `workerIncognito` — фактический `chrome.extension.inIncognitoContext` в worker; `instance`, `restartedSinceLastRead` — идентичность и перезапуск worker.
- `localLabKeys`, `sessionLabKeys` — видимость ключей между процессами.
- `cookieStores` — store и число вкладок в каждом.
- `cookieDefault` — результат `chrome.cookies.get` без `storeId`.
- `cookieExplicit` — результат чтения с ID store, содержащего вкладку probe.
- `cookieStoreMatches` — подтверждено ли членство `sender.tab.id` в выбранном store и совпадение режима вкладки с режимом worker.
- `cookieValuesMatch` — оба значения Cookie API совпали с cookie, полученным сервером от fetch из worker. При ошибке чтения — `false`.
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

## Практические результаты владельца

| Проверка | Результат |
|---|---|
| Изоляция worker | Подтверждена: normal `workerIncognito: false`, incognito `workerIncognito: true`. |
| Видимость хранилищ | `storage.local` и `storage.session` общие между процессами. |
| Перезапуск worker | Состояние `storage.session` сохраняется в обоих режимах. |
| Cookie store в normal | `cookieDefault` и `cookieExplicit` возвращают `normal`, `storeId: 0`; `cookieStoreMatches` и `cookieValuesMatch` — `true`. |
| Cookie store в incognito | Worker сообщает `workerIncognito: true`; `cookieDefault` возвращает `private`, `storeId: 1`, но `getAllCookieStores()` показывает только `storeId: 0`. Probe не найден в перечисленных stores, поэтому `cookieExplicit` — `Error: No cookie store contains the probe tab`, `cookieStoreMatches: false`, `cookieValuesMatch: false`. Это ошибка поиска store до вызова `cookies.get` с явным `storeId`; явное чтение с `storeId: 1` не проверено. |
| Сетевые cookies | Worker fetch и запросы из обычных веб-вкладок получают правильные cookies своего режима. |
| Alarms и очереди | Alarms независимы; разделение ключей обеспечивает независимое управление очередями. |
| Закрытие последнего окна incognito | Cookies и alarms исчезают, но приватная очередь и ключи `storage.session` сохраняются. Экспериментальная очистка не сработала. |

### Интерпретация результатов

- `cookieDefault.storeId: 1` подтверждает ID store, указанный Chrome у cookie, полученной без явного `storeId`. Но поскольку перечисление stores в этом процессе не содержит `1`, это наблюдение само по себе не подтверждает, что ID можно использовать для маршрутизации запроса или проверки принадлежности вкладки. Не смешивать ID `0` и `1` между split-процессами.
- `cookieValuesMatch: false` в incognito означает, что измерительный путь не получил явное cookie-чтение из store выбранного по вкладке; это не противоречит правильному private cookie в worker fetch и веб-вкладке.
- `windows.onRemoved` не очистил данные на практике. Не полагаться на событие как на единственный механизм очистки.

## Производственное направление (не реализовано)

- Целевой вариант: `incognito: split` плюс минимальное явное разделение рабочего состояния. Фактически общие `storage.local` и `storage.session` нельзя считать изолированными только из-за split.
- Будильник как идентификатор приватной сессии не использовать.
- Не возобновлять приватную очередь и не показывать устаревшие приватные данные новому пользователю, если принадлежность текущей приватной сессии и рабочего контекста не подтверждена. Не переносить приватные рабочие данные в `storage.local` как запасной вариант.
- Настройки, полученные от образовательной организации (включая пороги оценок), не считать общими визуальными настройками.
- Лабораторный этап завершён с ограничениями: очистка через `windows.onRemoved` не сработала; соответствие incognito `cookieDefault.storeId` значению из `getAllCookieStores()` не установлено; явное чтение с `storeId: 1` не проверено.

## Ограничения

- Стенд не запускает Chrome автоматически: поведение проверяется вручную и фиксируется владельцем.
- `Secure` cookie для `127.0.0.1` должен приниматься Chrome. Если в шаге 3 `workerFetchCookie` всегда `null`, фиксировать как ограничение стенда, а не как результат.
- Экспериментальная очистка вызывается из incognito worker при `windows.onRemoved`, если `chrome.windows.getAll()` больше не показывает incognito-окон. По практическому результату она не очистила приватные ключи `storage.session`; не считать этот механизм рабочим или пригодным для production.
- `runtime.onSuspend` намеренно не используется: он также происходит при обычной выгрузке service worker.
- В практическом результате incognito worker получил `cookieDefault.storeId: 1`, тогда как `getAllCookieStores()` вернул только store `0`. Не считать список stores исчерпывающим в incognito split-контексте и не трактовать `storeId` как глобальный идентификатор normal/incognito.
- `cookieExplicit` использует ID store, найденного по членству вкладки probe в `getAllCookieStores()`. В incognito такой store не найден; явное чтение с `storeId: 1` отдельно не проверялось.
- Механизм очистки — только проверка гипотезы, не производственное решение. Перед внедрением нужна отдельная приёмка.
- Значения в `lab.*` синтетические. Приватные данные не пишутся в `storage.local`, кроме маркера видимости `lab.local.probe.*`.
