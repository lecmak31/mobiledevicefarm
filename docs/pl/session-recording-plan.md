# Dziennik akcji sesji — plan wdrożenia (podejście A)

[English](../en/session-recording-plan.md) · **Polski**

Realizuje podejście A z [session-recording.md](session-recording.md): nazwa
elementu ze zrzutu drzewa UI, w wariancie ze **stałym połączeniem
`UiAutomation`** (zrzut ~100–300 ms zamiast 1–5 s). Napisane tak, żeby całość
dała się **bezpiecznie włączyć, wyłączyć i usunąć** — to jest wymóg nadrzędny,
nie dodatek.

## Stan wdrożenia

- **Faza 0 + 1 — zrobione.** Moduł `provider/src/recording/` (recorder + registry),
  hak w `worker.ts:handleInput`, trasy providera `/recording/{start,stop}` i
  pobranie `/artifacts/actions/:sessionId`, funkcje serwera
  `startActionCapture`/`finishActionCapture` wpięte w `control`/`release`,
  ustawienie `artifacts.actions.enabled` (domyślnie wyłączone) z przełącznikiem
  w ustawieniach farmy, pobieranie w liście artefaktów. Testy:
  `provider/tests/recording.test.ts`.
- **Faza 2a — zrobione (nazwy elementów).** `namer.ts` (trafienie współrzędnej
  w drzewo, opis po `resource-id`/tekście/opisie/klasie, dobór z klikalnego
  kontenera, brak nazwy dla pustego tła). Szew `ZrodloDrzewa` w `registry.ts`:
  nazwa jest **dodatkiem** — surowy wpis leci na dysk od razu, a nazwę dopisuje
  osobna linia z tym samym `id`, w tle, best-effort (jeden zrzut naraz na
  urządzenie). Źródło na teraz: `dump-uiautomator.ts` (leniwy `uiautomator dump`,
  wpięty w `index.ts`). Testy: `namer.test.ts` + nazywanie w `recording.test.ts`.
- **Redakcja pól hasła — zrobione, przełączalna (domyślnie WYŁĄCZONA).**
  Ustawienie `artifacts.actions.redactPasswords` — na farmie testowej domyślnie
  wyłączone, bo ma widzieć wszystko, co wpisano; na środowisku współdzielonym
  włącza się je świadomie. Gdy włączone, działa fail-safe: tekst trafia jawnie
  **tylko** po potwierdzeniu, że dotknięte pole jest zwykłym polem tekstowym bez
  flagi hasła. Każde dotknięcie unieważnia wiedzę o polu (zatrzask
  `nieznane`→`haslo`/`zwykle`), więc dotknięcie pola hasła tuż przed pisaniem nie
  zdąży wpuścić hasła jawnie, zanim wróci zrzut. `namer` rozpoznaje pole hasła
  (`password="true"`) i pole tekstowe (`EditText`), i nie niesie tekstu pola
  hasła. Redakcja działa tylko przy włączonym nazywaniu (jest źródło drzewa) —
  bez drzewa nie da się rozpoznać pól i zachowujemy się jak faza 1. Skutek
  uboczny przy leniwym zrzucie: dopóki zrzut nie potwierdzi „zwykłego" pola,
  tekst bywa ukrywany zachowawczo; z demonem (2b, drzewo natychmiast) redakcja
  robi się precyzyjna. **Uwaga — czego to NIE łapie:** klawiatura PIN-u to zwykłe
  przyciski z cyfrą (`Button "5"`), nie pole hasła — cyfry PIN-u wstukiwane na
  ekranie wciąż widać po nazwach przycisków.
- **Faza 2b — zrobione (demon `UiAutomation`), zwalidowane na sprzęcie.**
  `packages/uidump/` (Java, build bez Gradle → `vendor/mdf-uidump.jar`) trzyma
  jedno połączenie `UiAutomation` i zwraca drzewo bez `waitForIdle`. Klient
  `dump-daemon.ts` wgrywa jar, uruchamia go przez `adb shell app_process`
  i rozmawia ramką `DUMP`/`---MDF-END---`; wpięty w `index.ts` jako pierwsze
  źródło (leniwy zrzut zostaje jako cofnięcie), start/stop w trasach
  `/recording/*`. **Zmierzone na Samsungu Galaxy A34, Android 16 (SDK 36):**
  demon wstaje ~0,9 s, zrzuty **11–77 ms** (wobec 1–5 s leniwego). `namer`
  i `registry` bez zmian. Połączenie z flagą `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES`,
  żeby nie ubić TalkBacka.
  - **Znana interakcja do domknięcia:** naraz może istnieć jedno połączenie
    `UiAutomation`. Gdy demon działa (w trakcie nagrywania), `uiautomator dump`
    z audytu dostępności (`/a11y-audit`, `/accessibility/dump`) na tym samym
    urządzeniu się z nim pobije. Docelowo audyt powinien w takiej chwili brać
    drzewo od demona; na teraz audyt w trakcie nagrywanej sesji może zawieść.
