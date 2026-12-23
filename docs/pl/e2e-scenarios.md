# Katalog scenariuszy E2E

[English](../en/e2e-scenarios.md) · **Polski**

Spis prawdziwych dróg użytkownika przez całą farmę — od logowania po awarię
telefonu w środku sesji — z informacją, **gdzie** dany scenariusz jest dziś
sprawdzany. To uzupełnienie [planu testów](test-plan.md): plan mówi, które
funkcje są w zakresie, jakie jest ryzyko, jak wygląda lista kontrolna wydania
i jakie błędy są znane; ten dokument schodzi poziom niżej — do kroków
i oczekiwanego wyniku. Listy kontrolnej wydania, inwentarza ekranów ani tabeli
znanych błędów tu nie powtarzamy.

## Jak czytać

**Priorytet** (ta sama skala co ryzyko w planie testów):
**W** — wyciek cudzych danych, utrata sesji/pracy, zablokowany telefon lub farma;
**Ś** — funkcja nie działa, ale jest obejście; **N** — kosmetyka.

**Automatyzacja** — gdzie scenariusz jest sprawdzany dziś:

| znacznik | co to | uruchamianie |
|---|---|---|
| `E:plik` | `packages/e2e/scenariusze/<plik>.test.ts` — prawdziwy HTTP (i Chrome w `interfejs`) po żywej farmie, atrapy `E2E-*` | `pnpm e2e` |
| `G:plik` | `packages/gui-tests/tests/<plik>.spec.ts` — Playwright/Chrome po żywej farmie, atrapy `E2E-GUI-*` | `pnpm test:gui` |
| `G:hardware` | `hardware.spec.ts`, oznaczone `@hardware`, tylko z `GUI_HARDWARE=1` i numerem telefonu | patrz plan testów §4/8 |
| `J:server/…`, `J:web/…`, `J:provider/…`, `J:ios/…` | testy jednostkowe/integracyjne paczki (`packages/server/tests`, `packages/web/tests[/screens]`, `packages/provider/tests`, `packages/provider-ios/tests`) | `pnpm test` |
| `R` | ręcznie przy szafie, na prawdziwym telefonie (lista w planie testów §5) | człowiek |
| `—` | nigdzie | |

Atrapy urządzeń nie mają providera: podgląd nie streamuje, a zakładki zależne od
telefonu pokazują stany błędu. Dlatego wszystko, co dzieje się **na** telefonie,
ma dziś w najlepszym razie `J` + `R`.

**Wspólne warunki wstępne** (nie powtarzane w tabelach): farma działa
(`/healthz` → `ok`), istnieją zespoły A i B, pula wspólna (bez zespołu), pule
zespołów A i B, telefon w każdej z nich i jeden bez puli („kwarantanna”); konta
każdej roli. Tak właśnie wygląda zestaw danych `packages/e2e/fixtures.ts`.

## Aktorzy i role

Źródło prawdy: `ROLE_PERMISSIONS` w `packages/shared/src/constants.ts`.

| aktor | co robi na farmie | czego nie może |
|---|---|---|
| **viewer** | widzi listę telefonów swojego zakresu, pulpit, artefakty, rezerwacje innych, ustawienia (odczyt), własne tokeny i klucze | przejąć telefonu, rezerwować, sterować |
| **tester** | to co viewer + przejęcie i sterowanie, rezerwacje, zdalne ADB | zarządzać kontami, pulami, zespołami, ustawieniami; widzieć rankingu osób i dziennika |
| **team-lead** | to co tester + lista kont (`user:view`) i ranking osób | zarządzać kontami; widzieć cudzych pul (lider nie jest adminem) |
| **admin** | wszystko na farmie: konta, zespoły, pule, ustawienia, dziennik, opinie, wymuszone zwolnienie, wycofywanie telefonów | przejąć konta super-admina ani nadać tej roli |
| **super-admin** | `*` — także zarządzanie super-adminami | — |
| **automat (token API)** | to samo co konto właściciela, przez `Authorization: Bearer` | wydawać/odwoływać/listować tokenów; więcej niż właściciel |

Zakres widoczności: pula bez zespołu = wspólna (wszyscy), pula zespołu = tylko
ten zespół, telefon bez puli = tylko admin. Cudzy telefon to **404, nie 403**.

---

