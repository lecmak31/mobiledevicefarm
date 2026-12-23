# Plan testów przed wydaniem

[English](../en/test-plan.md) · **Polski**

Cel: zanim farma trafi do ludzi, wiemy, co jest sprawdzone automatycznie, co
ręcznie na sprzęcie, i jakie błędy są znane. Dokument jest listą kontrolną,
nie esejem — przy każdym wydaniu przejdź „Listę kontrolną wydania” i uzupełnij
„Znane błędy”.

## 1. Zakres

W zakresie: serwer (`/api/v1`, RBAC, widoczność, rezerwacje, ustawienia),
interfejs WWW (wszystkie ekrany z `packages/web/src/App.tsx`), ekran sterowania
Androidem (`DeviceControl.tsx`) i iOS (`IosControl.tsx`), provider Android
i provider iOS w zakresie tego, co widać w interfejsie.

Poza zakresem: wydajność przy wielu telefonach, bezpieczeństwo sieciowe poza
RBAC (TLS, certyfikaty — `docs/pl/https.md`), APK `packages/agent` i demon
`packages/uidump` (sprawdzane ręcznie na sprzęcie przy zmianie).

Poziomy testów:

| poziom | gdzie | uruchamianie | co daje |
|---|---|---|---|
| jednostkowe | `packages/*/tests` (Vitest, jsdom dla web) | `pnpm test` (część `pnpm check`) | logika serwera i providerów, ekrany w izolacji |
| E2E API | `packages/e2e` | `pnpm e2e` | uprawnienia, widoczność, przeniesienia — prawdziwy HTTP |
| GUI | `packages/gui-tests` (Playwright, Chrome) | `pnpm test:gui` | ekrany po żywej farmie, role, i18n, układ |
| ręczne | ten dokument, §5 | człowiek przy szafie | podgląd na żywo, restart, USB, WDA |

## 2. Inwentarz funkcji wg ryzyka

Ryzyko: **W** — wyciek cudzych danych, utrata sesji/pracy, zablokowana farma;
**Ś** — funkcja nie działa, ale jest obejście; **N** — kosmetyka. Kolumny
pokrycia: J = jednostkowe, E = `packages/e2e`, G = nowe GUI, R = ręcznie.

### Ekrany (trasy z `App.tsx`)

| ekran / trasa | ryzyko | J | E | G | uwagi |
|---|---|---|---|---|---|
| Logowanie `/login` (rejestracja, reset hasła) | W | ✓ `auth`, `signup`, `password-reset`, `dashboard-login` | ✓ `sciezki` | ✓ `auth` | reset kodem tylko J |
| Wymuszona zmiana hasła `/change-password` | W | ✓ `change-password`, `user-password` | ✓ | ✓ `auth` | |
| Lista urządzeń `/` (filtry, szukanie, offline, wycofane, zmiana nazwy) | W | ✓ `device-list`, `devices`, `device-visibility` | ✓ `widocznosc`, `interfejs` | ✓ `device-list` | zmiana nazwy (✎) tylko J |
| Sterowanie Android `/devices/:serial` | W | ✓ `device-control`, `device-session-guard` | ✓ przejęcie/zwolnienie | ✓ (atrapa) | podgląd, wejście, restart — R |
| Okno podglądu `/devices/:serial/screen` | Ś | ✓ `device-screen` | — | — | R |
| Sterowanie iOS `/ios/:serial` | W | ✓ `ios-control`, `ios-session` | — | ✓ (atrapa) | podgląd MJPEG, WDA — R |
| Pulpit `/dashboard` | Ś | ✓ `analytics`, `device-alerts` | ✓ (ranking) | ✓ `dashboard` | |
| Rezerwacje `/bookings` (kalendarz, serie) | W | ✓ `bookings`, `booking-calendar`, `recurrence` | ✓ | ✓ `bookings` | serie cykliczne tylko J |
| Użytkownicy `/admin/users` | W | ✓ `admin-users`, `admin-routes`, `user-delete` | ✓ | ✓ `admin` | |
| Zespoły `/admin/teams` | Ś | ✓ `admin-teams` | ✓ `przeniesienia` | ✓ `admin` | |
| Pule `/admin/pools` | W | ✓ `admin-pools` | ✓ `przeniesienia` | ✓ `admin` | |
| Klucze ADB `/settings/adb-keys` | Ś | ✓ `adb-keys` | — | ✓ `tokens-adb-keys` | zdalne ADB — R |
| Artefakty `/artifacts` | W | ✓ `artifacts` | ✓ `widocznosc` | ✓ `artifacts` | pobieranie prawdziwego pliku — R |
| Tokeny API `/settings/tokens` | W | ✓ `tokens` | — | ✓ `tokens-adb-keys` | |
| Dziennik zdarzeń `/audit` | Ś | ✓ `audit` | — | ✓ `admin-logs-settings` | |
| Opinie `/feedback` | N | ✓ `feedback` | — | ✓ `admin-logs-settings` | |
| Ustawienia farmy `/settings/farm` | W | ✓ `settings`, `farm-settings` | — | ✓ `admin-logs-settings` | ukrywanie zakładek tylko J |
| Pasek nawigacji, język, motyw | Ś | ✓ `nav-items`, `motyw` | ✓ `interfejs` | ✓ `layout`, `i18n` | |

