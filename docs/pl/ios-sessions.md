# Sesje i sprzątanie iOS

[English](../en/ios-sessions.md) · **Polski**

Zwykłe wejście na ekran iOS zajmuje wolne urządzenie albo ponownie używa aktywnej
sesji tej samej osoby, zachowując jej pierwotną migawkę aplikacji. Równoległe
żądania nie tworzą drugiej sesji. Cudza sesja powoduje `409 code: in_use`, także
dla administratora; administrator może ją jawnie zwolnić z listy urządzeń.

`POST /api/v1/ios/:serial/release` wymaga JSON `{ "sessionId": "<UUID>" }`.
Zwalnia tylko wskazaną aktywną sesję należącą do użytkownika. Powtórzone żądanie
lub żądanie ze starym identyfikatorem nie sprząta telefonu ponownie i nie zamyka
nowszej sesji. Po aktualizacji należy odświeżyć otwarte wcześniej ekrany iOS,
aby korzystały z nowego kontraktu zwolnienia.

Frontend odracza rozpoczęcie przejęcia do kolejnej tury, aby próbne odmontowanie
w React StrictMode nie zajmowało telefonu. Wyjście podczas żądania przejęcia
czeka na jego wynik i zwalnia otrzymaną sesję. Komunikat o cudzym użytkowniku
pojawia się wyłącznie przy `in_use`; awarie połączenia, serwera i logowania mają
osobne komunikaty. Po błędzie przejściowym można ponowić wejście.

## Reguły sprzątania

Zwolnienie ręczne, administracyjne, wygaśnięcie z bezczynności i zakończenie
przez harmonogram rezerwacji korzystają ze wspólnej ścieżki sprzątania iOS.
Najpierw kończy się nagrywanie ekranu i dziennik akcji. WDA pozostaje na telefonie.

- `DEVICE_CLEANUP_ENABLED=false` wyłącza sprzątanie aplikacji.
- Usuwane są tylko aplikacje dołożone względem poprawnej migawki z początku sesji.
- `cleanup.keepInstalled` chroni wskazane dokładne bundle ID na iOS oraz pakiety
  Androida. Nie zmienia ani nie czyści listy zapisanej w ustawieniach.
- `cleanup.keepRunning` pozostaje osobnym wyjątkiem od zamykania aplikacji
  Androida. Sam wpis na tej liście nie chroni przed odinstalowaniem. iOS nie
  dodaje na jej podstawie zamykania ani uruchamiania aplikacji.
- Brak poprawnej migawki, błąd pobrania bieżącej listy lub błąd odczytu wyjątków
  powoduje pominięcie odinstalowania, bez blokowania zwolnienia urządzenia.
- Provider odmawia usunięcia skonfigurowanych `WDA_BUNDLE` i
  `WDA_TESTRUNNER_BUNDLE` oraz runnerów kończących się na `.xctrunner`. Ochrona
  działa również przy ręcznym wywołaniu trasy odinstalowania.

Serializacja sesji iOS blokuje urządzenie także na czas sprzątania: nowy
użytkownik nie rozpoczyna sesji w trakcie usuwania aplikacji poprzednika.
Blokada `NO KEY UPDATE` pozwala równocześnie zapisać artefakt z kluczem obcym
wskazującym to urządzenie.

## Sprawdzenie lokalne

W działającym `pnpm dev` odśwież przeglądarkę, następnie:

1. Wejdź na iPhone'a, zwolnij go i wejdź ponownie — WDA powinien pozostać
   zainstalowany, a sesja powinna rozpocząć się bez fałszywego konfliktu.
2. Dodaj bundle ID aplikacji testowej do „Aplikacje, których nie odinstalowywać”
   w ustawieniach. Wgraj ją podczas sesji i zwolnij telefon — aplikacja powinna
   pozostać. Inna aplikacja dołożona w sesji podlega zwykłemu sprzątaniu.
3. Z drugiego konta spróbuj wejść na zajęty telefon — powinien pojawić się
   komunikat o innym użytkowniku, a jego sesja powinna pozostać aktywna.

Testy automatyczne korzystają z osobnej bazy `_test` i atrap providera;
nie instalują ani nie usuwają aplikacji z fizycznych telefonów.