## 1. Konto: logowanie, rejestracja, hasła

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| AUTH-01 | konto testera | 1) `/login` 2) adres e-mail + hasło 3) „Sign in” | lądowanie na liście urządzeń; nagłówek pokazuje konto | W | G:auth, J:server/auth, J:web/dashboard-login |
| AUTH-02 | konto testera | logowanie **nazwą** zamiast adresu | wpuszcza tak samo | Ś | G:auth, J:server/signup, J:web/dashboard-login |
| AUTH-03 | konto | złe hasło | czytelny komunikat, zostaje na `/login`; wpis w dzienniku | W | G:auth, J:server/auth |
| AUTH-04 | — | złe hasło do istniejącego konta vs nieistniejący adres | identyczny kod i treść odpowiedzi (brak enumeracji kont) | W | E:sciezki, J:server/auth |
| AUTH-05 | konto wyłączone przez admina | logowanie poprawnym hasłem | 403 z konkretnym powodem; złe hasło do wyłączonego konta = jak nieistniejące | W | E:sciezki |
| AUTH-06 | niezalogowany | wejście na `/`, `/dashboard`, `/admin/users`… | przekierowanie na `/login` | W | G:auth |
| AUTH-07 | niezalogowany | `GET /devices`, `/audit`, `/alerts`, `/artifacts`, `/users`, `/settings` bez tokenu | 401/403 | W | E:uprawnienia |
| AUTH-08 | zalogowany | „Sign out” | wylogowanie, cookie odświeżania unieważnione, powrót na `/login` | Ś | G:auth |
| AUTH-09 | `auth.signup.enabled` = true (domyślnie) | 1) `/login` → „Create account” 2) adres, nazwa, hasło ×2 | konto `tester` bez wymuszonej zmiany hasła, od razu wpuszcza; widzi tylko pulę wspólną | W | J:server/signup, J:web/dashboard-login |
| AUTH-10 | rejestracja zamknięta w ustawieniach | link „Create account” i `POST /auth/signup` wprost | link niewidoczny; trasa odmawia (`signup_disabled`) | W | J:server/signup, J:web/dashboard-login |
| AUTH-11 | rejestracja otwarta | nazwa ze spacją / zajęty adres / zajęta nazwa / różne hasła | odmowa z informacją, **które** pole jest zajęte, po angielsku w EN | Ś | J:server/signup, J:web/dashboard-login, G:admin (duplikat nazwy) |
| AUTH-12 | — | `POST /auth/register` bez tokenu i jako tester | 401 / 403 — zakładanie cudzych kont tylko przez admina | W | E:sciezki, E:uprawnienia, J:server/auth |
| AUTH-13 | admin zakłada konto z hasłem tymczasowym | 1) pierwsze logowanie nowym kontem | `mustChangePassword: true`; ekran `/change-password`, reszta zablokowana | W | E:sciezki, G:auth, J:server/auth |
| AUTH-14 | AUTH-13 | ustawienie własnego hasła (obecne, nowe, powtórzenie) | stare hasło przestaje działać, nowe działa, blokada zdjęta | W | E:sciezki, G:auth, J:web/change-password, J:server/user-password |
| AUTH-15 | wymuszona zmiana | wywołanie API (sesją i tokenem API) przed zmianą hasła | odmowa — blokada obejmuje obie ścieżki uwierzytelnienia | W | J:server/tokens (`respektuje wymuszoną zmianę hasła`) |
| AUTH-16 | `/change-password` | hasło < 12 znaków / z listy oczywistych / różne powtórzenie / złe obecne | odmowa z powodem z API, nie „Validation failed”; ostrzeżenie o Caps Lock | Ś | J:web/change-password, J:server/password-policy |
| AUTH-17 | admin w `/admin/users` | 1) „Reset code” przy koncie 2) użytkownik na `/login` → „Forgot password” → kod + nowe hasło | nowe hasło działa, stare nie; kod jednorazowy; zły kod i nieznany login dają ten sam błąd | W | J:server/password-reset, G:admin (tylko wygenerowanie kodu) |
| AUTH-18 | poczta skonfigurowana (`emailResetEnabled`) | „Forgot password” → adres → kod z e-maila → nowe hasło | kod przychodzi na istniejący adres; nieznany adres — ta sama odpowiedź, nic nie wysłane | Ś | J:server/forgot-password |
| AUTH-19 | poczta nieskonfigurowana | „Forgot password” | ekran kieruje do admina (kod), nie obiecuje e-maila | Ś | J:server/forgot-password (200 bez wysyłki) |
| AUTH-20 | admin ustawia własną etykietę pola (`auth.identifierLabel`) | wejście na `/login` przed zalogowaniem | etykieta pola zmieniona; reguły nazwy bez zmian | N | J:server/public-info, J:web/dashboard-login |
| AUTH-21 | admin włączył komunikat (`announcement.*`) | `/login` i ekrany po zalogowaniu | pasek w kolorze wagi; info/ostrzeżenie da się zamknąć na sesję, awarii nie | Ś | J:server/public-info, J:web/announcement |
| AUTH-22 | zalogowany, token dostępu (15 min) wygasa | praca dalej po > 15 min | ciche odświeżenie z cookie; bez przerwania sesji telefonu | W | — |
| AUTH-23 | cookie odświeżania wygasło / hasło zmienione w innym miejscu | dowolna akcja | komunikat „Your session has expired. Sign in again.”, powrót na `/login` | Ś | — |
| AUTH-24 | konto usunięte przez admina | ponowna rejestracja tym samym adresem i nazwą | możliwa (adres i nazwa wracają do puli), historia sesji zostaje | N | J:server/user-delete |

## 2. Lista urządzeń i widoczność

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| LIST-01 | dane wspólne | admin otwiera listę | widzi wszystkie telefony, łącznie z kwarantanną (bez puli) i pulą zespołu B | W | E:widocznosc, G:device-list |
| LIST-02 | tester bez zespołu | lista | wyłącznie pula wspólna | W | E:widocznosc, J:server/device-visibility |
| LIST-03 | tester / viewer / lider zespołu A | lista | pula wspólna + pula A; nigdy B ani kwarantanna | W | E:widocznosc, G:device-list |
| LIST-04 | tester zespołu A | `GET /devices/<telefon B>` i każda trasa z `:serial` (control, keyevent, stream-ticket, shell, info) | 404, nie 403 | W | E:widocznosc, G:device-control-android, J:server/device-visibility |
| LIST-05 | lista otwarta przez testera i API | porównanie numerów na ekranie i w `GET /devices` | identyczne zbiory | W | E:interfejs |
| LIST-06 | tester | wyszukiwarka, filtr platformy, filtr wersji OS | tabela zawęża się; wynik nadal w zakresie widoczności | Ś | G:device-list, J:web/device-list |
| LIST-07 | telefon offline | zakładki statusu i przełącznik „show offline” | offline ukryte domyślnie, widoczne po przełączeniu | Ś | G:device-list |
| LIST-08 | admin, telefon offline | „Retire” → zakładka „Retired” → „Restore” | znika z listy, jest pod Retired z `retiredAt`, wraca po przywróceniu; nie liczy się do ostrzeżeń | Ś | G:device-list, J:server/devices, J:server/device-alerts |
| LIST-09 | admin, telefon online | próba wycofania | odmowa (tylko offline) | Ś | G:device-list, J:server/devices |
| LIST-10 | wycofany telefon wraca jako online | podłączenie kabla | znacznik wycofania czyści się sam | Ś | R |
| LIST-11 | tester | brak zakładki Retired i przycisków Retire | — | Ś | G:device-list, J:server/devices |
| LIST-12 | viewer | lista | widzi telefony z wyjaśnieniem „nie przejmujesz telefonów”, bez odnośników do ekranu sterowania | Ś | E:interfejs, G:device-list |
| LIST-13 | Android i iPhone na liście | kliknięcie wiersza | Android → `/devices/:serial`, iPhone → `/ios/:serial` | Ś | G:device-list |
| LIST-14 | ktoś trzyma telefon | kolega z zespołu patrzy na listę | status `busy` i kto trzyma | W | E:sciezki, G:device-control-android |
| LIST-15 | trwająca / nadchodząca rezerwacja | lista | znacznik rezerwacji, odróżnienie własnej od cudzej | Ś | J:server/bookings |
| LIST-16 | dwie przeglądarki | telefon przejęty/zwolniony w jednej | druga aktualizuje się na żywo (SSE `/events/devices`) bez odświeżania | Ś | R |
| LIST-17 | admin | zmiana nazwy/etykiety telefonu (✎) | zapis, widoczne u wszystkich | N | J:web/device-list |
| LIST-18 | świeżo podłączony telefon | podłączenie kabla do providera | pojawia się u admina bez puli (kwarantanna), u nikogo innego | W | E:widocznosc (atrapa), R |
| LIST-19 | przeniesienie telefonu między pulami (wspólna → A → B → kwarantanna) | po każdym ruchu lista każdej roli | dokładnie właściwe osoby widzą telefon; admin zawsze; telefon w jednej puli naraz | W | E:przeniesienia, E:sciezki |
| LIST-20 | osoba przeniesiona z zespołu A do B | lista bez ponownego logowania | traci A, zyskuje B, wspólna bez zmian | W | E:przeniesienia, E:sciezki |

