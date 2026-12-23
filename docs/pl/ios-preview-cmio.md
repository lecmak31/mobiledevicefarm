# Podgląd iPhone'a przez CoreMediaIO (jak Vysor) — pomiary

[English](../en/ios-preview-cmio.md) · **Polski**

Pomiary z 2026-11-07, iPhone 17 / iOS 26, Mac z macOS 26, kabel USB.
Narzędzie: `packages/provider-ios/native/ios-video-probe` (sonda, nie część farmy).
Tło: raport „Szybkość podglądu iPhone Vysor” — Vysor na Macu bierze obraz tą drogą
i nie instaluje niczego na telefonie.

## Wyniki

| | kl./s przy ruchu | transfer | format |
|---|---|---|---|
| WDA MJPEG (obecny podgląd, ustawione 30 kl./s, jakość 35) | **14** | 2,5 MB/s | JPEG ~180 kB/klatkę |
| CMIO (`AVCaptureVideoDataOutput`, `videoSettings = [:]`) | **43–60** | 0,7–1,2 MB/s | H.264 (`avc1`) z telefonu, 1206×2622 |

- Telefon oddaje gotowe, sprzętowo zakodowane H.264 — można je przesłać do
  przeglądarki (WebCodecs) bez przekodowania. Klatka kluczowa ~co 0,5–1 s.
- 2 minuty ciągłego przechwytywania: 59,5 kl./s, 1 zgubiona klatka.
- Pierwsza klatka 0,6–1,6 s po starcie. Bez zgody TCC na kamerę w tym teście.

## Pułapka: przełączenie konfiguracji USB

Start **i** stop przechwytywania przełączają konfigurację USB iPhone'a (ukryta
konfiguracja QuickTime). Telefon „odpina się i podpina”:

- tunel go-ios dostaje nowy port, a agent tunelu potrafi zostawić martwy wpis
  (port zgłoszony, nic nie nasłuchuje),
- `ios runwda` traci testmanagerd → WDA pada ok. 10–20 s później,
- provider podnosi WDA sam, ale z backoffem (90 s, rosnąco do 15 min), a przy
  martwym tunelu nie podnosi wcale — pomogło zabicie agenta tunelu i restart
  `provider-ios`.

Gdy przechwytywanie startuje **przed** WDA i trwa nieprzerwanie, oba działają
razem (sprawdzone: 2 min, tapnięcia przez WDA przechodziły).

## Wnioski dla wdrożenia

1. Przechwytywanie CMIO musi startować przy podłączeniu telefonu, przed WDA, i
   trwać cały czas (nie per sesja/widz) — inaczej każdy widz zrywa sterowanie.
2. Provider musi sprawdzać zdrowie tunelu (czy zgłoszony port nasłuchuje), a nie
   tylko czy agent żyje, i po przełączeniu USB od razu restartować tunel i WDA.
3. Helper audio (`ios-audio-capture`) też dodaje wyjście wideo — ma ten sam
   skutek. Audio i wideo powinny iść z jednej, stale działającej sesji.
4. Do sprawdzenia: tryb demo paska statusu (9:41) w trakcie przechwytywania,
   zachowanie po zablokowaniu telefonu i obrocie.

## Uśpienie Maca (znalezione w nocy z 7 na 8 listopada)

Mac usypiał się od 23:05 i budził na chwilę co ~16 min (`pmset -g log`). Każde
wybudzenie zrywało XCTest („lost connection to testmanagerd”) i WDA padało — to
nie wina przechwytywania. `ops/farm.sh` trzyma teraz maszynę w stanie czuwania,
dopóki działa nadzorca (`caffeinate -is`); `MDF_ALLOW_SLEEP=1` pozwala usypiać.

## VoiceOver z klawiatury i FastInput (8 listopada)

- Klawisze wysyłane akcjami WDA (także Ctrl+Option+strzałka) nie sterują
  VoiceOverem — trafiają do aplikacji.
- Gesty VoiceOvera przez WDA (szybkie przesunięcie = następny element) działają
  i telefon reaguje w ~1,5 s, ale przy włączonym VoiceOverze XCTest czeka po
  każdym geście ~5,8 s, a WDA wykonuje polecenia po kolei → najwyżej krok na ~6 s.
- FastInput (nasz dodatek do WDA, zbudowany i zainstalowany na próbę): bez
  VoiceOvera przesunięcie 0,4–0,65 s (W3C ~0,85 s), ale z VoiceOverem gest nie
  działa wcale (brak potwierdzenia, fokus stoi), a sam serwer FastInput przestaje
  odpowiadać. Wrócono do WDA 9.14.6 bez dodatku.

## Usługa Accessibility Inspector (axAuditDaemon, go-ios v1.3.2)

- „Następny/poprzedni element” przez usługę Inspectora: 16–68 ms na krok
  (WDA z VoiceOverem: ~5800 ms), z gotowym opisem, który czyta VoiceOver
  (np. „FaceTime, Częste uaktualnienia”), oraz akcją „Aktywuj”.
- Ma WŁASNY fokus: ramka VoiceOvera się nie przesuwa — ani po Move, ani po
  deviceInspectorFocusOnElement / PreviewOnElement z konkretnym elementem.
- Nowe połączenie zaczyna od pierwszego elementu — do nawigacji potrzebne jest
  trwałe połączenie (proces na telefon).