### Zakładki ekranu Android (`DeviceControl.tsx`)

| zakładka | ryzyko | J | G (atrapa) | R (sprzęt) |
|---|---|---|---|---|
| Narzędzia (klawisze, tekst, URL, schowek, zrzut, nagrywanie, obrót, ekran, panele, **restart**) | W | ✓ | renderuje się; akcji nie klikamy | każda akcja, restart z odliczaniem |
| Urządzenie (bateria, pamięć, sieć, Wi-Fi/BT, etykieta) | Ś | ✓ | stan błędu | dane z telefonu, edycja nazwy/tagów |
| Pliki | Ś | — | renderuje się | przeglądanie, pobranie, wgranie |
| Aplikacje (uruchom, odinstaluj, wgraj APK) | W | — | renderuje się | instalacja APK, sprzątanie po sesji |
| Dostępność (TalkBack, czcionka, kontrast…) | Ś | ✓ `accessibility-restore` | ✓ (B5 naprawione) | każde ustawienie + przywrócenie po sesji |
| Audyt (automatyczne sprawdzenie ekranu) | Ś | ✓ `a11y-audit` | renderuje się | wyniki po angielsku w EN (§6/1) |
| Powłoka | W | — | renderuje się | polecenie, wpis w dzienniku |
| Logcat | Ś | ✓ `logcat-capture` | renderuje się | odczyt na żywo |
| Zdalne debugowanie (ADB, przekierowania portów) | Ś | ✓ `remote-debug-activity` | renderuje się | `adb connect` z laptopa |
| SMS (gdy włączone w ustawieniach) | Ś | ✓ `sim` | — | odczyt kodu z karty SIM |

### Zakładki ekranu iOS (`IosControl.tsx`)

| zakładka | ryzyko | J | G (atrapa) | R (sprzęt) |
|---|---|---|---|---|
| Narzędzia (Home, głośność, blokada, obrót, zrzut, nagranie, panele, URL, tekst) | W | ✓ `wda-command` | renderuje się | każda akcja |
| Urządzenie | Ś | ✓ `device-info` | stan błędu | dane z telefonu |
| Aplikacje (.ipa) | W | ✓ `protected-apps` | renderuje się | instalacja/odinstalowanie |
| Dostępność (VoiceOver, dźwięk, audyt) | Ś | ✓ `accessibility`, `ios-accessibility` | renderuje się | stan VoiceOver (§6/3), dźwięk |
| Logi (syslog na żywo) | N | — | renderuje się | Start/Stop |
| Inspector (drzewo UI) | Ś | ✓ `wda-readiness` | renderuje się | „Odśwież drzewo” (§6/2) |

## 3. Zestaw GUI (`packages/gui-tests`)

Szczegóły w `packages/gui-tests/README.md`. W skrócie:

- 83 testy w 12 plikach + 2 testy `@hardware` (domyślnie wyłączone).
- Własne konta `e2e-gui-*` dla ról admin, team-lead, tester, viewer (bez
  `ADMIN_PASSWORD` z `.env`), atrapy urządzeń `E2E-GUI-*`, sprzątanie przed
  i po. Prawdziwe telefony nie są dotykane.