## 3. Przejęcie i zwolnienie telefonu

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| SES-01 | tester, wolny telefon Android | 1) klik na liście 2) praca 3) „Release” → potwierdzenie | sesja 201, telefon `busy`; po zwolnieniu powrót do listy, telefon wolny, sesja ma czas trwania | W | E:interfejs, E:sciezki, G:device-control-android, J:server/devices |
| SES-02 | tester, wolny iPhone | jw. na `/ios/:serial` | jw. | W | G:device-control-ios, J:server/ios-session |
| SES-03 | telefon trzymany przez testera A | kolega próbuje przejąć | 409; ekran „Device is in use by another user” | W | E:interfejs, G:device-control-android |
| SES-04 | tester trzyma telefon | drugie przejęcie tym samym kontem (druga karta) | jedna aktywna sesja; po zwolnieniu żadnej | W | E:sciezki, J:server/session-selection |
| SES-05 | telefon trzymany przez A | `DELETE /control` przez kolegę | sesja A nienaruszona | W | E:sciezki, J:server/session-selection |
| SES-06 | telefon trzymany przez kogoś | admin zwalnia z listy (wymuszenie) | sesja kończy się; u właściciela podgląd się rozłącza | W | J:server/session-selection, R |
| SES-07 | viewer | `POST /control` (także z pustym ciałem i nagłówkiem JSON) | 403 wprost, nie 400 | W | E:uprawnienia, G:device-control-android |
| SES-08 | viewer → admin awansuje na testera | przejęcie bez ponownego logowania | działa od razu | Ś | E:sciezki |
| SES-09 | ekran sterowania | „Release” → „Cancel” w dialogu | sesja zostaje | Ś | G:device-control-android |
| SES-10 | ekran sterowania | wyjście przez pasek nawigacji | pytanie przed oddaniem telefonu | Ś | G:device-control-android |
| SES-11 | ekran sterowania | zamknięcie karty przeglądarki | telefon zwolniony (`keepalive`), bez wiszącego `busy` | W | R |
| SES-12 | zwolnienie | ocena 1–5 + komentarz w dialogu zwolnienia | opinia trafia do `/feedback`; niepowodzenie nie blokuje zwolnienia | N | J:web/feedback, G:admin-logs-settings (oba tylko widok admina; samo wysłanie opinii — —) |
| SES-13 | komenda bez sesji | `keyevent`/`input`/`shell` od kogoś, kto nie trzyma telefonu | 403 `session_required` | W | J:server/device-session-guard |
| SES-14 | sesja aktywna | dowolna czynność na telefonie | `lastActivityAt` rośnie; samo odpytywanie stanu i heartbeat nie przedłużają | W | E:sciezki, J:server/session-activity |
| SES-15 | sesja aktywna | admin przenosi telefon do puli, której pracujący nie widzi | sesja nie zostaje „na zawsze”: albo pracujący zwalnia, albo admin | W | E:przeniesienia |
| SES-16 | zwolnienie Android | po sesji z wgranym APK i zmienionymi ustawieniami dostępności | APK odinstalowany (poza `cleanup.keepInstalled`), dostępność przywrócona; wynik w dzienniku | W | J:server/cleanup, J:server/accessibility-restore, J:provider/cleanup-apps, R |
| SES-17 | zwolnienie iOS | po sesji ze zmianą VoiceOver i instalacją .ipa | VoiceOver przywrócony, aplikacje spoza migawki odinstalowane, runner WDA chroniony | W | J:server/ios-session, R |
| SES-18 | provider nie odpowiada | przejęcie i zwolnienie | przejęcie i zwolnienie przechodzą (sprzątanie/logcat nie blokują) | W | J:server/artifacts, J:server/cleanup |
| SES-19 | telefon offline | próba przejęcia | odmowa | Ś | J:server/devices |
| SES-20 | konto trzyma telefon | admin usuwa to konto | odmowa (najpierw zwolnienie) | Ś | J:server/user-delete |

## 4. Podgląd na żywo i sterowanie

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| LIVE-01 | Android, localhost | przejęcie | podgląd „Streaming” < 5 s (scrcpy → WebSocket do providera → WebCodecs) | W | G:hardware, R |
| LIVE-02 | LIVE-01 | dotknięcie, przewinięcie, długie przytrzymanie, klawiatura fizyczna | telefon reaguje; Tab przy fokusie na ramce idzie do telefonu, Shift+Tab wychodzi | W | J:web/device-control, R |
| LIVE-03 | inna maszyna w sieci, HTTPS (`docs/pl/https.md`) | przejęcie | podgląd działa; po http poza localhostem czytelny komunikat o braku WebCodecs | W | J:web/decoder-reason, R |
| LIVE-04 | bilet strumienia | dwukrotne użycie tego samego biletu / po 60 s | drugie użycie i przeterminowany bilet odrzucone | W | — (brak testu biletu), R |
| LIVE-05 | ekran sterowania | „Separate window” | podgląd sam w nowym oknie z modelem w tytule; zamknięcie okna nie zwalnia telefonu | Ś | J:web/device-screen, R |
| LIVE-06 | Android | „Sound: on” | dźwięk telefonu w przeglądarce | Ś | J:web/audio-schedule, R |
| LIVE-07 | iPhone | przejęcie | podgląd MJPEG; tap, swipe, długie przytrzymanie, tekst przez kanał WDA | W | G:hardware, J:ios/wda-command, R |
| LIVE-08 | ekran sterowania | symulacja prezentacji (kolor/daltonizm) | podgląd zmieniony, zrzuty i nagrania z farmy nietknięte | N | J:web/screen-presentation, J:provider/screen-presentation |

