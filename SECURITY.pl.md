# Polityka bezpieczeństwa

[English](SECURITY.md) · **Polski**

## Zgłaszanie podatności

Jeśli znajdziesz podatność, zgłoś ją **prywatnie** — nie zakładaj publicznego
issue z opisem exploita. Użyj prywatnego zgłoszenia bezpieczeństwa GitHuba
(„Report a vulnerability" w zakładce **Security**) albo napisz do opiekuna
projektu. Odpowiem w rozsądnym czasie i ustalę sposób naprawy, zanim szczegóły
staną się publiczne.

## Założenie wdrożeniowe

MobileDeviceFarm jest pomyślany do uruchamiania w **sieci zaufanej (LAN/VPN)**,
nie na publicznym internecie. Przy tym założeniu zwróć uwagę na:

- **`AUTH_SECRET`** — ustaw długi, losowy sekret (`ops/install.sh` robi to sam
  przy pierwszym starcie); na produkcji serwer odmawia startu z wartością
  domyślną. Zmiana sekretu unieważnia wszystkie sesje.
- **TLS** — uruchamiaj za HTTPS i ustaw `COOKIE_SECURE=true` (zob.
  [docs/pl/https.md](docs/pl/https.md)). Bez tego ciasteczko sesji może pójść po http.
- **Konta i role** — zamknij otwartą rejestrację, gdy zespół ma już konta
  (Ustawienia → Konta). Konto daje dostęp ADB do telefonów, więc to realna władza.
- **Dane wrażliwe w artefaktach** — czytnik SMS/OTP oraz dziennik akcji są
  domyślnie **wyłączone**; włączając je, wiedz, co zapisują (treść wiadomości,
  wpisywany tekst — dziennik akcji potrafi redagować pola haseł).
- **API providerów** (28003 Android, 27905 iOS) nie mają własnego logowania —
  sprawdza je serwer. Od v0.5.3 odpowiadają tylko localhostowi; z sieci
  dostępne są wyłącznie porty strumieni telefonów: obraz i gniazdo pełnych
  Chrome DevTools, każde za własnym jednorazowym biletem, który serwer wydaje
  tylko osobie trzymającej telefon (serwowane tam pliki frontendu DevTools to
  publiczne buildy Chrome).
  Do v0.5.2 każdy w sieci mógł przez nie wykonać polecenie na telefonie.

## Wersje

Farma ma jeden numer wersji dla całości. Wspierana jest tylko najnowsza wersja:
poprawki bezpieczeństwa trafiają do niej (na gałęzi głównej), a starsze trzeba
zaktualizować.
