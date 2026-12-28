# Wersjonowanie, wdrożenie i powrót do poprzedniej wersji

[English](../en/versioning.md) · **Polski**

Cel: każdą wersję farmy da się nazwać, wdrożyć bez przestoju na budowanie i -
gdy coś pójdzie źle - wrócić do poprzedniej w kilka sekund, bez utraty danych.

## Zasady w skrócie

1. **Jedna wersja dla całej farmy** (semver), nadawana przez `ops/release.sh`,
   zawsze z **tagiem** `vX.Y.Z`. Wdraża się wyłącznie tagi.
2. **Przed każdą migracją kopia bazy** (`ops/backup-db.sh`), trzymanych jest
   10 ostatnich.
3. **Każde wydanie budowane obok**, we własnym katalogu; farma działa z dowiązania
   `current`. Powrót = przestawienie dowiązania i restart.
4. **Migracje „najpierw dodaj, usuń później”** - starszy kod musi działać na
   nowszej bazie. Pilnuje tego `pnpm db:safe` (część `pnpm check`).
5. **Wdrożenie sprawdza zdrowie** i samo wraca do poprzedniej wersji, jeśli nowa
   nie odpowie w czasie.
6. **Lista usług maszyny jest zapamiętana** w stanie farmy, nie w zmiennej
   środowiskowej.

## Wydanie

```bash
node ops/changelog.mjs draft   # szkic „## Unreleased” z listy commitów od ostatniego tagu
# przepisz szkic po angielsku na opis skutków; git commit -am "docs: changelog"
./ops/release.sh minor         # albo patch / major: podbija wersję, datuje wpis, commit, tag
git push && git push origin v0.6.0
```

Opis zmian jest częścią wydania, nie dopiskiem po nim: `release.sh` odmawia,
dopóki wpis „Unreleased” nie jest przepisany (szkic ma znacznik
`REWRITE`). Wpisy w CHANGELOG.md pisze się po angielsku. Tag niesie ten wpis jako opis - `git show v0.6.0` mówi, co
się zmieniło - a `.github/workflows/release.yml` robi z wypchniętego tagu
GitHub Release z tym samym tekstem. Starszy tag opisuje się ręcznie:
Actions → Release → Run workflow → `v0.5.2`.

## Wdrożenie

```bash
git fetch --tags
./ops/deploy.sh v0.5.0
```

Co robi `ops/deploy.sh`:

1. buduje tag w `~/Library/Application Support/mdf/releases/v0.5.0`
   (`git worktree`, własne `node_modules`) - **farma w tym czasie działa dalej**;
2. robi kopię bazy (`backups/<data>-before-v0.5.0.sql.gz`);
3. stosuje migracje;
4. przestawia `current` na nowe wydanie i restartuje farmę (z nadzorcą);
5. czeka do 150 s, aż serwer zgłosi `status: ok` **i commit nowego wydania**,
   a wszystkie usługi odpowiedzą na `/healthz`; inaczej wraca na poprzednie
   wydanie i kończy się błędem;
6. zapisuje wynik w `releases.log` i usuwa najstarsze wydania (zostaje bieżące,
   poprzednie i kilka najnowszych).

`ops/deploy.sh v0.5.0 --build-only` tylko buduje i sprawdza, bez przełączania.

**Pierwsze wdrożenie na maszynie** - trzeba raz podać, które usługi tu działają
(potem są zapamiętane w `uslugi`):

```bash
MDF_SERVICES="server provider provider-ios" ./ops/deploy.sh v0.5.0
```

`ops/install.sh` zostaje do pierwszej instalacji na nowej maszynie (buduje
w miejscu). Też robi kopię bazy przed migracjami.

## Powrót

```bash
./ops/rollback.sh            # do wersji sprzed ostatniego wdrożenia
./ops/rollback.sh v0.4.4     # do konkretnej zbudowanej wersji
./ops/rollback.sh --list     # co jest dostępne
```

Trwa kilka sekund: wydanie jest już zbudowane, zmienia się tylko dowiązanie
i następuje restart. **Baza zostaje bez zmian** - dzięki zasadzie 4 starszy kod
działa na nowszym schemacie. Skrypt informuje, ile migracji jest nowszych od
wersji docelowej.

### Przywrócenie danych (rzadko)

Tylko gdy migracja uszkodziła dane. Traci się wszystko, co zapisano po kopii:

```bash
./ops/farm.sh stop
./ops/restore-db.sh "~/Library/Application Support/mdf/backups/<plik>.sql.gz" --yes
./ops/rollback.sh v0.4.4     # albo ./ops/farm.sh start prod
```

`restore-db.sh` odmawia, gdy serwer działa, i najpierw zapisuje kopię bieżącego
stanu (`before-restore`).

## Farma bez internetu (paczka offline)

Maszyna farmy bez dostępu do internetu (bez rejestru npm i GitHuba) nie zbuduje
wydania sama - `deploy.sh` robi `pnpm install`. Wydanie przychodzi wtedy jako
gotowa **paczka offline** zbudowana na maszynie z internetem:

```bash
# na maszynie z internetem (ten sam typ: Mac z Apple Silicon)
./ops/bundle.sh v0.7.3 --devtools <rewizja-WebView>
# → dist-bundles/mdf-v0.7.3-offline-darwin-arm64.tar.gz (+ SHA-256)

# na farmie, bez internetu
./ops/deploy.sh --bundle mdf-v0.7.3-offline-darwin-arm64.tar.gz
```

