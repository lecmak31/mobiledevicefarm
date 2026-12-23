# MobileDeviceFarm

[English](README.md) · **Polski**

> [!WARNING]
> **Projekt w trakcie rozwoju (work in progress).** Funkcje, API i schemat
> bazy mogą się jeszcze zmieniać między wersjami, a część funkcji nie została
> jeszcze sprawdzona na prawdziwym sprzęcie.

Farma telefonów: podgląd ekranu i sterowanie z przeglądarki, przydział
urządzeń do zespołów, rezerwacje, dziennik użycia i artefakty z sesji.

![Podgląd i sterowanie telefonem z Androidem z przeglądarki](docs/img/demo.gif)

<sub>Nagranie w lepszej jakości: [docs/img/demo.mp4](docs/img/demo.mp4)</sub>

## Co potrafi

- **Podgląd ekranu i sterowanie z przeglądarki** - Android przez `scrcpy`
  (H.264/WebCodecs), iOS przez WebDriverAgent (MJPEG). Dotyk, klawiatura,
  przyciski sprzętowe, obrót, schowek.
- **Flota i dostęp** - lista urządzeń z filtrami, pulpit ze stanem floty, pule
  urządzeń, zespoły, konta i role (RBAC), tokeny API do skryptów.
- **Rezerwacje** urządzeń w czasie i limit długości sesji.
- **Artefakty sesji** - logcat, wywrotki (crash/ANR) oraz dziennik akcji
  („co kliknięto", z rozpoznaniem elementu z drzewa UI).
- **Zdalny ADB dla developerów** - `adb connect` do urządzenia farmy (shell,
  instalacja, JDWP/debugger z IDE) bez fizycznego kabla.
- **Audyt dostępności** ekranu (Android i iOS) oraz **czytnik SMS/OTP** (opcja).
- **Reset hasła** przy logowaniu - kodem od administratora albo wysyłką na e-mail.
- **Dziennik audytu**, alerty stanu (bateria, temperatura, offline) i
  diagnostyka połączeń USB.

## Zrzuty ekranu

Zrzuty pokazują interfejs po angielsku; język przełącza się w nagłówku (PL/EN).

### Farma

| | |
|---|---|
| ![Lista urządzeń](docs/img/devices.webp) **Urządzenia** - filtry statusu, platformy i systemu | ![Pulpit](docs/img/dashboard.webp) **Pulpit** - kondycja floty, wykorzystanie, alerty |
| ![Rezerwacje](docs/img/bookings.webp) **Rezerwacje** - termin na osi czasu | ![Artefakty sesji](docs/img/artifacts.webp) **Artefakty** - logcat i wywrotki z każdej sesji |

### Telefon z Androidem

| | |
|---|---|
| ![Narzędzia](docs/img/android-tools.webp) **Narzędzia** - klawisze, adres, tekst, zrzut, nagrywanie ekranu, schowek | ![Urządzenie](docs/img/android-device.webp) **Urządzenie** - bateria, pamięć, sieć |
| ![Dostępność](docs/img/android-accessibility.webp) **Dostępność** - TalkBack, rozmiar czcionki i ekranu, korekcja kolorów | ![Powłoka](docs/img/android-shell.webp) **Powłoka** - `adb shell` z przeglądarki |
| ![Logcat](docs/img/android-logcat.webp) **Logcat** - log na żywo z podświetleniem poziomów | ![Zdalne debugowanie](docs/img/android-remote-debug.webp) **Zdalne debugowanie** - `adb connect`, przekierowanie portów |

### iPhone

| | |
|---|---|
| ![Narzędzia iOS](docs/img/ios-tools.webp) **Narzędzia** - przyciski, Centrum sterowania, zrzut, nagrywanie | ![Urządzenie iOS](docs/img/ios-device.webp) **Urządzenie** - bateria, pamięć, sprzęt |
| ![Logi iOS](docs/img/ios-logs.webp) **Logi** - syslog na żywo | ![Logowanie](docs/img/login.webp) **Logowanie** |

## Wsparcie platform

- **Android** - pełne, „z kabla": provider używa `adb` + `scrcpy`. Działa na
  Linux i macOS.
- **iOS** - osobny provider; wymaga **macOS + Xcode + WebDriverAgent**
  (uruchamiany przez `go-ios`). Steruje fizycznymi iPhone'ami. Instalacja:
  [docs/pl/ios-setup.md](docs/pl/ios-setup.md) (krok po kroku) · projekt:
  [docs/pl/ios-support.md](docs/pl/ios-support.md).

## Architektura

Monorepo (pnpm + Turbo, TypeScript/ESM). Interfejs serwuje serwer, więc na co
dzień to jeden port i jedna usługa.

| Pakiet | Rola | Stack |
|---|---|---|
| `server` | API + host interfejsu, auth/RBAC, baza | Fastify, PostgreSQL (Drizzle), Redis, JWT (argon2) |
| `web` | interfejs | React, Vite, Tailwind |
| `provider` | obsługa telefonów Android | `adb`, `scrcpy` |
| `provider-ios` | obsługa iPhone'ów | `go-ios`, WebDriverAgent (macOS) |
| `agent` | aplikacja on-device (restart `adbd`) | Android instrumentation |
| `uidump` | szybki zrzut drzewa UI | UiAutomation |
| `shared` | wspólne schematy i narzędzia | TypeScript |
| `e2e` | scenariusze end-to-end | - |

## Instalacja na nowej maszynie

```bash
git clone <adres-repozytorium> mobiledevicefarm
cd mobiledevicefarm
./ops/install.sh
```

Skrypt sprawdza wymagania, podnosi Postgresa i Redisa, tworzy `.env`
z wylosowanym sekretem i hasłem administratora, buduje aplikację, wykonuje
migracje i uruchamia farmę pod nadzorem. Powtórne uruchomienie jest bezpieczne:
istniejącego `.env` nie rusza, bazy nie czyści - a aktualizacja to
`git pull && ./ops/install.sh`.

Potrzebne na maszynie: **Node** (wersja w `.nvmrc`), **pnpm**, **adb**
(Android platform-tools) i **Docker** (Postgres + Redis). Telefony wpięte
kablem USB z włączonym debugowaniem.

Po instalacji aplikacja stoi pod `http://localhost:28001` - interfejs podaje
serwer, więc jest jeden port i jedna usługa mniej do pilnowania.

### Dostęp z innych komputerów

Zwykle nie trzeba nic ustawiać. Obraz telefonu i most ADB łączą się **wprost
do providera**, z pominięciem serwera, a adres tego połączenia provider
wykrywa sam - bierze adres swojej karty sieciowej, pomijając mostki Dockera,
tunele i adresy z nieudanego DHCP. Co wybrał i z czego miał do wyboru, pisze
w dzienniku przy starcie:

```
Adres providera widziany przez przeglądarki
  externalHost: "10.0.0.5"  zrodlo: "wykryty"  kandydaci: ["eth0=10.0.0.5"]
```

Wpis w `.env` jest potrzebny tylko tam, gdzie z interfejsów sieciowych prawdy
nie widać - za NAT-em, przy wejściu po nazwie z DNS albo przez VPN, albo gdy
maszyna ma kilka kart i wykryta jest nie ta:

```bash
EXTERNAL_HOST=farma.local
```

Maszyna bez sieci zostaje przy `127.0.0.1` i mówi o tym ostrzeżeniem - wtedy
obraz zobaczy tylko przeglądarka na samym serwerze.

**Podgląd ekranu z innych urządzeń wymaga https.** Przeglądarki udostępniają
WebCodecs wyłącznie w bezpiecznym kontekście, więc po zwykłym `http://adres:port`
obraz telefonu nie ruszy nigdzie poza samą maszyną farmy. Certyfikat na adres IP
wystawia `ops/cert.sh <ip>`, a nowym osobom wysyła się jeden adres - stronę
z certyfikatem i instrukcją. Całość: `docs/pl/https.md`.

Do tego zapora musi przepuścić **28001** (interfejs i API), **28004 i wyżej**
(po jednym porcie na telefon - obraz) oraz **28100 i wyżej**, jeśli zespół ma
korzystać ze zdalnego ADB.

## Codzienna obsługa

```bash
./ops/farm.sh status              # stan usług i ich zdrowie
./ops/farm.sh logs provider       # logi
./ops/farm.sh restart             # po zmianie konfiguracji lub kodu
./ops/farm.sh stop                # przed pracą z 'pnpm dev'
```

Nadzorca pyta o `/healthz` co 10 s i podnosi usługę, która przestała
odpowiadać - także taką, która żyje jako proces, ale nie obsługuje już
telefonów. Po restarcie maszyny trzeba raz wywołać `./ops/farm.sh start`.

`restart` bez argumentów przeładowuje też samego nadzorcę, bo to długo
działający proces i nie zobaczyłby zmian w `ops/farm.sh`. Z nazwą usługi
(`restart server`) przeładowuje tylko ją. W trybie `prod` przed restartem
trzeba jeszcze przebudować program: `./ops/install.sh`.

## Praca nad kodem

```bash
./ops/farm.sh stop                # dwa tryby pokłócą się o porty
pnpm dev                          # przeładowanie po zmianie pliku, interfejs na 28000
pnpm check                        # testy jednostkowe wszystkich paczek
pnpm e2e                          # scenariusze na działającej farmie
```

Tryb produkcyjny (`./ops/farm.sh start prod`) uruchamia zbudowany artefakt
i nie potrzebuje ani Vite, ani przeładowywania.

Konwencje projektu (układ, nazewnictwo, styl) są w [AGENTS.md](AGENTS.md):
kod i komentarze po angielsku, interfejs i commity po polsku.
Przed zgłoszeniem zmiany uruchom `pnpm check` (testy) i `pnpm lint`.

## Co jest uruchomione

```bash
curl -s http://localhost:28001/healthz
```

Odpowiedź niesie wersję, skrót commita i czas zbudowania - bez tego nie da się
stwierdzić, czy na maszynie działa to, co się właśnie wgrało.

## Wydanie nowej wersji

```bash
node ops/changelog.mjs draft   # szkic „## Unreleased” w CHANGELOG.md z listy commitów
# przepisz go po angielsku na opis skutków, potem: git commit -am "docs: changelog"
./ops/release.sh minor         # albo patch / major
git push && git push origin v0.6.0
```

Opis zmian powstaje **przed** wydaniem: `release.sh` bez przepisanego wpisu
w [CHANGELOG.md](CHANGELOG.md) nie wyda wersji (sam wstawi szkic, jeśli go nie
ma). Listę commitów da się wygenerować, ale odpowiedź na pytanie „czego się
spodziewać po aktualizacji" pisze człowiek. Skrypt podbija numer, nadaje wpisowi
wersję i datę, commituje i nadaje tag, którego opisem jest ten wpis
(`git show v0.6.0`). Wypchnięty tag GitHub zamienia w Release z tym samym opisem.

Wdrożenie i powrót do poprzedniej wersji:

```bash
./ops/deploy.sh v0.5.0      # buduje obok, kopia bazy, migracje, przełączenie; sam wraca, gdy coś nie działa
./ops/rollback.sh           # powrót do poprzedniej wersji w kilka sekund
```

Szczegóły, zasady migracji i przywracanie danych: [docs/pl/versioning.md](docs/pl/versioning.md).

Farma ma **jeden numer wersji** - paczki wdrażają się razem, więc osobne
numery zawsze byłyby równe. Numer jest znacznikiem wdrożenia, nie kontraktem;
kontrakt niesie `/api/v1` i ten zostaje niezależnie od wersji.

Provider zgłasza swoją wersję serwerowi. Gdy się rozjadą - bo ktoś
zaktualizował jedną maszynę z telefonami, a zapomniał o drugiej - farma sama
zgłosi to jako ostrzeżenie na pulpicie.

## Problemy z połączeniem telefonów

Farma zapisuje każdą zmianę stanu połączenia i zlicza objawy:

```bash
curl -s "http://localhost:28001/api/v1/audit/connection-summary?days=7" \
  -H "Authorization: Bearer <token>"
```

Rozkład odpowiada na pytanie, którego nie da się rozstrzygnąć na oko:

| przejście | co znaczy | co pomaga |
|---|---|---|
| `device → offline` | telefon jest na magistrali, ale zawiesił transport | farma sama próbuje `adb reconnect` |
| `device → removed` | telefon zniknął z magistrali USB | kabel, hub, port - oprogramowanie nie pomoże |
| `device → unauthorized` | brak zgody na debugowanie | trzeba ją potwierdzić na telefonie |
| `offline → authorizing` | trwa uzgadnianie klucza RSA | poczekać, to stan przejściowy |
| `device → adb-tracker-lost` | padł demon adb, czyli wszystkie telefony naraz | provider odzyskuje się sam po 5 s |

Pojedyncze zdarzenia widać w Dzienniku pod czynnością `device.connection`.

**Agent na telefonie** ([packages/agent](packages/agent/README.md)) naprawia
przypadek, w którym komputer jest bezradny: gdy adb przestaje działać, host nie
ma czym wysłać polecenia naprawy. Agent widzi ciszę po pliku dotykanym przez
farmę i sam restartuje `adbd`.

**Czego agent nie robi.** Nie potwierdza sam okna „Zezwolić na debugowanie
USB?". Wymagałoby to usługi dostępności, czyli usługi z prawem odczytu
każdego ekranu telefonu - stała cena na każdym urządzeniu za oszczędzenie
jednego podejścia do szafy raz na aktualizację systemu. Do tego agent nie
odróżnia po swojej stronie „czekam na okno" od „wyszedł kabel", więc
odwoływanie autoryzacji na wszelki wypadek potrafiłoby zostawić telefon bez
klucza i bez zdalnego sposobu na jego przywrócenie. Zamiast tego farma mówi
wprost, czego brakuje: ostrzeżenie „czeka na potwierdzenie debugowania"
kieruje pod ekran telefonu, a nie pod szafę.

**Klucz adb hosta trzymaj przy maszynie.** Okno zgody wraca przede wszystkim
wtedy, gdy zmieni się klucz komputera (`~/.android/adbkey`) - po przeinstalowaniu
systemu albo przeniesieniu farmy na inną maszynę każdy telefon zapyta od nowa.
Zachowanie tej pary plików przy migracji jest tańsze niż obejście każdego
urządzenia.

**Ustawienie macOS, bez którego telefony znikają bez powodu.** Na Apple Silicon
system pyta o zgodę przy każdej ponownej enumeracji USB, a przy zablokowanym
ekranie blokuje po cichu - telefon przepada mimo wpiętego kabla. Dla maszyny
z farmą: Ustawienia systemowe → Prywatność i ochrona → „Zezwalaj akcesoriom
na połączenie" → **Zawsze**. Z perspektywy farmy blokada wygląda identycznie
jak wypadnięty kabel, a naprawia się kliknięciem.

## Bezpieczeństwo

- **`AUTH_SECRET`** podpisuje tokeny JWT - `ops/install.sh` losuje go przy
  pierwszym uruchomieniu, a na produkcji serwer odmawia startu z wartością
  domyślną. Trzymaj go w tajemnicy; zmiana unieważnia wszystkie sesje.
- **Za TLS-em ustaw `COOKIE_SECURE=true`** - wtedy ciasteczko sesji nie leci po http.
- **Czytnik SMS/OTP** i **dziennik akcji** są domyślnie wyłączone i włącza się
  je świadomie w Ustawieniach - czytają treść wiadomości / zapisują wpisywany
  tekst (dziennik akcji potrafi redagować pola haseł).
- Farma jest pomyślana do sieci zaufanej (LAN/VPN). Podatności zgłaszaj zgodnie
  z [SECURITY.pl.md](SECURITY.pl.md).

## Dokumentacja

- [docs/pl/https.md](docs/pl/https.md) - TLS, certyfikat na adres IP, podgląd z innych urządzeń
- [docs/pl/android-remote-debug.md](docs/pl/android-remote-debug.md) - zdalny ADB dla developerów
- [docs/pl/devtools-webview.md](docs/pl/devtools-webview.md) - zakładka DevTools: inspekcja WebView (DOM, Console, Storage) i pełne Chrome DevTools
- [docs/pl/password-reset.md](docs/pl/password-reset.md) - reset hasła (kod + e-mail, konfiguracja SMTP)
- [docs/pl/session-recording.md](docs/pl/session-recording.md) - dziennik akcji sesji ([plan](docs/pl/session-recording-plan.md))
- iOS: [instalacja krok po kroku](docs/pl/ios-setup.md) · [projekt](docs/pl/ios-support.md) · [sesje](docs/pl/ios-sessions.md) · [audio/VoiceOver](docs/pl/ios-audio-voiceover.md) · [przeniesienie na dedykowany Mac](docs/pl/ios-relocation.md)
- [docs/pl/roadmap.md](docs/pl/roadmap.md) - pomysły na dalszy rozwój

## Porty

| port | do czego |
|---|---|
| 28001 | serwer: API i interfejs |
| 28002 | dokumentacja API (Swagger) |
| 28003 | provider (obsługa telefonów); tylko z localhosta - woła go serwer |
| 27905 | provider iOS; tylko z localhosta, poza podglądem z biletem |
| 28004+ | strumienie obrazu, jeden port na telefon |
| 28100+ | zdalne ADB, jeden port na telefon |
| 28000 | interfejs w trybie deweloperskim (Vite) |
| 28099 | strona z certyfikatem, po http; wstaje tylko z TLS-em |

## Licencja

[MIT](LICENSE) © 2026 lecmak31.

Oprogramowanie firm trzecich (scrcpy, adb, go-ios, WebDriverAgent, FFmpeg i in.)
zachowuje własne licencje - zob.
[THIRD-PARTY-NOTICES.pl.md](THIRD-PARTY-NOTICES.pl.md).
