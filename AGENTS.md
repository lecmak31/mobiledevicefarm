# AGENTS.md

Wskazówki dla agentów AI i asystentów kodu pracujących w tym repozytorium.
Niezależne od narzędzia; `CLAUDE.md` wskazuje na ten plik.

## Czym jest ten projekt

Farma telefonów z Androidem: podgląd ekranu i sterowanie z przeglądarki, przydział
urządzeń zespołom, rezerwacje, dziennik użycia i artefakty z sesji. Monorepo
pnpm + turbo, Node z `.nvmrc`, TypeScript w ESM (`module: NodeNext` — importy
wewnętrzne kończą się na `.js`, także gdy plik źródłowy to `.ts`).

| paczka | rola |
|---|---|
| `@mdf/server` | Fastify + Postgres (Drizzle) + Redis; `/api/v1`, SSE, metryki, a po zbudowaniu podaje też interfejs |
| `@mdf/provider` | jedna instancja na maszynę z telefonami; adb (adbkit) + scrcpy, jeden WebSocket na urządzenie |
| `@mdf/web` | React 19 + React Router + Vite + Tailwind 4 |
| `@mdf/shared` | typy, schematy zod, role i uprawnienia, stałe; **konsumowana z `dist/`**, nie ze źródeł |
| `@mdf/e2e` | scenariusze po żywej farmie; celowo poza `pnpm test` |
| `packages/agent` | APK w Javie (watchdog `adbd` na telefonie); budowany `build.sh`, poza pnpm i turbo |
| `packages/uidump` | program `app_process` w Javie (demon zrzutu drzewa UI dla dziennika akcji); build bez Gradle → `vendor/mdf-uidump.jar` |
| `@mdf/provider-ios` | **osobny** provider dla iPhone'ów (Mac przy telefonach); go-ios + fork WDA, podgląd MJPEG, sam pilnuje i **instaluje** WDA (zero-touch) — patrz `packages/provider-ios/README.md` |
| `packages/ios-agent` | fork WebDriverAgent + chudy kanał wejścia (`FBFastInputServer`); wgrywany do projektu Xcode przez `scripts/apply-to-wda.sh`, poza pnpm |

## Komendy

```bash
docker compose up -d              # Postgres (5433) i Redis (6379)
./ops/farm.sh stop                # ZANIM ruszy `pnpm dev` — inaczej kłótnia o porty
pnpm dev                          # web 28000, API 28001, provider 28003
pnpm check                        # lint + typecheck + build + db:drift + test — brama przed commitem
```

Pojedynczy test (skrypty paczek to `vitest run`, więc argumenty przechodzą dalej):

```bash
pnpm --filter @mdf/server test tests/auth.test.ts
pnpm --filter @mdf/web test tests/screens/device-list.test.tsx
pnpm --filter @mdf/provider test -t "fragment nazwy przypadku"
pnpm --filter @mdf/server test:watch
```

Baza (źródłem prawdy jest `packages/server/src/db/schema.ts`, szczegóły
w `packages/server/migrations/README.md`):

```bash
pnpm db:generate                  # migracja z różnicy schema.ts ↔ migracje; commituj OBA
pnpm db:migrate                   # zastosowanie na lokalnej bazie
pnpm db:drift                     # to samo sprawdzenie, które wywala `pnpm check`
```

Obsługa działającej farmy: `./ops/farm.sh start|stop|status|logs <usługa>|restart`,
instalacja i aktualizacja `./ops/install.sh`, wydanie `./ops/release.sh minor`,
certyfikat na adres IP `./ops/cert.sh <ip>`. Demon `uidump` buduje się osobno:
`./packages/uidump/build.sh` (potrzebuje Android SDK).

`pnpm e2e` wymaga podniesionej farmy (`./ops/farm.sh start`); konta zakłada sobie
sam (`e2e-*`, nie z `.env`), scenariusze chodzą prawdziwym HTTP i prawdziwym Chrome.
GUI: `pnpm test:gui` (Playwright, `packages/gui-tests`). Scenariusze całości:
`docs/e2e-scenariusze.md`. Wdrożenie i powrót do wersji: `docs/wersjonowanie.md`.

## Architektura

**Dwie platformy, dwa providery, jeden model.** Android (`@mdf/provider`, adb+scrcpy)
i iOS (`@mdf/provider-ios`, go-ios+WDA) to **osobne, niezależne** providery — każdy
ma własny `AGENTS.md` w swojej paczce ze specyfiką platformy (`packages/provider/AGENTS.md`,
`packages/provider-ios/AGENTS.md`). To, co niżej, jest **wspólne** (serwer, Redis,
sesje, RBAC, ustawienia); detale providera są w plikach paczek. iOS **nie rusza**
ścieżki androidowej — integracja (`platform`, `apiBaseUrl`, routing per-provider)
jest addytywna, z fallbackiem do starego zachowania.

