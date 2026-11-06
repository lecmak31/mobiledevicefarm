# Polityka bezpieczeństwa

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
  [docs/https.md](docs/https.md)). Bez tego ciasteczko sesji może pójść po http.
- **Konta i role** — zamknij otwartą rejestrację, gdy zespół ma już konta
  (Ustawienia → Konta). Konto daje dostęp ADB do telefonów, więc to realna władza.
- **Dane wrażliwe w artefaktach** — czytnik SMS/OTP oraz dziennik akcji są
  domyślnie **wyłączone**; włączając je, wiedz, co zapisują (treść wiadomości,
  wpisywany tekst — dziennik akcji potrafi redagować pola haseł).

## Wersje

Farma ma jeden numer wersji dla całości. Poprawki bezpieczeństwa trafiają do
najnowszej wersji na gałęzi głównej.