- Role: dla każdego ekranu sprawdzamy, co widzi admin/tester/viewer; cudzy
  telefon to **404, nie 403** (ekran: „Device not found”).
- i18n: na każdym odwiedzanym ekranie EN nie ma polskich tekstów interfejsu
  (wartości z `pl.ts`) ani polskich słów poza danymi użytkowników; w PL ekran
  sterowania nie może mieć twardego angielskiego.
- Układ: pasek nawigacji przy 1024/1280/1440/1600/1920 px — nic nie jest
  ucięte, a zakładki, które się nie mieszczą, są dostępne pod „More ▾”.
- Znane błędy są oznaczone `knownBug()` (`test.fail`): liczą się jako zaliczone,
  dopóki błąd istnieje, a po naprawie wywalają przebieg — wtedy usuwa się
  oznaczenie. `GUI_SHOW_KNOWN=1` pokazuje ich prawdziwe powody.

Ograniczenie atrap: provider nie obsługuje numerów `E2E-GUI-*`, więc podgląd
nie streamuje, a zakładki zależne od providera pokazują stany błędu/pustki.
To sprawdza powłokę ekranu, role i obsługę błędów — nie samą pracę na telefonie.

## 4. Lista kontrolna wydania

Wszystkie kroki na gałęzi wydania, z czystym drzewem roboczym.

| # | krok | polecenie | kryterium |
|---|---|---|---|
| 1 | brama jakości | `pnpm check` | zero błędów (lint, typecheck, build, `db:drift`, testy jednostkowe) |
| 2 | wdrożenie na farmie testowej | `./ops/install.sh` (albo build + `./ops/farm.sh restart`) | `curl :28001/healthz` → `status: ok`, `commit` = commit wydania (§6/9) |
| 3 | provider iOS z aktualnego kodu | restart `provider-ios` z tego repo | na pulpicie jeden provider `ios-…` z wersją wydania, żadnych „sierot” |
| 4 | E2E API | `pnpm e2e` | wszystko zielone (138 testów; własne konta, scenariusze: `docs/pl/e2e-scenarios.md`) |
| 5 | GUI na zbudowanym interfejsie | `GUI_BASE_URL=http://localhost:28001 pnpm test:gui` | 0 failed; liczba known-fail nie rośnie |
| 6 | GUI na dev (opcjonalnie) | `pnpm test:gui` (Vite na 28000) | jw. |
| 7 | testy ręczne na sprzęcie | §5 | każdy punkt odhaczony na ≥1 Androidzie i ≥1 iPhonie |
| 8 | testy `@hardware` (gdy szafa wolna) | `GUI_HARDWARE=1 GUI_ANDROID_SERIAL=… GUI_IOS_SERIAL=… pnpm test:gui -- --grep @hardware` | zielone |
| 9 | przegląd znanych błędów | §6 | żaden otwarty błąd o ryzyku W bez decyzji „wydajemy mimo” |
| 10 | CHANGELOG | `./ops/release.sh minor` | opis skutków przepisany przez człowieka |

Wydanie blokuje: czerwony krok 1–5, niezaliczony punkt §5 o ryzyku W, nowy
known-fail bez wpisu w §6.

## 5. Testy ręczne na sprzęcie

Wykonuje człowiek przy szafie, po uzgodnieniu, że nikt nie pracuje na danym
telefonie. Każdy punkt: Android (min. jeden telefon) i iPhone, gdzie dotyczy.

**Android**

