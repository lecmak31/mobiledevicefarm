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