Paczka to wydanie gotowe do uruchomienia: kod z historią git (tagi - dla
`deploy`/`rollback`), zainstalowane `node_modules`, zbudowane paczki i frontend
Chrome DevTools dla przycisku „Pełne DevTools" (provider poda go z dysku). Dalej
wszystko jak przy zwykłym wdrożeniu: kopia bazy, migracje, przełączenie,
sprawdzenie zdrowia i automatyczny powrót, `rollback.sh` działa tak samo.

- **Architektura musi się zgadzać** - moduły natywne (argon2, msgpackr) są
  zbudowane pod maszynę, na której robiono paczkę; `deploy.sh` odmówi paczki pod
  inny procesor/system.
- **Pomocniki iOS** (Swift: szybki podgląd, dźwięk) `deploy.sh` przebudowuje na
  miejscu lokalnym `swiftc` - paczkę zrobioną na nowszym macOS da się więc
  wdrożyć na starszym.
- **Rewizję WebView** do `--devtools` widać w logu providera przy otwarciu
  DevTools (`DevTools target prepared … revision`) albo w `chrome://version` na
  telefonie (hash po „@"). Bez `--devtools` paczka bierze frontendy, które już
  leżą w `packages/provider/vendor/devtools-frontend/`.

**Pierwsza instalacja / skok ze starej wersji bez `deploy.sh`** (np. z 0.4.x).
Bez `./ops/install.sh` - ten robi `pnpm install`. `FARM` to katalog farmy:

```bash
FARM=~/mobiledevicefarm
cd "$FARM" && ./ops/farm.sh stop                       # starym skryptem; kontenery zostają
docker exec mdf-postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' > ~/mdf-backup.sql
cd .. && mv "$FARM" "$FARM-old"                        # odłóż stary katalog
tar -xzf mdf-<tag>-offline-darwin-arm64.tar.gz         # pod TĄ SAMĄ ścieżką (.env ma ścieżki bezwzględne)
OLD="$FARM-old"
cp "$OLD/.env" "$OLD/docker-compose.yml" "$FARM/"      # docker-compose.yml: nazwa bazy i wolumenu
cp -Rp "$OLD/var" "$FARM/"                             # var/tls - certyfikaty HTTPS
[ -d "$OLD/packages/provider/var" ] && cp -Rp "$OLD/packages/provider/var" "$FARM/packages/provider/"
[ -d "$OLD/packages/provider-ios/var" ] && cp -Rp "$OLD/packages/provider-ios/var" "$FARM/packages/provider-ios/"
[ -f "$OLD/packages/provider-ios/selfIdentity.plist" ] && cp "$OLD/packages/provider-ios/selfIdentity.plist" "$FARM/packages/provider-ios/"
cd "$FARM"
(cd packages/server && set -a && . ../../.env && set +a && ./node_modules/.bin/tsx src/db/migrate.ts)
for f in packages/provider-ios/native/*/build.sh; do bash "$f"; done   # tylko z iPhone'ami
MDF_SERVICES="server provider" ./ops/farm.sh start prod                # + provider-ios, jeśli są iPhone'y
```

- **Migracje są obowiązkowe** - serwer nie migruje sam przy starcie (robią to
  `install.sh` i `deploy.sh`). Bez nich logowanie kończy się 500 (`Failed query …
  from "users"`), bo kod pyta o kolumny, których stara baza nie ma.
- **`provider-ios` tylko z iPhone'ami** - potrzebuje go-ios (`ios` w `PATH`)
  i `WDA_TEAM` w `.env`. Lista usług zapisuje się na stałe.
- **`Permission denied` na `~/Library/Application Support/mdf`** - stara farma
  była kiedyś uruchomiona przez `sudo`; `sudo chown -R "$USER":staff
  ~/Library/Application\ Support/mdf ~/Library/Logs/mdf`.

Powrót: zatrzymaj nową, zamień katalogi z powrotem, uruchom starą (migracje tylko
dodają kolumny - stara wersja je pomija).

## Migracje „najpierw dodaj, usuń później”

Powrót kodu bez cofania bazy działa tylko wtedy, gdy poprzednia wersja poradzi
sobie z nowszym schematem:

| zmiana | jak robić |
|---|---|
| nowa tabela / kolumna (nullable lub z domyślną) / indeks | od razu - bezpieczne |
| usunięcie kolumny lub tabeli | wydanie N: kod przestaje jej używać; wydanie N+1: migracja z `DROP` |
| zmiana nazwy | dodaj nową kolumnę, pisz do obu, przenieś dane; starą usuń w kolejnym wydaniu |
| zmiana typu, `NOT NULL` | nowa kolumna + przeniesienie danych; zaostrzenie w kolejnym wydaniu |

`pnpm db:safe` odrzuca migrację z `DROP TABLE/COLUMN`, `RENAME`, zmianą typu,
`SET NOT NULL` lub `DROP TYPE`, chyba że plik zawiera linię
`-- contract: <dlaczego to już bezpieczne>` - świadome potwierdzenie, że poprzednie
wydanie tego nie używa.

## Gdzie co leży

```
~/Library/Application Support/mdf/
  current -> releases/v0.5.0   działające wydanie (farm.sh uruchamia się stąd)
  releases/<tag>/              zbudowane wydania (.env i dane - dowiązania)
  data/provider-var/           artefakty sesji, wspólne dla wydań
  backups/                     kopie bazy
  releases.log                 historia wdrożeń i powrotów
  uslugi, tryb, *.pid          stan nadzorcy
```

Konfiguracja (`.env`) zostaje w głównym katalogu repo i jest wspólna dla wszystkich
wydań. Zmienne `MDF_STATE_DIR` i `MDF_LOGS_DIR` służą tylko do testów skryptów
w piaskownicy.
