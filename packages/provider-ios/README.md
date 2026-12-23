# @mdf/provider-ios

Provider farmy dla urządzeń **iOS** — odpowiednik `@mdf/provider` (Android), ale
dla iPhone'ów/iPadów. Odkrywa telefony, rejestruje je do wspólnej puli (Redis),
wystawia HTTP API komend dla serwera i **sam pilnuje WDA** (uruchamia, sprawdza
zdrowie, restartuje przy degradacji).

Pełny projekt i decyzje: `notes/pl/ios-support.md`. Chudy kanał wejścia i fork WDA:
`packages/ios-agent`.

## Co robi

- **Rejestracja do puli**: publikuje stan urządzeń na `mdf:device:*` (jak Android),
  z `platform:'ios'` i `apiBaseUrl` — telefon wpada do tej samej listy co Androidy.
- **HTTP API** (`:27905`): `/devices/:serial/{tap,swipe,input,button}` → chudy kanał
  FastInput; `/devices/:serial/mjpeg` → proxy podglądu; `/healthz` → nadzór.
- **Cykl życia WDA**: tunel go-ios (userspace, bez roota) + `ios runwda` per telefon,
  forwardy (iproxy), dwuwarstwowe zdrowie (WDA HTTP + FastInput), auto-restart.
- **Podgląd MJPEG** podbity do 30 fps (WDA domyślnie 10).

## Wymagania na maszynie (Mac)

- **macOS + Xcode** (WDA to bundle XCTest).
- **go-ios** (`npm i -g go-ios`) — tunel + `runwda`. Tunel userspace nie wymaga roota.
- **libimobiledevice/iproxy** (`brew install libimobiledevice`) — forwardy portów
  i odczyt informacji, baterii oraz pamięci przez `ideviceinfo` po USB. Gdy
  narzędzie jest niedostępne, odczyt korzysta z go-ios z limitem czasu.
- **ffmpeg** (`brew install ffmpeg`) — nagrywanie ekranu (MJPEG → MP4). Tylko dla
  zakładki „Nagrywaj"; bez niego reszta działa, samo nagrywanie zwróci błąd.
- **Fork WDA** (chudy kanał wejścia) wgrany do projektu Xcode:
  ```bash
  packages/ios-agent/scripts/apply-to-wda.sh ~/WebDriverAgent
  ```
- Telefon: Developer Mode, zaufany certyfikat, **Auto-Lock = Nigdy** (żeby WDA nie
  padało po uśpieniu ekranu). To jedyne kroki fizyczne per urządzenie.

**Zero-touch:** WDA na telefonie provider instaluje sam — gdy podpięty telefon nie
ma runnera, `restartWda` odpala `xcodebuild test` (build+install+run), a kolejne
restarty idą lekkim `ios runwda`. Domyślny zespół podpisujący to `ABCDE12345`;
nadpisz go przez `WDA_TEAM` dla innego konta Apple. Przy pustym `WDA_TEAM` trzeba
zbudować raz ręcznie:
```bash
xcodebuild build-for-testing -project .../WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner -destination 'id=<UDID>' -allowProvisioningUpdates \
  DEVELOPMENT_TEAM=<TEAM> PRODUCT_BUNDLE_IDENTIFIER=com.mobiledevicefarm.wda
```
Porty hosta provider przydziela sam (stały offset per udid w `~/.mdf-ios-ports.json`),
więc podłączenie/odłączenie telefonu nie rusza portów pozostałych.

## Uruchomienie

**Samodzielnie (dev):**
```bash
pnpm --filter @mdf/provider-ios dev      # tsx
# albo build + start:
pnpm --filter @mdf/provider-ios build && node packages/provider-ios/dist/index.js
```

**Jako usługa farmy (nadzorca):** provider iOS jest dla Maca, nie każdej maszyny,
więc `USLUGI` nadpisujemy przez `MDF_USLUGI`:
```bash
MDF_USLUGI="server provider-ios" ./ops/farm.sh restart
```
Nadzorca pilnuje `/healthz` (:27905) i restartuje przy awarii. Na dedykowanym Macu
dodaj `export MDF_USLUGI="server provider-ios"` do profilu, by przeżyło reboot.

## Konfiguracja (env)

| Zmienna | Domyślnie | Opis |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | pula farmy |
| `PROVIDER_ID` | `ios-<host>` | tożsamość providera |
| `IOS_API_PORT` | `27905` | HTTP API (poza zakresem strumieni Androida 28004+) |
| `WDA_LAUNCHER` | `go-ios` | `go-ios` (lekki) albo `xcodebuild` (fallback) |
| `WDA_BUNDLE` | `com.mobiledevicefarm.wda` | bundle WDA |
| `WDA_TEAM` | `ABCDE12345` | zespół podpisujący; pusta wartość wyłącza zero-touch instalację WDA |
| `WDA_LIFECYCLE` | `1` | auto-restart WDA (0 = ręcznie) |
| `MJPEG_FRAMERATE` | `30` | fps podglądu (zbić przy WAN/wielu telefonach) |
| `FASTINPUT_PORTS` / `MJPEG_PORTS` / `WDA_PORTS` | — | `udid:port,…`; brak = stały offset per udid |

## Uwaga o pamięci/skali

`go-ios runwda` ≈ 38 MB/telefon (vs ~103 MB `xcodebuild`). Kilkanaście telefonów
≈ ~1 GB hosta — limitem jest USB/hub i tunele, nie RAM (patrz `notes/pl/ios-support.md`).

## SIM i kondycja na liście urządzeń

Provider publikuje w heartbeacie poziom baterii, zasilanie, zajętość pamięci
oraz potwierdzony stan SIM. Odczyt przez USB jest współdzielony z zakładką
„Urządzenie” i buforowany przez 60 sekund; ręczne „Odśwież” pobiera nowe dane.
Brak odczytu nie wymazuje wcześniej zapisanych wartości.

`SIMStatus` odróżnia brak karty od stanu gotowości lub blokady PIN/PUK.
Status samej tacki nie rozstrzyga o obecności eSIM. Operator i typ fizyczna/eSIM
są pokazywane tylko przy jawnych danych telefonu; bez nich pozostaje ogólne
„SIM obecna” lub brak odczytu. Numery telefonu i identyfikatory kart nie są
publikowane w stanie urządzenia.

Standardowy odczyt baterii iOS nie udostępnia temperatury w znanej jednostce,
więc provider pozostawia ją pustą.

## Dostępność — VoiceOver

Zakładka „Dostępność” na iOS pozwala odczytać, włączyć i wyłączyć VoiceOver
(odpowiednik TalkBacka). Używa `ios voiceover get|enable|disable` przez go-ios,
bez modyfikacji WDA; wymaga wersji go-ios obsługującej te komendy i połączenia
z telefonem. Komendy mają limit czasu, a zmiana jest potwierdzana odczytem.
Przy błędzie interfejs pozwala odświeżyć stan zamiast zakładać wyłączenie.

Przed pierwszą zmianą w sesji serwer zapisuje stan VoiceOver. Koniec sesji
(również wymuszony lub automatyczny) przywraca tę migawkę, jeśli
`DEVICE_CLEANUP_ENABLED` jest włączone. Sesja bez zmian dostępności nie rusza
VoiceOver. Wyjątki `cleanup.keepInstalled` i ochrona runnera WDA nadal obowiązują.

Dźwięk czytnika jest odtwarzany na telefonie; strumień MJPEG nie przesyła go
do przeglądarki. VoiceOver zmienia sposób obsługi gestów na iOS.
