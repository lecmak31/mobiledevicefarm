# ios-audio-capture

Natywny helper (macOS/Swift), który przechwytuje **dźwięk podpiętego iPhone'a**
przez CoreMediaIO i streamuje surowy PCM na stdout. Używany przez `@mdf/provider-ios`
do podsłuchu VoiceOver na podglądzie (odpowiednik audio z TalkBacka Androida).

## Dlaczego tak
Dźwięk iPhone'a po USB wychodzi tylko protokołem QuickTime — tym samym, który
widzi QuickTime Player (urządzenie **muxed** = obraz+dźwięk). `go-ios` tego nie
umie. Natywny przechwyt Apple działa na macOS 26, **wbrew wcześniejszemu
założeniu**, ale z trzema warunkami odkrytymi na sprzęcie:

1. **Dwie flagi CMIO**: `AllowScreenCaptureDevices` **oraz**
   `AllowWirelessScreenCaptureDevices` (mimo USB). Sama pierwsza nie wystarcza —
   to był brakujący element, przez który uznano CMIO za „martwe na macOS 26".
2. **Kręcący się runloop** — urządzenie DAL rejestruje się asynchronicznie;
   enumeracja w pętli `Thread.sleep` nigdy go nie zobaczy.
3. **Telefon odblokowany** — ten sam warunek co WDA (→ `Auto-Lock=Never`).

Format wyjścia zmierzony na sprzęcie: **LPCM 48 kHz, 2 kan., 16-bit int** (interleaved).

## Build
```bash
packages/provider-ios/native/ios-audio-capture/build.sh
# → IosAudioCapture.app  (binarka w Contents/MacOS/IosAudioCapture)
```
`.app` z `Info.plist` jest wymagane dla uprawnień TCC (kamera+mikrofon). Podpis
ad-hoc do dev; do produkcji podpisz certyfikatem `WDA_TEAM` (build.sh go użyje,
gdy zmienna jest ustawiona).

## Użycie
```bash
# lista urządzeń muxed (do mapowania udid ↔ uniqueID po stronie providera)
IosAudioCapture.app/Contents/MacOS/IosAudioCapture list
# → [{"uniqueID":"…","name":"iPhone","modelID":"…","manufacturer":"…"}]

# strumień PCM na stdout (do SIGTERM):
IosAudioCapture.app/Contents/MacOS/IosAudioCapture capture [uniqueID]
# stdout: linia 1 = nagłówek JSON {"sampleRate":48000,"channels":2,"bits":16,"float":false}
#         dalej = surowy PCM (int16 LE, interleaved)
# stderr: logi
```

## Kontrakt dla providera (Etap 2)
Provider spawnuje `… capture <uniqueID>`, czyta stdout: **pierwsza linia** =
nagłówek formatu, **reszta** = ciągły PCM. Provider ramkuje (~20 ms), konwertuje
int16→Float32 po stronie przeglądarki, i rozsyła po `wss` jako `PACKET_AUDIO`.
Jeden helper per telefon, zarządzany jak `iproxy`/WDA (spawn/kill, restart).

## Do dopięcia
- **Mapowanie udid ↔ uniqueID**: `uniqueID` urządzenia muxed nie jest równy UDID
  telefonu. Przy >1 iPhonie provider musi zmapować (patrz `list`). Jeśli CMIO nie
  wystawia UDID, mapujemy po kolejności/korelacji podłączeń.
- Opcjonalnie: downmix do mono (mowa) dla mniejszego pasma.
