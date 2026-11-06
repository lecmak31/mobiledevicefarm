# AGENTS.md — @mdf/provider (Android)

Provider **Androida**: jedna instancja na maszynę z telefonami, jedyne miejsce w
systemie, które dotyka adb. Kontekst wspólny (model hub+provider, Redis, sesje,
RBAC, cykl życia urządzenia) jest w **głównym `AGENTS.md`** — tu tylko specyfika
tej paczki. iOS ma **osobny** provider (`packages/provider-ios`) — nie mieszać
dróg; androidowej się nie rusza przy pracy nad iOS.

## Mapa paczki

- **`api.ts`** — ~50 tras HTTP (port `28003`, `PROVIDER_API_PORT`), do których
  serwer forwarduje czynności. Nowa czynność = trasa tu + cienka trasa w serwerze.
- **`worker.ts`** — jeden worker na urządzenie (leniwy start, heartbeat, własny
  `wsPort` 28004+). Wejście dotykowe idzie WS do `handleInput`; tekst/klawisze
  trasami `/input` i `/keyevent`.
- **Obraz — scrcpy.** `scrcpy-server.jar` (`vendor/`, wgrywany na telefon), strumień
  tnie `scrcpy-stream-parser.ts` (ramki `[type:u8][pts:u64be][dane]`), front dekoduje
  WebCodecs. Adres, który provider ogłasza, wybiera **`adresy.ts`** (`EXTERNAL_HOST`
  albo karty sieciowe). **Wymóg https poza localhostem** (WebCodecs) — `docs/https.md`.
- **`recording/`** — dziennik akcji sesji (artefakt `kind:'actions'`) z tych samych
  punktów wejścia; nazwę trafionego elementu bierze przez szew `ZrodloDrzewa`:
  leniwy `dump-uiautomator.ts` albo szybki demon `dump-daemon.ts` (`packages/uidump`).
  Redakcja pól hasła i całość — `docs/session-recording*.md`.
- **Zdalne ADB** — osobne porty `28100+` (`REMOTE_DEBUG_PORT_BASE`).

## Porty

| co | port | env |
|---|---|---|
| adb | 5037 | `ADB_PORT` |
| HTTP API | 28003 | `PROVIDER_API_PORT` |
| WS podglądu (per telefon) | 28004+ | `WS_BASE_PORT` |
| zdalne ADB (per telefon) | 28100+ | `REMOTE_DEBUG_PORT_BASE` |

## Testy / uruchomienie

```bash
pnpm --filter @mdf/provider test -t "fragment nazwy przypadku"
./ops/farm.sh restart provider          # w farmie (nadzorca pilnuje /healthz)
```

## Pułapki

- **`any` na granicy z adbkit/scrcpy** jest świadomy — ostrzeżenie ESLint, nie błąd
  do „naprawienia" przy okazji (tak samo reguły `react-hooks`).
- **Demon `uidump`** sięga ukrytego API `UiAutomation` przez refleksję — zależny od
  wersji Androida, wymaga sprawdzenia na sprzęcie; commitowany jest tylko
  `vendor/mdf-uidump.jar`, `packages/uidump/build/` to gitignore.
- **Zwolnienie/wygaśnięcie sesji zamyka strumień sterowania** (`rozlaczWidzow`,
  WS 4001) — inaczej otwarte osobne okno sterowałoby oddanym telefonem.
- `./ops/farm.sh` i `pnpm dev` walczą o te same porty — najpierw `farm.sh stop`.