## 5. Ekran Androida — zakładki (`DeviceControl.tsx`)

Atrapy w `G:device-control-android` sprawdzają, że każda zakładka się renderuje
(dla admina, lidera i testera) i nie wywala strony; nie wykonują akcji.

| ID | zakładka | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| AND-01 | Narzędzia | Home/Back/Recents, głośność, zasilanie | odpowiednie `keyevent`, wpis w dzienniku akcji | W | J:web/device-control, R |
| AND-02 | Narzędzia | wpisanie tekstu, otwarcie URL, schowek (odczyt/zapis) | tekst na telefonie, URL w przeglądarce, schowek w obie strony | Ś | J:web/device-control, R |
| AND-03 | Narzędzia | zrzut ekranu; nagrywanie start/stop | plik PNG; MP4 ≤ `recording.maxMinutes` | Ś | J:provider/screen-record, R |
| AND-04 | Narzędzia | obrót, wygaszenie ekranu, panele (powiadomienia/szybkie ustawienia) | telefon wykonuje | Ś | R |
| AND-05 | Narzędzia | **Restart → System** | nakładka „Rebooting…”, sesja NIE kończy się, podgląd wraca (nowy port) | W | J:web/device-control, R |
| AND-06 | Narzędzia | Restart → Recovery | ostrzeżenie przed wysłaniem, tryb przekazany | Ś | J:web/device-control |
| AND-07 | Urządzenie | otwarcie zakładki | bateria, pamięć, sieć, SIM; przy błędzie providera czytelny stan błędu | Ś | G:device-control-android (stan błędu), J:web/device-health, R |
| AND-08 | Urządzenie | przełączenie Wi-Fi / Bluetooth; admin edytuje etykietę | zmiana na telefonie; etykieta zapisana | Ś | R |
| AND-09 | Pliki | przeglądanie, wejście do katalogu, pobranie, wgranie, usunięcie | operacje działają; błąd providera ≠ „Empty directory” | Ś | J:web/device-control, R |
| AND-10 | Aplikacje | lista, uruchomienie, odinstalowanie; przypięte (`apps.pinned`) na górze | działa; przypięte pierwsze | Ś | J:web/device-control, R |
| AND-11 | Aplikacje | instalacja APK: przeciągnij-upuść i z zakładki | zainstalowane; błąd w dialogu aplikacji, nie natywny `alert` | W | J:web/device-control, R |
| AND-12 | Dostępność | TalkBack, rozmiar czcionki, kontrast, daltonizm, czas długiego przytrzymania | zmiana na telefonie; po zwolnieniu wraca do stanu sprzed sesji | Ś | J:server/accessibility-restore, J:provider/accessibility, R |
| AND-13 | Dostępność | provider nie odczytał ustawień | komunikat i „ponów”, nie wieczne „Loading…” | Ś | G:device-control-android |
| AND-14 | Audyt | uruchomienie audytu; „Check at 200% font” | wyniki w języku interfejsu; czcionka przywrócona po sprawdzeniu | Ś | J:web/a11y-audit, J:provider/a11y-audit, R |
| AND-15 | Powłoka | polecenie `getprop ro.product.model` | wynik; wpis w dzienniku zdarzeń | W | J:web/device-control, R |
| AND-16 | Logcat | pobranie / odczyt na żywo | linie logu; błąd ładowania czytelny | Ś | J:web/device-control, R |
| AND-17 | Zdalne debugowanie | patrz §8 | | | |
| AND-18 | SMS | `sms.reader.enabled` = true, telefon z SIM | zakładka widoczna; ostatnie SMS-y (kody) | Ś | J:provider/sim, J:web/sim-badge, R |
| AND-19 | viewer na ekranie Androida | wejście na `/devices/:serial` | dane telefonu i wyjaśnienie „tylko podgląd”, jedna zakładka „Device”, brak panelu Narzędzia, żadnej sesji | Ś | G:device-control-android |
| AND-20 | język PL | każda zakładka | brak twardego angielskiego | N | G:i18n |

## 6. Ekran iOS — zakładki (`IosControl.tsx`)

| ID | zakładka | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| IOS-01 | Narzędzia | Home, głośność, blokada, obrót, Control Center/Notifications, URL, tekst | telefon wykonuje; odmowa obrotu daje wskazówkę bez utraty sesji | W | J:web/ios-control, J:ios/wda-command, R |
| IOS-02 | Narzędzia | zrzut, nagranie start/stop | plik | Ś | R |
| IOS-03 | Inspector | „Refresh tree” na zajętym ekranie | drzewo UI w ≤ ~30 s; po przekroczeniu `source_timeout`, nie „Action failed” | Ś | G:hardware, J:ios/wda-readiness, R |
| IOS-04 | Urządzenie | otwarcie | dane telefonu; częściowy odczyt pokazuje dane + ostrzeżenie; timeout pozwala ponowić | Ś | J:web/ios-control, J:ios/device-info |
| IOS-05 | Aplikacje | lista, uruchomienie, odinstalowanie, instalacja .ipa | działa; aplikacje chronione (runner WDA) nie do odinstalowania | W | J:ios/protected-apps, R |
| IOS-06 | Logi | syslog Start/Stop | linie płyną i się zatrzymują | N | R |
| IOS-07 | Dostępność | odczyt i przełączenie VoiceOver; dźwięk | stan odczytany, przełączenie działa, po sesji wraca | Ś | G:hardware, J:web/ios-accessibility, J:server/ios-session, R |
| IOS-08 | viewer | `/ios/:serial` | komunikat o braku uprawnień, żadnej sesji | Ś | G:device-control-ios |
| IOS-09 | numer Androida na trasie iOS | `/ios/<serial Androida>` | „not found” | N | G:device-control-ios |
| IOS-10 | otwarcie ekranu | szybkie wyjście w trakcie `acquire`; StrictMode | spóźniona sesja zwolniona, brak podwójnego zajęcia | W | J:web/ios-control |
| IOS-11 | świeży iPhone bez WDA | podłączenie | WDA instaluje się sam (zero-touch, wymaga `WDA_TEAM`) | Ś | R |