- **Fazy 3–4 — do zrobienia** (przejścia ekranów, czytelny podgląd).

**Znaleziona przy okazji rzecz do zapamiętania:** pisanie tekstu i klawisze NIE
idą gniazdem scrcpy (`handleInput`), tylko trasami HTTP `/input` i `/keyevent`
(przez `input text` / `input keyevent`). Dlatego przechwyt jest w **dwóch**
miejscach: dotknięcia i przewinięcia łapie hak w `worker.ts:handleInput`, a tekst
i klawisze — `recordAction` w tych dwóch trasach `api.ts`. Oba wywołania są
no-opem, gdy urządzenie nie jest nagrywane.

## Zasada nadrzędna: moduł izolowany

Wszystko, co tu powstaje, ma spełniać ten kontrakt:

1. **Wyłączony = zero kosztu i zero wpływu.** Przy wyłączonym przełączniku
   `handleInput` w workerze wykonuje jedno sprawdzenie „czy nagrywam ten
   serial" i wraca. Żadnego zrzutu, żadnego procesu na telefonie, żadnego
   opóźnienia sterowania.
2. **Usunięcie = skasowanie katalogu.** Cały kod providera mieszka w jednym
   katalogu `provider/src/recording/`. Usunięcie modułu to skasowanie tego
   katalogu, jednej linii-haka w `worker.ts`, kilku tras-przekaźników w
   `server` i wpisu w rejestrze ustawień. Nic nie zostaje.
3. **Nic trwałego na telefonie.** Podejście A **nie instaluje aplikacji, nie
   włącza usługi dostępności i nie pisze do `Settings.Secure`.** Demon zrzutu
   (niżej) to plik `.jar` w `/data/local/tmp` uruchamiany przez `app_process`
   — dokładnie jak `scrcpy-server.jar`, który farma i tak tam wgrywa.
   „Usunięcie z telefonu" to `rm` jednego pliku; po restarcie telefonu i tak
   nie ma po nim śladu.
4. **Bez migracji bazy.** `session_artifacts.kind` to `varchar(20)` bez enuma
   (`server/src/db/schema.ts`), więc nowy rodzaj `actions` nie wymaga zmiany
   schematu. Dziennik jest wskaźnikiem do pliku na providerze — tym samym
   modelem co logcat.
5. **Nie może wywrócić sesji.** Start, zbieranie i zapis dziennika są objęte
   `try/catch`, który w razie awarii milczy — jak `startLogcatCapture`
   i `auditDeviceAction`. Awaria nagrywania nie zabiera testerowi telefonu.

## Przełącznik i widoczność

Jeden klucz w zamkniętym rejestrze `SETTINGS` (`server/src/services/settings.service.ts`),
**domyślnie wyłączony** — inaczej niż logcat, bo dziennik akcji niesie wpisywany
tekst i nagrywa się dopiero po świadomym włączeniu:

```ts
'artifacts.actions.enabled': { default: false, type: 'boolean' },
```

Widoczność i retencja **wprost z istniejącego mechanizmu** — nie budujemy
nowego: dziennik trafia do `session_artifacts`, więc `listArtifacts`
(tylko właściciel, administrator widzi wszystko) i `pruneArtifacts`
(`artifacts.retentionDays`) obejmują go bez zmian.

## Struktura modułu

```
packages/provider/src/recording/
  registry.ts       # stan per serial: start/record/stop; singleton
  recorder.ts       # buforuje zdarzenia, zapisuje plik, zwraca wskaźnik
  namer.ts          # trafienie (x,y) w drzewo → nazwa; używa a11y-audit.ts
  dump-client.ts    # klient demona zrzutu (socket przez adb forward)
packages/uidump/     # demon zrzutu na urządzenie (osobny artefakt, jak agent/)
  src/.../Main.java
  build.sh          # javac + d8, bez Gradle — wzorzec z packages/agent
  → vendor/mdf-uidump.jar
```

Zmiany poza modułem — wszystkie jednoliniowe i odwracalne:

