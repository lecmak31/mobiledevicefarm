# Dźwięk iPhone'a na podglądzie (VoiceOver na głośnikach laptopa)

[English](../en/ios-audio-voiceover.md) · **Polski**

Odpowiednik audio z TalkBacka Androida: włączasz VoiceOver na telefonie i słyszysz
go w przeglądarce. Dźwięk telefonu po USB wyciągamy natywnie przez CoreMediaIO
(protokół QuickTime), bo `go-ios` tego nie umie.

## Architektura (4 ogniwa, wzorowane na audio Androida)

```
iPhone ──USB──▶ native helper (CoreMediaIO) ──PCM/stdout──▶ provider-ios
                                                                  │
                                            audio.ts (ramkowanie 20 ms, PTS)
                                                                  │
                                            audio-ws.ts (WS, bilet, broadcast)
                                                                  │
   przeglądarka ◀── wss [type=3][pts u64be][PCM] ◀──────────────┘
   (int16→Float32 → AudioBuffer → planAudioPlayback)
```

- **Format ramki na drucie = IDENTYCZNY jak Android** (`packages/provider/src/android/scrcpy-stream-parser.ts`):
  `[type u8][pts u64be µs][payload]`, `WS_HEADER_SIZE=9`, `PACKET_AUDIO=3`.
  Różnica tylko w payloadzie: Android = Opus, **iOS = surowy PCM** (48 kHz, 2 kan.,
  16-bit int). Format podajemy w pierwszej wiadomości WS jako JSON
  `{type:'audioFormat',sampleRate,channels,bits,float}`, bo przeglądarka musi zrobić
  int16→Float32 bez WebCodecs (PCM→Web Audio działa też bez HTTPS).
- **Bilet**: ten sam jednorazowy co strumień Androida (`mdf:stream-ticket:<t>` →
  serial, atomowy GETDEL przez `POST /devices/:serial/stream-ticket`). iOS MJPEG
  nie używa biletu, więc nie ma kolizji — **nie potrzeba nowej trasy serwera**.

## Dlaczego PCM, a nie Opus (Opcja B)
CoreMediaIO oddaje gotowy PCM. Transkodowanie do Opusa pozwoliłoby wprost użyć
androidowego dekodera w webie, ale dokłada enkoder + latencję. PCM jest prostszy,
najniższa latencja, działa w każdym kontekście (Web Audio nie wymaga secure
context). Pasmo ~192 kB/s per słuchany telefon — na LAN bez znaczenia; w razie
czego downmix do mono zrobi z tego ~96 kB/s (TODO, mowa i tak jest mono).

## Native helper
Patrz `packages/provider-ios/native/ios-audio-capture/README.md` — tam są
**trzy warunki CMIO odkryte na sprzęcie** (dwie flagi, kręcący runloop, telefon
odblokowany), format wyjścia i kontrakt stdout. macOS 26 **działa** wbrew
wcześniejszemu założeniu „CoreMediaIO zepsute".

### Gotcha: `list` truje `capture`
Osobny krótkotrwały proces `list` DEREJESTRUJE urządzenie DAL przy wyjściu
(refcount→0); kolejny `capture` musi czekać na pełną re-rejestrację (>4 s) i
startuje z pustym strumieniem. Dlatego `audio.ts` **nie woła `list` w gorącej
ścieżce** — przy jednym telefonie `capture` bez uniqueID sam łapie jedyne
urządzenie. `list` to narzędzie offline do odczytania uniqueID pod mapę
`IOS_AUDIO_UNIQUE_IDS` (wiele telefonów).

## Konfiguracja (provider-ios)
| Env | Domyślnie | Rola |
|-----|-----------|------|
| `IOS_AUDIO_ENABLED` | `true` | kill-switch audio |
| `IOS_AUDIO_WS_PORT` | `27906` | jeden port WS audio (udid w ścieżce) |
| `IOS_AUDIO_UNIQUE_IDS` | — | `udid:uniqueID,...` przy wielu telefonach |
| `EXTERNAL_HOST` | `IOS_API_HOST`/127.0.0.1 | host w URL-u strumienia (zdalny dostęp) |
| `TLS_CERT`/`TLS_KEY` | — | wss (te same pliki co Android, `docs/pl/https.md`) |

## Status etapów
- **Etap 1 — native helper** ✅ zrobione i zweryfikowane na sprzęcie
  (`list` + `capture`; nagłówek JSON + PCM; peak VoiceOver 0.82 w spike'u).
  Bug ARC naprawiony: `setSampleBufferDelegate` trzyma delegata słabo → silna
  referencja + `withExtendedLifetime`.
- **Etap 2 — provider-ios** ✅ zrobione i zweryfikowane lokalnie
  (`audio.ts` + `audio-ws.ts`; WS na 27906; bilet z Redis; 512 ramek/10 s,
  każda type=3, 3840 B=20 ms, PTS 0/20000/40000 µs). `audioStreamUrl`
  publikowany w stanie urządzenia.
- **Etap 3 — serwer (przeniesienie `audioStreamUrl`)** ✅ zrobione — LŻEJ niż
  planowano: żadnej migracji ani kolumny. `audioStreamUrl` trzymany w pamięci
  (`audioUrlBySerial` w `device-subscriber`, jak `providerBaseBySerial`) i zwracany
  z reużytej trasy `POST /devices/:serial/stream-ticket` (`{ticket, streamUrl, audioStreamUrl}`).
- **Etap 4 — web (konsument PCM + przełącznik)** ✅ zrobione:
  hook `useIosAudio` (bilet → WS → demux `[type=3]` → int16→Float32 ÷32768 →
  `AudioBuffer` → `planAudioPlayback`), przełącznik „Dźwięk na tym laptopie"
  w `IosAccessibility`, i18n PL/EN. Zaktualizowany nieaktualny `ios.voiceOverAudio`.
- **Etap 5 — sprzątanie** ✅ z projektu (bez dodatkowego kodu): release = zamknięcie
  WS → licznik referencji → `SIGTERM` helpera; shutdown/osierocenie providera →
  pęknięcie potoku stdout → helper ginie na `SIGPIPE` przy następnym zapisie PCM.
  `stopAudio(udid)` wyeksportowany na wypadek jawnego haka release.

## Blokada strukturalna (nie dla audio, ale dotyka farmy iOS)
Limit konta Apple Developer (free = 100 iPhone'ów/rok, podpis 7 dni) blokuje
skalowanie wgrywania WDA na nowe telefony — osobny temat (konto płatne/enterprise).
