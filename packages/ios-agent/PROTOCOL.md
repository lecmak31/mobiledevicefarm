# Protokół chudego kanału wejścia (Fast Input)

Binarny protokół między providerem (host, Node) a agentem w telefonie (dodatek
w forku WebDriverAgent). Cel: **jak najkrótsza ścieżka** dla dotyku — trwałe
gniazdo TCP zamiast żądania HTTP na każdy tap, bez JSON i bez czekania na
„quiescence".

Transport: **TCP**, jedno trwałe połączenie. Host łączy się przez `go-ios
forward <port_hosta> <port_telefonu>` (analogicznie do `adb forward`). Agent
nasłuchuje na porcie na telefonie (domyślnie **8300**).

## Ramka

Każda komenda to jedna ramka:

```
[type: u8][len: u16 BE][payload: len bajtów]
```

- `type` — rodzaj komendy (niżej),
- `len` — długość payloadu w bajtach (0–65535),
- liczby zmiennoprzecinkowe: **float32 big-endian** (IEEE-754),
- współrzędne: **w punktach ekranu** (nie znormalizowane) — mapowanie z pikseli
  podglądu robi host, bo tylko on zna wymiary wideo. Agent dostaje gotowe punkty.

Po wykonaniu każdej komendy wejścia (TAP/SWIPE/PRESS) agent odsyła **1 bajt ACK
`0x06`** — z kierunku serwer→klient, więc nie myli się z komendą PRESS (0x06)
idącą klient→serwer. Provider może go zignorować (tryb fire-and-forget) albo użyć
do pacingu/pomiaru opóźnienia. `INFO` (0x30) odsyła osobną ramkę odpowiedzi.

## Komendy

| type | nazwa | payload | znaczenie |
|------|-------|---------|-----------|
| 0x01 | TAP | `f32 x, f32 y` | dotknięcie i puszczenie w punkcie |
| 0x05 | SWIPE | `f32 x1, y1, x2, y2, durMs` | przeciągnięcie z x1,y1 do x2,y2 w durMs ms |
| 0x06 | PRESS | `f32 x, y, durMs` | długie przytrzymanie w punkcie przez durMs ms |
| 0x10 | TEXT | `u16 len, utf8[len]` | wpisanie tekstu (wymaga fokusa klawiatury) |
| 0x20 | BUTTON | `u8 button` | klawisz sprzętowy: 0=home |
| 0x30 | INFO | — | zapytanie o rozmiar/orientację → odpowiedź |

### Eksperymentalne (do weryfikacji na urządzeniu)

Dla **płynnego śledzenia palca na żywo** (down → wiele move → up rozłożone w
czasie, nie jeden gest). Wymaga stanu trwałego zdarzenia
(`beginsPersistentState`/`endsPersistentState`) — działa w teorii, ale trzeba
potwierdzić empirycznie. W trybie pewnym host używa `SWIPE` zamiast tego.

| type | nazwa | payload | znaczenie |
|------|-------|---------|-----------|
| 0x02 | DOWN | `u8 finger, f32 x, y` | palec w dół |
| 0x03 | MOVE | `u8 finger, f32 x, y` | palec przesuwa się |
| 0x04 | UP | `u8 finger, f32 x, y` | palec w górę |

### Odpowiedź INFO (0x30)

Agent odsyła ramkę:

```
[type=0x30][len=9][f32 width][f32 height][u8 orientation]
```

- `width`/`height` — rozmiar ekranu w punktach,
- `orientation` — 1=portrait, 2=portrait-upside-down, 3=landscape-left,
  4=landscape-right (wg `UIInterfaceOrientation`).

## Uwagi projektowe

- **Współrzędne w punktach, nie znormalizowane** — bo host i tak zna wymiary
  wideo (przechwyt CoreMediaIO) i robi mapowanie raz; agent zostaje głupi i szybki.
- **Fire-and-forget z ACK** — do sterowania na żywo provider strzela komendy bez
  czekania (~µs na dyspozycję), a bajt ACK (0x06) po wykonaniu jest opcjonalny:
  pochłaniany przy fire-and-forget, przydatny do pomiaru (zmierzone: nasz kanał
  ~7 µs wysłania vs ~564 ms round-trip WDA HTTP).
- **Jedno połączenie na urządzenie** — nowe połączenie zastępuje poprzednie
  (provider trzyma jedno). To pasuje do modelu „jeden worker na telefon".