**Serwer nie dotyka adb.** Trasy urządzeń w `packages/server/src/routes/devices.ts`
sprawdzają uprawnienia i widoczność, a samą czynność przekazują HTTP-em do
providera (`PROVIDER_API_URL`, port 28003, ~50 tras w `packages/provider/src/api.ts`).
Nowa czynność na telefonie to zwykle para: trasa w providerze + cienka trasa
w serwerze.

**Stan urządzeń płynie przez Redisa, nie przez HTTP.** Provider publikuje
`mdf:device:state`, `mdf:device:heartbeat` i `mdf:device:transition` oraz trzyma
migawkę w kluczu `mdf:device:<serial>` (pole `state`). Serwer nasłuchuje
(`messaging/device-subscriber.ts`), zapisuje do bazy, odtwarza z migawek to, co
przegapił (SCAN, znacznik `lastAppliedAt` chroni przed nadpisaniem świeższego
stanu), a do przeglądarek rozsyła przez SSE `/api/v1/events/devices`.

**Obraz ekranu omija serwer.** Przeglądarka łączy się WebSocketem wprost do
providera (28004+, jeden port na telefon), autoryzując się jednorazowym biletem
z Redisa (`mdf:stream-ticket:*`, `GETDEL`, 60 s) wydanym wcześniej przez serwer.
Adres, który provider ogłasza, wybiera `packages/provider/src/adresy.ts`
(z `EXTERNAL_HOST` albo z kart sieciowych). Wideo idzie ze `scrcpy-server.jar`
(`vendor/`) wgranego na telefon, provider tnie strumień
(`scrcpy-stream-parser.ts`), a przeglądarka dekoduje WebCodecs — **stąd wymóg
https poza localhostem** (`docs/https.md`). Zdalne ADB to osobne porty 28100+.

**Sterowanie i dziennik akcji.** Dotknięcia/przewinięcia idą WebSocketem do
`worker.ts:handleInput`; tekst i klawisze — trasami HTTP `/input` i `/keyevent`.
Moduł `packages/provider/src/recording/` zapisuje z tych punktów dziennik akcji
sesji (artefakt `kind:'actions'`) i nazywa trafiony element ze zrzutu drzewa UI
przez wymienny szew `ZrodloDrzewa` (leniwy `uiautomator dump` albo szybki demon
`packages/uidump`). Redakcja pól hasła i całość są opisane w
`docs/session-recording*.md`. Zwolnienie/wygaśnięcie sesji **zamyka strumień
sterowania** (`rozlaczWidzow`, kod WS 4001) — inaczej otwarte osobne okno
sterowałoby oddanym telefonem.

