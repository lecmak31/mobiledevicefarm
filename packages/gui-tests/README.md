# Testy GUI (`@mdf/gui-tests`)

Testy interfejsu w Playwright (`@playwright/test`) po **działającej farmie** —
domyślnie po interfejsie deweloperskim Vite (`http://localhost:28000`, który
przekazuje `/api` do serwera na 28001). Pakiet niczego nie uruchamia ani nie
zatrzymuje: farma i Vite muszą już działać. Plan testów przed wydaniem:
`notes/pl/test-plan.md` (lokalne notatki, poza repo).

## Uruchamianie

```bash
pnpm test:gui                                   # cały zestaw (~3 min)
pnpm test:gui -- tests/bookings.spec.ts         # jeden plik
pnpm test:gui -- -g "Admin — pools"             # po nazwie
GUI_BASE_URL=http://localhost:28001 pnpm test:gui   # inny adres (np. zbudowany UI na serwerze)
GUI_SHOW_KNOWN=1 pnpm test:gui                  # pokaż prawdziwe powody znanych błędów
pnpm --filter @mdf/gui-tests report             # raport HTML z ostatniego przebiegu
```

Przeglądarka: systemowy Chrome (`channel: 'chrome'`) — przeglądarek Playwrighta
nie trzeba pobierać. Jeden worker, celowo: wszystkie testy dzielą jedną bazę,
a atrapy urządzeń trzymają prawdziwe sesje.

`pnpm test` (turbo) ten pakiet pomija — wymaga żywej farmy, tak jak `@mdf/e2e`.

## Konta i dane testowe

- Globalny setup (`support/global-setup.ts` → `scripts/db.ts`, uruchamiany przez
  `tsx` serwera) zakłada **własne konta** `e2e-gui-<run>-{admin,lead,tester,viewer,login,forced}@example.com`
  z losowymi hasłami — `ADMIN_PASSWORD` z `.env` nie jest używane.
- Sesje przeglądarki to podpisane tym samym `AUTH_SECRET` ciasteczka odświeżania
  zapisane w `.auth/` (pliki `0600`, gitignore, kasowane po przebiegu). Dzięki
  temu zestaw nie zjada limitu 10 logowań/min; prawdziwy formularz logowania
  sprawdza `auth.spec.ts`.
- Urządzenia to **atrapy wierszy** `E2E-GUI-*` (Android, iPhone, offline,
  wycofany, bez puli…) oraz zespoły/pule `e2e-gui-*`. Osobny proces „heartbeat”
  trzyma je online, dopóki trwa przebieg (sam kończy się po śmierci rodzica).
- Sprzątanie po przebiegu i przed kolejnym: urządzenia, sesje, rezerwacje,
  artefakty, opinie, tokeny, klucze ADB, zespoły i pule z przedrostkiem znikają.
  Konta, do których odwołuje się dziennik zdarzeń (FK `NO ACTION`), są
  **dezaktywowane** (`is_active=false`, bez hasła, `deleted_at`) zamiast usuwane.

## Ustawienia farmy

Formularz ustawień zapisuje **wszystkie** klucze naraz, a część specyfikacji
celowo przełącza ustawienia całej farmy. Dlatego globalny setup robi migawkę
całej tabeli `app_settings` (`scripts/db.ts settings-snapshot` →
`.settings-snapshot.json`), każda specyfikacja zmieniająca ustawienia wywołuje
w `afterEach` `restoreFarmSettings()`, a teardown przywraca tabelę dokładnie
(wartości, `updated_at`, `updated_by`; wiersze dopisane przez przebieg są
usuwane). Jeśli przebieg padnie przed teardownem, plik migawki zostaje i następny
przebieg najpierw z niego przywraca. Podgląd tabeli: `scripts/db.ts settings-dump`
(uruchamiany jak reszta — `tsx` serwera, `TMPDIR=/tmp`).

## Prawdziwe telefony

Zestaw **nigdy** nie dotyka prawdziwych telefonów: filtruje listę do `E2E-GUI`,
a `scripts/db.ts` odmawia zapisu innych numerów seryjnych. Testy sprzętowe
(`tests/hardware.spec.ts`, tag `@hardware`) są wyłączone i uruchamiają się tylko
na wyraźne życzenie, gdy nikt nie pracuje na szafie:

```bash
GUI_HARDWARE=1 GUI_ANDROID_SERIAL=<serial> GUI_IOS_SERIAL=<udid> pnpm test:gui -- --grep @hardware
```

## Znane błędy

Testy oznaczone `knownBug(...)` (opakowanie `test.fail`) dokumentują otwarte
błędy aplikacji — liczą się jako zaliczone, dopóki błąd istnieje, i **wywalą
przebieg, gdy ktoś go naprawi** („expected to fail, but passed”). Wtedy usuń
oznaczenie. Lista z opisem: `notes/pl/test-plan.md`, sekcja „Znane błędy”.

## Pliki

| plik | co sprawdza |
|---|---|
| `auth.spec.ts` | logowanie, błędne hasło, wylogowanie, wymuszona zmiana hasła |
| `layout.spec.ts` | zakładki wg roli, menu „More” przy 1024–1920 px, język PL/EN, motyw jasny/ciemny/systemowy |
| `device-list.spec.ts` | wyszukiwanie, filtry platformy/OS/statusu, „pokaż offline”, wycofanie i przywrócenie, widoczność wg roli |
| `device-control-android.spec.ts` | ekran sterowania Androidem: zakładki, zwolnienie, strażnik nawigacji, „zajęte”, 404 zamiast 403, viewer |
| `device-control-ios.spec.ts` | ekran iOS: zakładki, zwolnienie, viewer, zła platforma |
| `bookings.spec.ts` | rezerwacja, kolizja, anulowanie, „tylko moje”, blokada przejęcia |
| `dashboard.spec.ts` | panele wg roli, zakres czasu, liczniki, alerty |
| `artifacts.spec.ts` | widoczność artefaktów, filtry, grupowanie, plik zniknął |
| `admin.spec.ts` | CRUD użytkowników, zespołów i pul |
| `tokens-adb-keys.spec.ts` | tokeny API (sekret raz, działa, unieważnienie), klucze ADB |
| `admin-logs-settings.spec.ts` | dziennik zdarzeń (filtry), opinie, ustawienia farmy |
| `farm-settings-effects.spec.ts` | skutki ustawień: komunikat (nagłówek i logowanie, poziomy), rejestracja, etykieta identyfikatora, ukryte zakładki, SMS, domyślny URL (Android/iOS), progi ostrzeżeń na pulpicie, zapis całego formularza, błąd walidacji, tylko-odczyt |
| `i18n.spec.ts` | brak polskiego w EN, brak twardego angielskiego w PL |
| `hardware.spec.ts` | `@hardware` — prawdziwy podgląd, Inspector iOS, VoiceOver (domyślnie wyłączone) |