## 7. Rezerwacje (`/bookings`)

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| BOOK-01 | tester | 1) formularz: telefon, początek, koniec 2) „Book” 3) lista i kalendarz 4) „Cancel” | rezerwacja widoczna w liście i kratce; po odwołaniu znika | W | G:bookings, J:server/bookings, J:web/bookings |
| BOOK-02 | istniejąca rezerwacja A | druga osoba na nakładający się termin | odmowa z informacją, czyja rezerwacja; po angielsku w EN | W | E:sciezki, G:bookings, J:server/bookings |
| BOOK-03 | rezerwacja do 10:00 | kolejna od 10:00 | przyjęta (okna przylegające) | Ś | J:server/bookings |
| BOOK-04 | — | termin w przeszłości / koniec przed początkiem / dłużej niż limit | odmowa z czytelnym powodem | Ś | G:bookings, J:server/bookings |
| BOOK-05 | rezerwacja innej osoby | „Show only mine” | cudza znika z listy | N | G:bookings |
| BOOK-06 | rezerwacja innej osoby | tester próbuje odwołać / admin odwołuje | tester — odmowa; admin — odwołane | Ś | G:bookings, J:server/bookings |
| BOOK-07 | viewer | `/bookings` | formularz nie jest oferowany; API odmawia | Ś | G:bookings |
| BOOK-08 | tester zespołu A | rezerwacja telefonu zespołu B (API) | 403/404 — nie da się zarezerwować niewidocznego | W | E:widocznosc |
| BOOK-09 | trwająca cudza rezerwacja | próba przejęcia telefonu | odmowa; ekran mówi, kto i do kiedy | W | G:bookings, J:server/bookings |
| BOOK-10 | trwająca własna rezerwacja | przejęcie | działa | W | J:server/bookings |
| BOOK-11 | ktoś trzyma telefon doraźnie, za chwilę cudza rezerwacja | przejęcie tuż przed | ostrzeżenie „will be released on {time} — booked by {name}” | W | J:server/bookings, R |
| BOOK-12 | **przejęcie na starcie rezerwacji**: X trzyma telefon, rezerwacja Y zaczyna się | czekanie na start okna | harmonogram odbiera telefon X (podgląd X rozłączony), telefon dla Y; samemu rezerwującemu nie odbiera | W | J:server/bookings (harmonogram), R |
| BOOK-13 | rezerwacja się kończy | koniec okna | sesja zakończona, telefon zwolniony; przespane okno → `expired` | W | J:server/bookings |
| BOOK-14 | seria: codziennie / dni robocze | „Repeat” w formularzu | wystąpienie na każdy dzień (bez weekendów dla dni roboczych), jako zwykłe rezerwacje | Ś | J:server/bookings, J:web/booking-calendar |
| BOOK-15 | seria z kolidującymi terminami | utworzenie | kolidujące pominięte z komunikatem „{count} dates were skipped”; gdy wszystkie — odmowa | Ś | J:server/bookings |
| BOOK-16 | seria w toku | „Cancel series” | przyszłe odwołane, trwające/przeszłe nietknięte; cudzej serii nie da się odwołać | Ś | J:server/bookings |
| BOOK-17 | kalendarz | przewijanie tygodni, nakładające się bloki | układ kratki czytelny | N | J:web/calendar-layout, J:web/booking-calendar |

## 8. Zdalne ADB i klucze

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| ADB-01 | tester | `/settings/adb-keys` → wklejenie `~/.android/adbkey.pub` | klucz z odciskiem; nazwa z komentarza klucza | Ś | G:tokens-adb-keys, J:server/adb-keys, J:web/adb-keys |
| ADB-02 | — | tekst niebędący kluczem; krótki ciąg base64 | 400 z czytelnym komunikatem, nie 500 | Ś | G:tokens-adb-keys, J:server/adb-keys |
| ADB-03 | klucz dodany | ten sam klucz drugi raz / klucz innej osoby | odmowa (po angielsku w EN) | Ś | G:tokens-adb-keys, J:server/adb-keys |
| ADB-04 | — | lista i usunięcie | widać wyłącznie własne klucze; cudzego nie da się usunąć | W | G:tokens-adb-keys, J:server/adb-keys |
| ADB-05 | brak klucza | „Enable” w zakładce zdalnego debugowania | odmowa z odesłaniem do kluczy | Ś | J:server/adb-keys |
| ADB-06 | klucz dodany, sesja aktywna | 1) „Enable” 2) `adb connect <host>:<port 28100+>` z laptopa 3) `adb shell` | połączenie działa tylko z zarejestrowanym kluczem; status widoczny | W | J:provider/remote-debug-activity, R |
| ADB-07 | ADB-06 | „Disable” / zwolnienie / wygaśnięcie sesji | port zamknięty, `adb` z laptopa rozłączony | W | R |
| ADB-08 | sesja aktywna | przekierowanie portów `forward`/`reverse` dodanie i usunięcie | lista aktualna, porty działają | Ś | R |

## 9. Artefakty (`/artifacts`)

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| ART-01 | `artifacts.logcat.enabled` (domyślnie) | sesja → zwolnienie → `/artifacts` | wpis logcat z liczbą linii i rozmiarem; pusty log nie jest zapisywany | Ś | J:server/artifacts, J:provider/logcat-capture, R |
| ART-02 | artefakty kilku osób | tester otwiera listę | wyłącznie własne | W | G:artifacts, J:server/artifacts |
| ART-03 | — | admin: wyszukiwarka, filtr osoby, grupowanie | widzi wszystkich; filtry działają | Ś | G:artifacts |
| ART-04 | artefakt innej osoby | `GET /artifacts/:id/download` jako tester | 404 | W | E:widocznosc (gdy na farmie jest artefakt), J:server/artifacts |
| ART-05 | własny artefakt | „Download” | plik pobrany | Ś | J:server/artifacts, R |
| ART-06 | plik zniknął z providera | „Download” | 410 i jasny komunikat | Ś | G:artifacts, J:server/artifacts |
| ART-07 | aplikacja crashuje w sesji (`artifacts.crash.enabled`) | „Crashes this session” | wpis crasha ze stosem; pusto → „No crash records.” | Ś | J:provider/crash-detect, R |
| ART-08 | `artifacts.actions.enabled` = true | sesja z dotknięciami i tekstem → artefakt `actions` | dziennik akcji z nazwą trafionego elementu | Ś | J:provider/recording, R |
| ART-09 | ART-08 + `artifacts.actions.redactPasswords` | wpisanie hasła w pole hasła | tekst zamaskowany (poza klawiaturami PIN) | W | J:provider/recording, R |
| ART-10 | logcat wyłączony w ustawieniach | sesja | żaden logcat nie powstaje | N | J:server/artifacts |
| ART-11 | `artifacts.retentionDays` | artefakt starszy niż retencja | usunięty przez sprzątanie | N | — |