- [ ] Przejęcie z listy → podgląd „Streaming” w < 5 s, dotyk/przewijanie/klawiatura działają.
- [ ] Okno „Separate window” — podgląd w osobnym oknie, zamknięcie nie zwalnia telefonu.
- [ ] Dźwięk z telefonu (Sound: on), TalkBack z dźwiękiem.
- [ ] Zrzut ekranu i nagranie (start/stop → plik MP4).
- [ ] Instalacja APK (przeciągnij i upuść oraz z zakładki Aplikacje); po zwolnieniu aplikacja odinstalowana (sprzątanie).
- [ ] **Restart** z zakładki Narzędzia (tryb System): nakładka „Rebooting…”, sesja NIE kończy się, podgląd wraca na nowym porcie (§6/6).
- [ ] **Odłączenie USB** w trakcie sesji: nakładka „Device disconnected”, powrót do listy po 15 s, telefon zwolniony; po podłączeniu wraca jako online.
- [ ] Zawieszenie/utrata adb (np. wyłączenie debugowania): „Connection lost”, odliczanie 60 s.
- [ ] Bezczynność: okno „Session about to expire” na 2 min przed końcem, „Stay” przedłuża.
- [ ] Audyt dostępności w EN — wyniki po angielsku (§6/1), w PL po polsku; „Check at 200% font” przywraca czcionkę.
- [ ] Ustawienia dostępności wracają do stanu sprzed sesji po zwolnieniu.
- [ ] Zdalne ADB: dodany klucz, `adb connect` z laptopa działa, po zwolnieniu port zamknięty.
- [ ] Logcat zbierany w trakcie sesji pojawia się w Artefaktach i daje się pobrać.
- [ ] Rezerwacja startująca w trakcie cudzej sesji odbiera telefon (z uprzedzeniem „will be released on…”).

**iOS**

- [ ] Przejęcie → podgląd MJPEG, dotyk, przesunięcia, długie przytrzymanie, klawiatura.
- [ ] Przyciski Home/głośność/blokada, obrót, Control Center/Notifications.
- [ ] Inspector → „Refresh tree” zwraca drzewo (do ~11 s na zajętym ekranie), bez „Action failed” (§6/2).
- [ ] Dostępność → stan VoiceOver odczytany, przełączenie działa i wraca po sesji (§6/3).
- [ ] Dźwięk na laptopie (VoiceOver słychać).
- [ ] Instalacja .ipa, logi syslog Start/Stop, nagranie ekranu.
- [ ] Odłączenie USB: telefon znika z farmy / przechodzi w offline (§6/7 — brak `removed`).
- [ ] WDA: świeży telefon bez WDA → instalacja zero-touch (wymaga `WDA_TEAM`).

**Wspólne**

- [ ] HTTPS z innego komputera w sieci (`docs/pl/https.md`) — podgląd działa (WebCodecs).
- [ ] Dwa okna/dwie osoby: przejęcie w drugim oknie → pierwsze pokazuje „taken over elsewhere”.
- [ ] Admin wymusza zwolnienie cudzego telefonu z listy — widok użytkownika się rozłącza.

## 6. Znane błędy

### Zgłoszone wcześniej

| # | opis | stan |
|---|---|---|
| 1 | Wyniki audytu dostępności Androida po polsku w EN UI | **naprawione w kodzie** — UI składa zdania z `rule` + `params`; do potwierdzenia na sprzęcie (§5) |
| 2 | iOS Inspector „Refresh tree” → „Action failed” | **naprawione i wdrożone (2026-11-07)**: przyczyną była stara druga instancja provider-ios (zatrzymana) oraz limit 8 s przy WDA `/source` ~11 s — teraz limit 30 s i 504 `source_timeout` |
| 3 | iOS Dostępność: „Could not read the VoiceOver state” | **przyczyna usunięta** — stara instancja provider-ios nadpisywała routing iPhone'a; do potwierdzenia na sprzęcie |
| 4 | Pasek nawigacji ucięty poniżej ~1500 px | **naprawione** — menu „More ▾”; pilnuje `layout.spec.ts` |
| 5 | Wyścig stanu połączenia w `device-subscriber` | **naprawione** — przejścia szeregowane per numer seryjny |
| 6 | Restart z UI potrafił zakończyć sesję | **naprawione** — odliczanie w DeviceControl czeka na restart |
| 7 | Provider iOS nigdy nie publikuje przejścia `removed` | **otwarte** — odłączony iPhone wygląda jak „offline”, nie „gone from USB” |
| 8 | Nieaktualne `ADMIN_PASSWORD` w `.env` psuje `pnpm e2e` | **naprawione** — `e2e` zakłada własne konta jak zestaw GUI (hasło w `.env` nadal nieaktualne, ale nic już od niego nie zależy) |
| 9 | Działająca farma podaje stary build | **wdrożone (2026-11-07)** — `MDF_SERVICES="server provider provider-ios" ./ops/install.sh`; bez tej zmiennej `farm.sh` pomija provider-ios |

### Znalezione przez zestaw GUI

Wszystkie naprawione i wdrożone 2026-11-07; oznaczenia `knownBug()` zdjęte, więc
te testy pilnują teraz poprawek zwykłymi asercjami.