- `worker.ts:handleInput` — jedno wywołanie `recording.record(this.serial, …)`.
- `provider/src/api.ts` — trasy `/devices/:serial/recording/{start,stop}`.
- `server/src/routes/devices.ts` — start przy `control`, stop przy `release`
  (obok `startLogcatCapture`/`finishLogcatCapture`).
- `server/src/services/artifact.service.ts` — wstawienie wiersza `kind:'actions'`.
- `server/src/services/settings.service.ts` — jeden klucz.
- `web` — nowy komponent podglądu dziennika (dodatkowy, nie rusza istniejących).

## Fazy

Każda faza jest osobno wdrażalna i osobno odwracalna. Po Fazie 1 masz już
działający produkt (co/gdzie/kiedy + wpisany tekst); nazwy elementów dokłada
Faza 2.

### Faza 0 — szkielet i kill switch

- Rejestr ustawień: `artifacts.actions.enabled` (domyślnie false).
- Pusty `recording/registry.ts` z `start/record/stop`, gdzie `record` jest
  no-opem, dopóki serial nie jest nagrywany.
- Hak w `worker.ts:handleInput` — jedna linia, przy wyłączonym module nic nie
  robi.
- **Efekt:** nic się nie zmienia w działaniu; można scalić i zostawić uśpione.

### Faza 1 — przechwyt surowych akcji (bez nazw)

- `recorder.ts`: bufor zdarzeń per (serial, sessionId), zapis do pliku przy
  stopie, zwrot `{ sizeBytes, eventCount }`. Wzorzec `logcat-capture.ts`
  (gzip w locie, twardy limit rozmiaru, `zamkniete` odrzuca spóźnione porcje).
- Zdarzenie: `{ ts, typ: touch|key|text|scroll, akcja, x, y, tekst?, keyCode? }`.
  Współrzędne znormalizowane 0..1 (tak przychodzą do `handleInput`).
- Trasy providera `/recording/start` `{sessionId}` i `/recording/stop`
  `{sessionId}` → serwer woła je przy `control`/`release`, przekazuje `sessionId`
  (dokładnie jak logcat).
- Wpis do `session_artifacts` kind `actions`; pobranie pliku istniejącą trasą
  artefaktów.
- Web: minimalny podgląd — lista „12:03:41 dotknięcie (0.42, 0.78) · wpisano
  »janek«". Pobranie przez istniejący mechanizm artefaktów.
- **Efekt:** pełny przebieg „co robił człowiek" bez inferencji, z wpisanym
  tekstem (w tym hasła, które sami wysłaliśmy). Bez nazw elementów.
- **Odwracalność:** wyłącznik gasi zbieranie; usunięcie = skasowanie plików
  modułu + haka.

### Faza 2 — demon zrzutu (stałe `UiAutomation`) i nazwy elementów

To jest sedno wariantu „stałego UiAutomation".

- `packages/uidump/` — mały program `app_process` (jak `packages/agent`, build
  `javac` + `d8`, bez Gradle), zbudowany do `vendor/mdf-uidump.jar`. Trzyma
  **jedno** połączenie `UiAutomation`, nasłuchuje `WINDOW_CONTENT_CHANGED`
  i utrzymuje świeży korzeń drzewa; na zapytanie po lokalnym gnieździe zwraca
  bieżącą hierarchię jako XML (ten sam format co `uiautomator dump`).
- `dump-client.ts` — provider wgrywa `.jar` leniwie przy pierwszym nagrywaniu,
  uruchamia demona, robi `adb forward` na jego gniazdo; przy stopie sesji
  ubija proces. Wgranie i uruchomienie idą przez istniejący `executeShell`/adb.
- `namer.ts` — na `touch`/`down` pobiera z demona bieżące drzewo, parsuje
  **istniejącym** `parsujDrzewo` (`android/a11y-audit.ts`), przelicza `(x,y)`
  na piksele, wybiera najmniejszy `Wezel` zawierający punkt i opisuje go
  **istniejącym** `nazwaElementu`, w kolejności `resource-id → tekst →
  content-desc → klasa → współrzędne`. Zapytanie jest **asynchroniczne i nie
  blokuje** ścieżki sterowania: surowe zdarzenie zapisujemy natychmiast, nazwę
  dopinamy do niego po id; gdy zrzut się spóźni albo padnie, zostaje samo
  „dotknięcie (x, y)".
- **Efekt:** „kliknął **Zaloguj** (`app:id/login`)". Wynik klasy Session
  Explorera, bez instalowania czegokolwiek.
- **Odwracalność:** wyłącznik przestaje wgrywać i uruchamiać demona; usunięcie
  = skasowanie `packages/uidump/`, `vendor/mdf-uidump.jar` i `dump-client.ts`.
  Faza 1 działa dalej bez nazw.