## 10. Pulpit i ostrzeżenia (`/dashboard`)

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| DASH-01 | admin | pulpit | liczniki, panele floty, ranking osób | Ś | G:dashboard, J:server/analytics |
| DASH-02 | tester | pulpit | liczby tak, rankingu osób nie (`/analytics/top-users` 403) | W | E:interfejs, E:uprawnienia, G:dashboard |
| DASH-03 | tester | liczniki i „Top devices” | tylko telefony z zakresu testera | W | E:widocznosc, G:dashboard |
| DASH-04 | ostrzeżenia o telefonach spoza zakresu | „Needs attention” u testera | brak cudzych numerów i kwarantanny | W | E:widocznosc, G:dashboard, J:server/device-alerts |
| DASH-05 | — | przełącznik zakresu czasu | panele sesji przeliczone i przepisane | N | G:dashboard |
| DASH-06 | iPhone na farmie | „By OS version”, „Top devices” | iOS nie podpisany jako „Android” | N | G:dashboard |
| DASH-07 | telefon milczy > `alerts.offlineMinutes` | czekanie | ostrzeżenie „offline”, jedno (nie co minutę); zamyka się samo po powrocie | Ś | J:server/device-alerts |
| DASH-08 | bateria < progu bez ładowania / temperatura > progu / sesja > `alerts.sessionHours` | — | odpowiednie ostrzeżenie; w ładowarce bez ostrzeżenia o baterii | Ś | J:server/device-alerts |
| DASH-09 | `alerts.enabled` = false | — | żadnych nowych ostrzeżeń | N | J:server/device-alerts |
| DASH-10 | jeden panel dostaje 403/błąd | pulpit | reszta paneli działa | Ś | J:web/dashboard-login |
| DASH-11 | dwa providery (Android, iOS) | panel providerów | każdy z wersją; brak „sierot” po restarcie | Ś | R |

## 11. Administracja

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| ADM-01 | admin | `/admin/users`: nowe konto → zmiana roli i zespołu → dezaktywacja/aktywacja → kod resetu → ustawienie hasła → usunięcie | każdy krok skuteczny i widoczny na liście; konto z ustawionym hasłem musi je zmienić | W | G:admin, J:server/admin-routes, J:server/user-password, J:server/user-delete |
| ADM-02 | admin | zmiana zespołu/roli konta | skutek od następnego żądania tej osoby, bez ponownego logowania | W | E:sciezki, E:przeniesienia |
| ADM-03 | admin | usunięcie własnego konta | odmowa | Ś | J:server/user-delete |
| ADM-04 | admin i super-admin | admin próbuje: hasło/kod resetu/dezaktywacja/degradacja/usunięcie super-admina, nadanie roli super-admin | wszystko odrzucone; super-admin może | W | J:server/super-admin |
| ADM-05 | tester, lider | wpisanie `/admin/users` (i teams, pools, audit, feedback) w pasek adresu | brak formularzy zarządzania (strażnik trasy), API 403 | W | G:admin, E:interfejs (zakładki) |
| ADM-06 | lider | `GET /users` | lista bez hashy haseł i tokenów | W | E:widocznosc, E:uprawnienia |
| ADM-07 | admin | `/admin/teams`: utworzenie, edycja, usunięcie | działa | Ś | G:admin, J:web/admin-teams |
| ADM-08 | admin | `/admin/pools`: pula zespołu → przypisanie telefonu → usunięcie z puli → zmiana na wspólną → usunięcie puli | telefon zmienia zakres zgodnie z LIST-19 | W | G:admin, E:przeniesienia, E:sciezki |
| ADM-09 | admin | `/settings/farm`: każda sekcja; zmiana → zapis → przeładowanie → przywrócenie | wartość przeżywa przeładowanie; klucz spoza rejestru odrzucony | W | G:admin-logs-settings, J:server/settings, J:web/farm-settings |
| ADM-10 | tester | `/settings/farm` | tylko do odczytu; `PATCH /settings` 403 | Ś | G:admin-logs-settings, E:uprawnienia |
| ADM-11 | admin ukrywa zakładkę (`nav.hidden`) | tester odświeża | zakładka znika z paska; API nadal działa (to porządek, nie kontrola dostępu) | N | E:sciezki (API), J:web/nav-items |
| ADM-12 | admin zamyka rejestrację po wdrożeniu zespołu | `auth.signup.enabled` = false | patrz AUTH-10 | W | J:server/signup |
| ADM-13 | admin | `cleanup.keepInstalled` / `keepRunning`, `apps.pinned`, `apps.openUrlDefault` | sprzątanie i zakładka Aplikacje respektują listy | Ś | J:server/cleanup, J:server/ios-session, J:web/device-control |
| ADM-14 | admin | `/audit`: filtr osoby, typu zdarzenia, zakresu dat, numeru telefonu; „Show technical requests” | właściwe wiersze; etykiety zdarzeń przetłumaczone | Ś | G:admin-logs-settings, J:server/audit, J:web/audit-log |
| ADM-15 | tester | `GET /audit` | 403 | W | E:uprawnienia |
| ADM-16 | opinia z SES-12 | `/feedback`: filtr, „reviewed” i z powrotem | stan zmienia się w obie strony | N | G:admin-logs-settings, J:web/feedback |
| ADM-17 | admin | rozwinięcie roli w „Roles reference” | opis uprawnień zgodny z `ROLE_PERMISSIONS` | N | G:admin, J:web/roles-reference |