**Cykl życia urządzenia.** Telefon rejestruje się przez subscriber przy stanie
z providera. „Offline" jest automatyczne i tymczasowe; trwałe odpięcie to
**miękkie wycofanie** (`devices.retiredAt`, trasa `DELETE /:serial`, filtr
„Wycofane", `POST /:serial/restore`) — subscriber sam czyści znacznik, gdy telefon
wróci jako `online`. Wycofane nie liczą się do ostrzeżeń.

**Uprawnienia mają jedno źródło:** `ROLE_PERMISSIONS` i `roleHasPermission`
w `@mdf/shared`. Serwer pilnuje nimi tras (`middleware/rbac.ts`), interfejs
decyduje nimi, co w ogóle pokazać. Brak dostępu do urządzenia zgłaszany jest
jako **404, nie 403** — rozróżnienie zdradzałoby skład cudzej szafy. Ten sam
wzorzec: strażnik widoczności jest hookiem `preHandler` na wszystkich trasach
z `:serial`, więc obejmuje też trasy jeszcze nienapisane.

Uwierzytelnienie: JWT w ciasteczku albo `Authorization: Bearer`, plus tokeny API
dla automatów — obie ścieżki przechodzą przez `middleware/auth.ts` i obie
podlegają blokadzie „wymuszona zmiana hasła".

**Ustawienia farmy** to ZAMKNIĘTY rejestr `SETTINGS` w `settings.service.ts`
(klucz spoza rejestru jest odrzucany). Część trafia na ekran logowania PRZED
zalogowaniem przez trasę `/public/info` (`announcement`, `rejestracjaOtwarta`,
`etykietaNazwy` — własna etykieta pola-identyfikatora) — nowe ustawienie widoczne
przed logowaniem dokłada się właśnie tam.

## Konwencje

- **Cały kod po angielsku.** Po **angielsku**: identyfikatory (funkcje, metody,
  zmienne, parametry, typy/interfejsy i ich pola, wewnętrzne klucze obiektów),
  klucze kontraktów wire (HTTP/pub-sub/kolumny JSON w DB), **klucze** i18n,
  **komentarze** oraz komunikaty developerskie (logger/console/`Error`, teksty
  CLI w `ops`). Po **polsku** zostają tylko: dokumentacja (`*.md`), teksty
  interfejsu i **wartości** tłumaczeń (`pl.ts` to polski locale aplikacji) oraz
  wiadomości commitów (conventional commits z polskim opisem: `feat(web):
  kalendarz rezerwacji z kratką`). Część **nazw plików** została polska
  (`adresy.test.ts`, `uprawnienia-tras.test.ts`, `scenariusze/`, `motyw.test.ts`)
  — nie migrowano ich; nowy plik raczej po angielsku, ale trzymaj się stylu
  katalogu.
- **Komentarz mówi „dlaczego" — po angielsku i zwięźle.** Dominujący styl i warto
  go trzymać: komentarz tłumaczy powód (często awarię, która go wymusiła), nie
  „co robi kod". Trzymaj sedno i fakty nośne (liczby, modele, progi), ale krótko
  — bez wieloakapitowych historyjek.
- **Tłumaczenia:** `web/src/lib/i18n/en.ts` wyznacza zbiór kluczy, `pl.ts` musi
  go pokryć w całości (pilnuje tego typ). Klucze są semantyczne i po angielsku
  (`devices.title`, `presentation.windowTitle`) — same tłumaczenia (wartości)
  zostają w swoich językach. Wyjątek: `a11y.daltonizer*` to nazwa ustawienia
  Androida, nie polski. Nowy tekst interfejsu dopisuje się w obu plikach albo nie
  kompiluje się wcale.
- **Jeden numer wersji na całą farmę**; kontraktem jest `/api/v1`. Wpis
  „Unreleased” w `CHANGELOG.md` pisze się po angielsku i PRZED `ops/release.sh` (szkic:
  `node ops/changelog.mjs draft`) — bez niego wydanie odmawia; tag i GitHub Release
  niosą ten wpis.
- Testy serwera: `tests/helpers/db.ts` (`resetDatabase`) i `tests/helpers/users.ts`;
  testy ekranów: `tests/helpers/render.tsx` (`renderScreen` z prawdziwymi
  tłumaczeniami i motywem). Testy web chodzą po angielsku (jsdom) — selektory
  po tekście dawaj dwujęzyczne.

## Pułapki

- **`@mdf/shared` czyta się z `dist/`.** Zmiana w niej jest niewidoczna dla
  pozostałych paczek, dopóki nie zbudujesz (`pnpm --filter @mdf/shared build`);
  `pnpm dev` trzyma `tsc --watch`, a turbo wymusza `^build` przed testami.
- **Zmiana we froncie nie działa po samym `farm.sh restart`.** W trybie prod
  serwer podaje ZBUDOWANY interfejs z `packages/web/dist` — po zmianie trzeba
  `pnpm --filter @mdf/web build` (albo `./ops/install.sh`) i odświeżyć przeglądarkę.
  W `pnpm dev` Vite przeładowuje sam.
- **Testy serwera potrzebują Postgresa** i tworzą własną bazę `<nazwa>_test`,
  czyszcząc tabele między przypadkami. `DATABASE_URL` w `.env` ma wskazywać bazę
  deweloperską — przyrostek dokłada `vitest.config.ts`.
- **Zmiana `schema.ts` bez `db:generate` wywala build** (`db:drift`).
  Wygenerowanych migracji nie edytuje się po zacommitowaniu — hash trafia do
  tabeli śledzącej. `db:baseline` to operacja jednorazowa na bazie sprzed migracji.
- **`packages/uidump/build/` to półprodukty** (gitignore); commitowany jest tylko
  `vendor/mdf-uidump.jar`. Demon sięga po ukryte API `UiAutomation` przez
  refleksję — zależne od wersji Androida, wymaga sprawdzenia na sprzęcie.
- `./ops/farm.sh` i `pnpm dev` walczą o te same porty; nadzorca farmy pyta
  o `/healthz` co 10 s i sam podnosi usługę, która zamilkła.
- W ESLincie `any` na granicy z adbkit/scrcpy oraz reguły `react-hooks`
  są ostrzeżeniami, nie błędami — świadomie, nie do „naprawienia" przy okazji.
