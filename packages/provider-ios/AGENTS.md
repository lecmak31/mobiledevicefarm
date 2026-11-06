# AGENTS.md — @mdf/provider-ios

Provider **iOS**: odpowiednik androidowego, ale dla iPhone'ów/iPadów. **Osobny,
niezależny moduł** — świadomie oddzielony od `@mdf/provider`, żeby ścieżka
androidowa (scrcpy, sesje, zakładki) została nietknięta. Kontekst wspólny (Redis,
sesje, RBAC, routing per-provider) jest w **głównym `AGENTS.md`**; ops/konfiguracja
w **`README.md`** tej paczki; plan i realia platformy w **`docs/wsparcie-ios.md`**;
fork WDA i protokół wejścia w **`packages/ios-agent`**.

## Zasada naczelna

**Provider iOS musi chodzić na Macu z fizycznie podpiętymi telefonami** (USB +
Xcode + go-ios) — nie da się go przenieść na zdalny serwer. Serwer (`@mdf/server`)
zostaje zdalny. `mac-dev.local` to maszyna dev/weryfikacyjna; docelowo osobny Mac
(patrz pamięć projektu / `docs/wsparcie-ios.md`). **Android nietknięty** — wszystkie
zmiany integracyjne są addytywne z fallbackiem.

## Jak to działa (od telefonu do przeglądarki)

1. **Odkrycie + rejestracja** — go-ios `list`/`info` → publikacja do wspólnego
   Redis (`mdf:device:*`) z `platform:'ios'` i `apiBaseUrl`; telefon wpada do
   **tej samej puli** co Androidy. Serwer routuje komendy po `apiBaseUrl`
   (`device-subscriber.ts` → `providerBaseFor(serial)`, env fallback).
2. **Podgląd — MJPEG (interim), nie WebCodecs.** WDA serwuje MJPEG (`:9100`,
   podbite do 30 fps przez appium/settings), provider proxuje na
   `/devices/:serial/mjpeg`, a `web/IosControl.tsx` pokazuje zwykłym
   `<img src=streamUrl>`. Docelowy H.264/QVH jest **zablokowany** (libusb/macOS 26)
   — MJPEG to świadomy interim, nie cel. **Nagrywanie** też idzie z MJPEG: `/record/start`
   odpala `ffmpeg -f mjpeg -i <mjpeg> -c:v libx264` → MP4, `/record/stop` domyka
   SIGINT-em i oddaje plik. Wymaga **ffmpeg** na Macu (`brew install ffmpeg`).
3. **Wejście — chudy kanał FastInput, nie HTTP WDA.** Fork WDA
   (`packages/ios-agent`, `FBFastInputServer`) daje binarny, trwały kanał — provider
   gada z nim przez `iproxy` (`thin-input-client.ts`), żeby tap/swipe/tekst miały
   niskie opóźnienie. WDA po HTTP służy tylko do **zdrowia, MJPEG i sesji**.
4. **Sterowanie serwera** — osobny moduł `packages/server/src/routes/ios.ts`
   (`/api/v1/ios/…`): sesje `acquire`/`release` + strażnik własności (jak przy
   Androidzie: 404 gdy brak, admin omija, inaczej 403), forward do providera.

## HTTP API providera (`:27905`)

- `POST /devices/:serial/{tap,swipe,input,button}` → chudy kanał FastInput
- `GET  /devices/:serial/mjpeg` → proxy podglądu
- `GET  /healthz` → nadzór (nadzorca farmy pyta co ~10 s)

## Cykl życia WDA + zero-touch

Provider **sam pilnuje** WDA per telefon (`pilnuj`/`zapewnijWorker`):

- **Tunel go-ios userspace, BEZ roota** (`ENABLE_GO_IOS_AGENT=user`,
  `ios tunnel start --userspace`) — obalone wcześniejsze założenie o RemoteXPC/root.
- **Forwardy `iproxy`** — device-side porty stałe (WDA 8100, FastInput 8300,
  MJPEG 9100), na hoście **trwały offset per udid** (`~/.mdf-ios-ports.json`), więc
  podłączenie/odłączenie telefonu nie rusza portów pozostałych.
- **Zdrowie dwuwarstwowe** — WDA `/status` **i** kanał FastInput; grace na rozruch
  (`OKRES_ROZRUCHU`) + próg 2 kolejnych porażek, żeby nie ubić WDA w trakcie startu.
- **Launcher** — `czyWdaZainstalowane` decyduje: jest runner → lekkie `ios runwda`
  (~38 MB); **brak runnera → `xcodebuild test`** (build+install+run), potem kolejne
  restarty idą runwda. **Auto-instalacja wymaga `WDA_TEAM`** (podpis). To jest
  „zero-touch nowego telefonu": po fizycznym przygotowaniu (Developer Mode +
  zaufany cert — jedyne kroki ręczne) provider sam wgrywa i uruchamia WDA.

## Pułapki

- **Przy pustym `WDA_TEAM` zero-touch się nie odpali** — provider zaloguje „brak WDA_TEAM"
  i pominie instalację. Domyślny zespół to `ABCDE12345`; nadpisanie: `WDA_TEAM` w root `.env`
  (gitignored) + `provider-ios` w `MDF_USLUGI`.
- **`czyWdaZainstalowane` jest zachowawcze przy błędzie** (tunel/RSD) — zakłada, że
  runner **jest**, by nie odpalać ciężkiego xcodebuild niepotrzebnie; nowy telefon
  trafi tu w kolejnym cyklu z działającym tunelem.
- **`ios apps` (i większość go-ios na iOS 17+) wymaga tunelu** — pętla życia stawia
  go przed sprawdzeniem, ale to źródło fałszywych „braków WDA" przy hiccupie tunelu.
- **Resztkowe WDA po `ios uninstall`** — proces device-side chwilę żyje i potrafi
  zaspokoić `czekajNaWda` przed świeżą instalacją (artefakt testu, nie produkcji).
- **Auto-Lock = Nigdy** na telefonie — inaczej WDA pada po uśpieniu ekranu.
- **Pamięć/skala**: `runwda` ≈ 38 MB/telefon (vs ~103 MB `xcodebuild`); limitem
  jest USB/hub i tunele, nie RAM (`docs/wsparcie-ios.md`, „Gęstość").

## Uruchomienie / testy

```bash
pnpm --filter @mdf/provider-ios build && node packages/provider-ios/dist/index.js
WDA_TEAM=<team> ENABLE_GO_IOS_AGENT=user node packages/provider-ios/dist/index.js  # ze zero-touch
MDF_USLUGI="server provider-ios" ./ops/farm.sh restart                             # jako usługa farmy
```