| # | ryzyko | opis | test | stan |
|---|---|---|---|---|
| B1 | **W** | `GET /alerts` zwraca wszystkie alerty farmy bez zakresu widoczności — tester widzi numery i modele telefonów z kwarantanny i cudzych pul w „Needs attention” na pulpicie | `dashboard.spec.ts` | naprawione |
| B2 | Ś | Komunikaty błędów serwera są po polsku i ekran pokazuje je dosłownie w EN: rezerwacje („Nie można rezerwować terminu w przeszłości”, „Urządzenie jest już zarezerwowane…”), duplikat nazwy konta („Ta nazwa jest już zajęta”), duplikat klucza ADB („Ten klucz jest już dodany”), też trasy iOS i ustawień | `bookings`, `admin`, `tokens-adb-keys` | naprawione |
| B3 | Ś | Viewer na ekranie Androida dostaje panel Narzędzia (Reboot, Power…) pod jedyną zakładką „Device” — stan zakładki domyślnie `tools` i nie jest resetowany; każdy przycisk kończy się 403 | `device-control-android.spec.ts` | naprawione |
| B4 | Ś | Ekrany admina (`/admin/users`, teams, pools, audit, feedback) nie mają strażnika trasy — tester wpisujący adres dostaje formularz „Add user” (API odpowiada 403) | `admin.spec.ts` | naprawione |
| B5 | Ś | Zakładka Dostępność (Android) przy nieudanym odczycie ustawień wisi na „Loading…” bez komunikatu i ponowienia | `device-control-android.spec.ts` | naprawione |
| B6 | Ś | Krótki ciąg base64 jako klucz ADB (np. „this is not a key”) → `RangeError` w `parseAdbPublicKey` → HTTP 500, na ekranie „Internal Server Error” | `tokens-adb-keys.spec.ts` | naprawione |
| B7 | Ś | Formularz rezerwacji pokazywany viewerowi, który nie może rezerwować (`device:control`) — dowiaduje się dopiero po wysłaniu | `bookings.spec.ts` | naprawione |
| B8 | N | Pulpit: „By Android version” i „Top devices” podpisują wersje iOS jako „Android 17.5” | `dashboard.spec.ts` | naprawione |
| B9 | N | Twardy angielski w zakładkach Pliki, Powłoka, Logcat, Zdalne debugowanie („Upload”, „Empty directory”, „Type a command…”, „50 lines”, „Remote ADB Connection”, „Port Forward”) — w PL UI zostają po angielsku | `i18n.spec.ts` | naprawione |

Obserwacje bez osobnego testu (do oceny):

- Dziennik zdarzeń pokazuje surowy klucz `user.password.reset-code` w filtrze „Event type” (brak tłumaczenia).
- Zakładki Pliki/Aplikacje pokazują błąd providera jako „Empty directory” / „No apps found” — użytkownik nie odróżni pustki od awarii; zakładka Urządzenie przy błędzie chowa też edycję etykiety.
- Ekran iOS dla viewera to sam komunikat „You do not have permission…” bez danych telefonu (Android pokazuje widok tylko do odczytu).
- Rola `admin` ma w `/admin/users` przyciski Deactivate/Set password/Delete przy koncie `super-admin` — sprawdzić, czy API na to pozwala.
- Tekst wymuszonej zmiany hasła mówi o „haśle z konfiguracji wdrożenia” także dla kont założonych przez admina z hasłem tymczasowym.
- W trybie dev (React StrictMode) formularz rezerwacji potrafi po załadowaniu przestawić wybrane urządzenie na pierwsze z listy (podwójne ładowanie z nieaktualnym domknięciem `serial`); w produkcji mało prawdopodobne.
- Tuż po załadowaniu pasek nawigacji przez chwilę wystaje (~40 px), zanim menu „More” się przeliczy.
- Rozwijanie puli na `/admin/pools` to klikalny `div` (bez klawiatury), a wybór zespołu w formularzu nowej puli nie ma etykiety.
- Pierwsze wejście na dev UI raz rzuciło „useI18n must be used within I18nProvider” (pusta strona); po odświeżeniu nie wróciło — prawdopodobnie przeładowanie Vite po zmianie zależności.