## 12. Tokeny API i automaty

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| TOK-01 | tester | `/settings/tokens` → tytuł → „Create” | sekret pokazany raz (z prefiksem), na liście już nie; w bazie tylko skrót | W | G:tokens-adb-keys, J:server/tokens, J:web/api-tokens |
| TOK-02 | TOK-01 | `curl -H "Authorization: Bearer …" /api/v1/devices` | lista jak dla konta; `lastUsedAt` zaktualizowane | W | E:uprawnienia, G:tokens-adb-keys, J:server/tokens |
| TOK-03 | token testera | `/audit`, `POST /user/tokens`, lista i odwołanie tokenów tokenem | odmowa — token nie zarządza tokenami ani nie wychodzi poza właściciela | W | E:uprawnienia, J:server/tokens |
| TOK-04 | token wydany w zespole A | właściciel przeniesiony do B | token widzi B, nie A | W | E:przeniesienia |
| TOK-05 | — | „Revoke” | token przestaje działać natychmiast | W | G:tokens-adb-keys, J:server/tokens |
| TOK-06 | — | token po terminie / konto zdezaktywowane | odmowa | W | J:server/tokens |
| TOK-07 | automat CI | przejęcie → komendy → zwolnienie samym tokenem | cykl jak w SES-01; `POST` z nagłówkiem JSON bez ciała nie kończy się 400 | Ś | E:uprawnienia (przejęcie viewerem), — (pełny cykl tokenem) |
| TOK-08 | viewer | `/settings/tokens` | dostępny (token = te same uprawnienia co konto) | N | G:tokens-adb-keys |

## 13. Język, motyw, układ

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| UI-01 | EN | każdy ekran admina, testera, viewera | brak polskich tekstów interfejsu; komunikaty błędów serwera tłumaczone | Ś | G:i18n, G:bookings, G:admin, J:web/server-errors |
| UI-02 | — | przełączenie na PL → przeładowanie → powrót na EN | powłoka i listy przetłumaczone, wybór przeżywa przeładowanie | Ś | G:layout, G:i18n |
| UI-03 | PL | ekrany sterowania Android/iOS | brak twardego angielskiego | N | G:i18n |
| UI-04 | — | motyw ciemny → przeładowanie → jasny; „System” | klasa na dokumencie, trwałe; System podąża za OS | N | G:layout, J:web/motyw |
| UI-05 | admin | szerokość 1024/1280/1440/1600/1920 px | żadna zakładka nie ucięta; nadmiarowe pod „More ▾”, aktywna oznaczona | Ś | G:layout |
| UI-06 | każda rola | pasek nawigacji | admin wszystkie zakładki, inni bez admińskich; nieznana ścieżka → lista | Ś | G:layout, E:interfejs, J:web/nav-items |
| UI-07 | telefon/tablet (wąski ekran) | lista i ekran sterowania | używalne, bez poziomego przewijania strony | N | — |
| UI-08 | klawiatura | nawigacja Tabem po liście, formularzach, dialogach | wszystko osiągalne, fokus widoczny | N | — (obserwacja z planu: rozwijanie puli to klikalny `div`) |

## 14. Awarie i sytuacje brzegowe

| ID | warunki wstępne | kroki | oczekiwany wynik | Pr | automatyzacja |
|---|---|---|---|---|---|
| FAIL-01 | sesja aktywna | **odłączenie USB** | nakładka „Device disconnected”, po 15 s powrót do listy, telefon zwolniony; po podłączeniu online | W | J:server/polaczenia, J:server/device-state-recovery, R |
| FAIL-02 | sesja aktywna | utrata adb (wyłączone debugowanie, zawieszony transport) | „Connection lost”, odliczanie 60 s, próba odzyskania w dzienniku | W | J:provider/reconnect, J:server/polaczenia, R |
| FAIL-03 | sesja aktywna | restart telefonu z UI (AND-05) i z przycisku na telefonie | sesja trwa / kończy się przewidywalnie, podgląd wraca | W | J:web/device-control, R |
| FAIL-04 | iPhone w sesji | odłączenie USB | dziś: wygląda jak „offline” (provider iOS nie publikuje `removed` — plan testów §6/7) | Ś | R |
| FAIL-05 | sesja bez aktywności | czekanie do 2 min przed `SESSION_TIMEOUT_MINS` | okno „Session about to expire” z odliczaniem; „Stay” przedłuża | W | R |
| FAIL-06 | FAIL-05 bez reakcji | czekanie do końca | sesja wygasa, telefon sprzątnięty i zwolniony, **strumień sterowania zamknięty** (WS 4001); na liście „The session for … has ended” | W | J:server/session-activity, R |
| FAIL-07 | sesja w oknie A | przejęcie tym samym telefonem w oknie/karcie B | okno A: „The device was taken over elsewhere”, sterowanie z A nie działa; okno podglądu: „This session was closed…” | W | J:web/device-screen (częściowo), R |
| FAIL-08 | sesja aktywna | zwolnienie (każdą drogą) przy otwartym oknie „Separate window” | osobne okno traci sterowanie (inaczej sterowałoby oddanym telefonem) | W | J:server/devices (`zwolnienie rozłącza widzów`), R |
| FAIL-09 | provider zatrzymany | przejęcie, zwolnienie, zakładki | przejęcie/zwolnienie działają, zakładki pokazują błąd zamiast pustki; telefon po 15 s bez heartbeatu offline | W | J:server/artifacts, J:server/cleanup, G:device-control-android (stany błędu na atrapach) |
| FAIL-10 | restart serwera | `farm.sh restart server` w trakcie sesji | stan telefonów odtworzony z migawek Redisa; świeższe ogłoszenie nie nadpisane starszą migawką | W | J:server/device-state-recovery, R |
| FAIL-11 | Redis albo Postgres niedostępny | `/healthz`, `/readyz` | stan `degraded`/błąd czytelny; nadzorca farmy podnosi usługę | Ś | J:server/health |
| FAIL-12 | zwolnienie nie powiodło się | „Release” przy awarii | „Could not release {serial} — it stays busy…”; telefon wraca po timeoucie bezczynności | Ś | — |
| FAIL-13 | sesja > 8 h (`alerts.sessionHours`) | — | ostrzeżenie `session_stuck` u admina | Ś | J:server/device-alerts |
| FAIL-14 | dwie instancje provider-ios | start drugiej | brak przejmowania routingu iPhone'a przez starą instancję (plan testów §6/2–3) | Ś | R |
| FAIL-15 | telefon trzymany, admin zmienia jego pulę | patrz SES-15 | | W | E:przeniesienia |

---

## Luki: scenariusze wysokiego priorytetu bez automatyzacji E2E

„Bez automatyzacji” = nie ma ich ani w `packages/e2e`, ani w `packages/gui-tests`
(najwyżej test jednostkowy i/lub ręczny). Kolejność wg ryzyka: najpierw to, co
może zostawić cudzy telefon w niepowołanych rękach albo zablokować farmę,
potem utrata pracy, potem reszta.