#### Konflikt do rozstrzygnięcia z góry

Naraz może istnieć **tylko jedno** połączenie `UiAutomation`, a `uiautomator dump`
używany przez audyt dostępności (`api.ts` → `/a11y-audit`, `/accessibility/dump`)
otwiera własne. Gdy demon działa:

- audyt musi **przejść przez demona** (pobrać drzewo od niego), a nie odpalać
  własny `uiautomator dump` — inaczej dwa połączenia się pobiją;
- demon ustawia `FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES`, żeby nie wyłączyć
  TalkBacka — na nim opiera się ręczna część audytu dostępności farmy.

To jedyne realne sprzężenie nowego modułu z istniejącą funkcją; trzeba je
zaprojektować, zanim demon wejdzie.

### Faza 3 — przejścia ekranów i FLAG_SECURE

- Strumień zdarzeń WindowManagera z logcatu, sterowany zdarzeniem, nie
  odpytywaniem:
  `adb logcat -b events -s wm_resume_activity:I wm_set_resumed_activity:I wm_task_to_front:I`
  → wpis „przejście na ekran X". W aplikacjach jedno-Activity/Compose nazwa
  Activity nic nie wnosi — tam różnica klatek z bufora strumienia.
- Wykrywanie czarnej klatki (`FLAG_SECURE`) → znacznik `secure_screen` zamiast
  błędnej nazwy elementu.
- **Odwracalność:** osobny proces logcatu i osobny detektor; wyłączają się
  niezależnie od reszty.

### Faza 4 — czytelny podgląd

- Oś czasu z miniaturą klatki sprzed każdej akcji (z bufora strumienia).
- Nakładka „tu kliknięto" rysowana na kanwie w przeglądarce — mamy dokładne
  współrzędne, a `show_touches` naszych dotknięć i tak nie pokaże.
- Eksport dziennika.

## Format wpisu

Jedna linia NDJSON na wpis, gzip — jak logcat. Nazwa elementu jest **dodatkiem**
dopisywanym osobną linią z tym samym `id`, więc surowy ślad nigdy nie ginie,
gdy zrzut się spóźni albo padnie:

```json
{"id": 1, "ts": 1725800000123, "typ": "touch", "akcja": "down", "x": 0.42, "y": 0.78}
{"id": 1, "ts": 1725800000123, "element": {"resourceId": "com.app:id/login", "tekst": "Zaloguj", "klasa": "Button", "nazwa": "Button (login)"}}
{"id": 2, "ts": 1725800002456, "typ": "text", "tekst": "janek@example.com"}
{"id": 3, "ts": 1725800003100, "typ": "text", "ukryte": true}
```

Wpis `text` z `ukryte: true` i bez `tekst` to zredagowane pisanie w pole hasła
(albo w pole niepotwierdzone jako zwykłe). Czytający łączy linie po `id`:
akcja plus (opcjonalnie) jej nazwa. Linia
`element` bywa nieobecna (dotknięcie w tło, Compose/Flutter/gry/WebView,
spóźniony zrzut) — wtedy zostaje sama akcja i współrzędne. To jest oczekiwane,
nie błąd. Przejścia ekranów (`typ: "screen"`) dokłada faza 3.

## Ryzyka i rzeczy do potwierdzenia na sprzęcie

- **Latencja demona.** Cała wartość wariantu stoi na tym, że zrzut z demona
  jest szybki. Zmierzyć na docelowych telefonach; jeśli mimo wszystko nie
  nadąża za szybkim klikaniem, część akcji zostaje bez nazwy — akceptowalne,
  ale trzeba to zobaczyć na żywym, animowanym ekranie, nie na statycznym.
- **Wykrywalność.** Stałe `UiAutomation` jest lżejsze niż `uiautomator dump`
  per akcja, ale wciąż kosztuje i teoretycznie jest zauważalne. Zawęzić typy
  zdarzeń, których demon słucha.
- **Prywatność.** Dziennik niesie wpisywany tekst. Widoczność (właściciel /
  administrator) i retencja idą z mechanizmu artefaktów; domyślne wyłączenie
  i świadome włączenie to część tego — tester ma wiedzieć, że sesja jest
  zapisywana.
- **Compose/Flutter/gry** — nazwy będą ubogie lub żadne; to granica podejścia
  A, nie usterka. Jeśli okaże się blokująca, dopiero wtedy podejście B
  (usługa dostępności) z [session-recording.md](session-recording.md).