| # | scenariusz | dlaczego groźne | dziś | co by pomogło |
|---|---|---|---|---|
| 1 | **FAIL-06 / FAIL-08** — wygaśnięcie lub zwolnienie zamyka strumień sterowania (WS 4001) | otwarte okno sterowałoby oddanym telefonem, w tym cudzą sesją | J (provider wołany), R | GUI na sprzęcie (`@hardware`): zwolnij w API, sprawdź, że okno podglądu traci sterowanie |
| 2 | **BOOK-12** — przejęcie telefonu na starcie rezerwacji | rezerwacja bez skutku albo odebranie telefonu nie temu, komu trzeba | J (harmonogram) | `packages/e2e`: rezerwacja startująca za ~1 min na atrapie, przejęcie przez kogoś innego, odpytywanie aż sesja przejdzie na rezerwującego |
| 3 | **SES-11** — zamknięcie karty zwalnia telefon | wiszące `busy`, telefon zablokowany do timeoutu | R | GUI: przejęcie, `page.close()`, sprawdzenie API |
| 4 | **SES-06** — wymuszone zwolnienie przez admina z listy | jedyna awaryjna droga odblokowania telefonu | J, R | GUI na atrapie: admin zwalnia sesję testera z listy |
| 5 | **FAIL-07** — przejęcie w drugim oknie | dwa okna sterujące jednym telefonem | J (częściowo), R | GUI: dwa konteksty tego samego konta |
| 6 | **ADB-06/07** — zdalne ADB: włączenie, `adb connect`, port zamknięty po sesji | otwarty port ADB po sesji = pełny dostęp do telefonu z sieci | J, R | `@hardware` + `adb connect` z maszyny testowej |
| 7 | **FAIL-05/06** — ostrzeżenie o bezczynności, „Stay”, automatyczne zwolnienie | utrata pracy albo telefon trzymany w nieskończoność | J (serwer), R | GUI z krótkim `SESSION_TIMEOUT_MINS` na farmie testowej |
| 8 | **SES-16/17** — sprzątanie po sesji (APK, dostępność, VoiceOver) | następna osoba dostaje cudze aplikacje i ustawienia | J, R | `@hardware` |
| 9 | **FAIL-01/02/03** — odłączenie USB, utrata adb, restart | telefon „busy” bez właściciela, sesja zgubiona | J, R | tylko ręcznie/sprzętowo; ewentualnie wstrzyknięcie zdarzeń `mdf:device:transition` do Redisa dla atrapy |
| 10 | **AUTH-09/10** — rejestracja otwarta/zamknięta na żywej farmie | otwarta rejestracja to dostęp do pul wspólnych dla każdego w sieci (domyślnie włączona!) | J | `packages/e2e`: signup przy otwartej i zamkniętej rejestracji, z przywróceniem ustawienia |
| 11 | **ADM-04** — ochrona super-admina | przejęcie konta o pełnych uprawnieniach | J (`server/tests/super-admin.test.ts`, luka naprawiona 2026-11-07) | `packages/e2e`: konto super-admin + macierz akcji admina przez prawdziwe HTTP |
| 12 | **AUTH-17** — reset hasła kodem (cała droga w UI) | ktoś bez dostępu do konta zostaje zablokowany albo kod działa dwa razy | J | GUI: admin generuje kod, użytkownik resetuje |
| 13 | **AUTH-22/23** — odświeżanie tokenu i wygaśnięcie sesji logowania | wylogowanie w środku pracy na telefonie | — | GUI z krótkim `JWT_ACCESS_TOKEN_EXPIRY` na farmie testowej |
| 14 | **LIVE-01/03** — podgląd na żywo przez HTTPS z innej maszyny | farma bez podglądu jest bezużyteczna dla ludzi spoza Maca | `@hardware` (localhost), R | `@hardware` z `GUI_BASE_URL=https://<ip>` |
| 15 | **ART-09** — redakcja haseł w dzienniku akcji | hasła w artefaktach widocznych dla właściciela sesji i admina | J, R | `@hardware` |
| 16 | **TOK-07** — pełny cykl automatu tokenem (przejęcie → komendy → zwolnienie) | CI zostawia zajęte telefony | E (częściowo) | `packages/e2e`: cykl tokenem na atrapie |
| 17 | **LIVE-04** — bilet strumienia jednorazowy i ważny 60 s | wyciek biletu = podgląd cudzego ekranu | — | test serwera na `stream-ticket.service` (GETDEL) + `packages/e2e`: drugie użycie biletu atrapy |
| 18 | **BOOK-14–16** — serie rezerwacji na żywej farmie | podwójne rezerwacje, nieodwołane przyszłe terminy | J | `packages/e2e` |

## Uwagi z uruchomienia `packages/e2e` (2026-11-07)

- Po przejściu na własne konta (`e2e-<run>-admin` przez `registerUser`) pełny
  przebieg jest zielony: 5 plików, 138 testów. Jedyna poprawka w scenariuszach
  poza logowaniem: `interfejs.test.ts` szukał pola `input[type="email"]`,
  a formularz logowania od czasu logowania nazwą ma `type="text"`
  (`#login-email`) — był to błąd testu, nie aplikacji.
- Kilka scenariuszy przechodzi „pusto”, gdy brakuje danych: `widocznosc`
  (artefakt cudzej sesji — wychodzi, gdy na farmie nie ma żadnego artefaktu),
  `widocznosc`/analityka i `/users` (wychodzą przy 403). Warto zastąpić je
  danymi zakładanymi przez fixture, jak robi to `packages/gui-tests`.
- `uprawnienia.test.ts` zapisuje ustawienie farmy `alerts.enabled`; teraz
  przywraca poprzednią wartość po przebiegu. `sciezki.test.ts` robi to samo
  z `nav.hidden`. Oba piszą do **prawdziwych** ustawień farmy — nie uruchamiać
  w trakcie, gdy admin zmienia ustawienia.
- Do oceny przez właściciela (nie błąd potwierdzony testem): samodzielna
  rejestracja przyjmuje hasło od 8 znaków bez polityki „oczywistych haseł”
  (`signupSchema`, `minLength: 8`; pilnuje tego `signup.test.ts`), podczas gdy
  zmiana hasła, reset i konta zakładane przez admina wymagają ≥ 12 znaków
  i polityki. Przy domyślnie otwartej rejestracji to najsłabsze hasła na farmie.
