# Rejestr zmian

Co przybyło w każdej wersji — pisane pod kogoś, kto aktualizuje farmę i chce
wiedzieć, czego się spodziewać. Szczegóły techniczne i powody decyzji są
w opisach commitów; tutaj liczy się to, co widać w działaniu.

Format: najnowsze na górze. Wersja jest jedna dla całej farmy, bo wszystkie
części wdrażają się razem.

## v0.5.5 — 2026-11-07

- iPhone: „Otwórz adres” z linkiem do aplikacji, której na telefonie nie ma,
  mówi „żadna aplikacja na telefonie nie otworzy tego adresu”, tak jak na
  Androidzie. Dotąd pokazywał surowy błąd systemowy iOS.

## v0.5.4 — 2026-11-07

Poprawka do v0.5.3, znaleziona przy sprawdzaniu jej na telefonie.

- „Zrzut drzewa UI” i audyt dostępności zaraz po wzięciu telefonu (gdy dziennik
  akcji dopiero się uruchamia) nie zwracają już błędu i nie wyłączają
  dziennikowi czytnika nazw elementów. Dziennik zapisywał wtedy akcje bez nazw
  tego, co kliknięto.

## v0.5.3 — 2026-11-07

**Bezpieczeństwo**

- Wewnętrzne API providerów (28003 Android, 27905 iOS) odpowiadało każdemu
  w sieci, bez logowania: dało się przez nie wykonać polecenie na telefonie,
  zainstalować aplikację, odczytać SMS-y i schowek, z pominięciem kont i
  uprawnień farmy. Teraz odpowiada tylko tej maszynie (serwerowi). Obraz
  telefonów działa jak dotąd — ma osobne porty i jednorazowe bilety.
- **Po aktualizacji:** serwer i providery muszą stać na tej samej maszynie
  (tak działa każda dzisiejsza farma). Provider iOS na osobnym Macu nie jest
  już obsługiwany.

**Powiadomienia**

- Powiadomienie nie znika, gdy najedziesz na nie myszą albo przejdziesz do
  niego klawiaturą — można spokojnie doczytać przyczynę błędu.
- Ten sam błąd kliknięty kilka razy to jedno powiadomienie z licznikiem (×3).
- Czytnik ekranu ogłasza także pierwsze powiadomienie po wczytaniu strony.
- Na telefonie powiadomienia zajmują całą szerokość, nad paskiem systemowym.

**Dostępność**

- „Zrzut drzewa UI” działa przy włączonym dzienniku akcji. Wcześniej zwracał
  pusty ekran albo ekran z poprzedniego zrzutu, bo Android pozwala na jedno
  połączenie z drzewem naraz, a trzymał je dziennik. Audyt dostępności czyta
  drzewo tą samą drogą, a gdy telefon go nie odda, mówi to wprost, zamiast
  pokazywać „0 problemów”.

**Wydania**

- Każda wersja ma opis zmian w tagu (`git show v0.5.3`) i na stronie Releases
  na GitHubie. `ops/release.sh` nie wyda wersji, dopóki wpis w CHANGELOG.md
  nie jest napisany (docs/wersjonowanie.md).

## v0.5.2 — 2026-11-07

Poprawki ustawień farmy, otwierania adresu na telefonie i komunikatów błędów.

**Bezpieczeństwo**

- „Otwórz adres w przeglądarce” na Androidzie: adres trafiał do powłoki telefonu
  bez cytowania — apostrof w adresie psuł polecenie, a spreparowany adres mógł
  wykonać dowolne polecenie na telefonie. Teraz adres jest zawsze jednym argumentem.
- Adresy `javascript:`, `file:` i `data:` są odrzucane (interfejs i serwer).

**Otwieranie adresu**

- `example.com` dostaje `https://` automatycznie (także na iOS, gdzie przeglądarka
  odrzucała go własnym dymkiem), a linki do aplikacji (`myapp://…`, `market://…`)
  zostają bez zmian. Zły adres — komunikat pod polem.
- Gdy na telefonie żadna aplikacja nie otworzy adresu, widać to wprost.

**Komunikaty**

- Systemowe okienka `alert()` zastąpione powiadomieniami w wyglądzie aplikacji,
  z przyczyną błędu od serwera, zamiast ogólnego „nie udało się”.
- Błąd wczytania telefonu pokazuje przyczynę; „nie znaleziono” tylko dla 404.
- Komunikat (ogłoszenie) pojawia się od razu po zapisie ustawień.

**Ustawienia farmy**

- Nowe przełączniki: czytnik SMS i zbieranie wywrotek (dotąd tylko przez API).
- Zapis wysyła tylko zmienione ustawienia — nie nadpisuje zmian innego admina;
  powrót do wartości domyślnej nie zostawia zapisanej kopii.
- Odrzucony zapis mówi, którego pola dotyczy.
- Wyłączenie ostrzeżeń zamyka te już otwarte (lista nie zamarza na pulpicie).
- Domyślny adres w „Otwórz adres” pojawia się także po odświeżeniu strony.

**Testy**

- Pełne pokrycie ustawień: każdy z 22 kluczy (wartości, granice, uprawnienia)
  i skutek każdego z nich; nowe ustawienie bez testu skutku wywraca zestaw.
- Testy GUI przywracają ustawienia farmy po każdym przebiegu.

## v0.5.1 — 2026-11-07

Poprawki mechanizmu wdrażania z v0.5.0 — wersja do wdrożenia zamiast v0.5.0.

- `farm.sh` uruchamia usługi także ze ścieżki ze spacją. Wydania leżą
  w „Application Support”, więc pierwsze wdrożenie v0.5.0 nie wstało
  (`deploy.sh` sam wrócił do poprzedniej wersji — zabezpieczenie zadziałało).
- Wydanie budowane bez pamięci podręcznej turbo, żeby `/healthz` zawsze podawał
  commit tego wydania.

## v0.5.0 — 2026-11-07

Nowy wygląd, poprawki bezpieczeństwa i — po raz pierwszy — wdrożenie, z którego
da się wrócić. **Po aktualizacji:** od tej wersji farmę aktualizuje się przez
`ops/deploy.sh <tag>`, nie przez `git pull && ./ops/install.sh`
(docs/wersjonowanie.md). Na Macu z iPhone'ami pierwsze wdrożenie raz z
`MDF_SERVICES="server provider provider-ios"`.

**Bezpieczeństwo**

- Admin nie może już przejąć konta super-admina (ustawić mu hasła ani kodu
  resetu), zdezaktywować go, usunąć ani nadać roli super-admin sobie lub
  nowemu kontu — to zmienia wyłącznie super-admin.
- Pulpit pokazuje ostrzeżenia tylko o telefonach, które dana osoba widzi;
  wcześniej tester widział numery i modele telefonów z kwarantanny i cudzych pul.
- Samodzielna rejestracja wymaga takiego hasła jak reszta: co najmniej 12 znaków,
  spoza listy oczywistych. Istniejące krótsze hasła dalej działają przy logowaniu.
- Ekrany administracyjne wpisane z palca przenoszą nie-admina na stronę główną.

**Wygląd i obsługa**

- Nowa szata „Device Gallery”: stonowane kolory z akcentem petrol, nowe kroje
  pisma, spójne kolory na wszystkich ekranach.
- Lista urządzeń: filtr platformy (Android/iOS) i wersji systemu.
- Nagłówek: zakładki, które się nie mieszczą, trafiają pod „Więcej”.
- Odłączony telefon pokazuje nakładkę z przyczyną (odpięty / restart) i po chwili
  wraca na listę; restart zlecony z panelu nie kończy już sesji.
- Interfejs po angielsku nie pokazuje już polskich komunikatów (błędy serwera,
  wyniki audytu dostępności, zakładki Pliki/Powłoka/Logcat/Zdalne debugowanie)
  i odwrotnie.
- Viewer nie dostaje paneli i formularzy, z których i tak nie może skorzystać
  (narzędzia telefonu, rezerwacja).
- Pulpit podpisuje wersje iOS jako iOS, a nie „Android”.
- Zakładka Dostępność przy błędzie odczytu pokazuje komunikat z ponowieniem
  zamiast wiecznego „Wczytywanie…”.

**Telefony**

- iOS Inspector nie kończy się „Action failed” na zatłoczonym ekranie (limit
  pobierania drzewa UI 30 s zamiast 8 s).
- Stan połączenia po restarcie telefonu zapisuje się poprawnie (odłączony vs.
  zawieszony) — wcześniej o wyniku decydował przypadek.
- Klucz ADB w złym formacie daje czytelny błąd zamiast „Internal Server Error”.

**Wdrażanie i testy**

- `ops/deploy.sh` buduje wydanie obok działającej farmy, robi kopię bazy,
  migruje i przełącza; gdy nowa wersja nie wstanie, sam wraca do poprzedniej.
  `ops/rollback.sh` cofa do poprzedniej wersji w kilka sekund.
- `pnpm check` pilnuje, żeby migracja nie zepsuła poprzedniej wersji (`db:safe`).
- `farm.sh` pamięta listę usług — restart nie pomija już providera iOS.
- Testy GUI w Playwright (`pnpm test:gui`), `pnpm e2e` znów działa (własne konta),
  plan testów i katalog scenariuszy w `docs/`.
- README ze zrzutami ekranu i nagraniem działania.

## v0.4.3 — 2026-09-10

Wydanie o wychodzeniu z ekranu telefonu, klawiszu Tab i czytelniejszym oknie
zwolnienia.

**Opuszczanie ekranu urządzenia**

- Wyjście z ekranu sterowania przez pasek zakładek (a nie „Wstecz"/„Zwolnij")
  pokazuje teraz to samo okno zwolnienia co tamte przyciski — z oceną
  i komentarzem — zamiast po cichu oddać telefon. Po potwierdzeniu farma
  przechodzi tam, gdzie kliknąłeś, a nie na sztywno na listę; rezygnacja
  zostawia na miejscu.
- Zamknięcie albo odświeżenie karty w trakcie trzymania telefonu ostrzega
  natywnym monitem przeglądarki, zanim strona zniknie.

**Klawiatura**

- Tab przy aktywnym podglądzie chodzi teraz po polach aplikacji NA telefonie,
  zamiast przeskakiwać fokus do przeglądarki. Wyjście z ramki klawiaturą:
  Shift+Tab; systemowe skróty (Alt+Tab / Cmd+Tab) działają jak zwykle.

**Okno zwolnienia**

- Czytelniejsze: gwiazdki oceny wyśrodkowane i większe, z podglądem oceny pod
  kursorem; więcej miejsca na komentarz; a samo okno nieco szersze.

## v0.4.2 — 2026-09-10

Wydanie o restarcie urządzenia, wgrywaniu aplikacji i sprzątaniu po sesji.

**Restart urządzenia**

- W Narzędziach jest przycisk Restart z wyborem trybu: system (zwykły), recovery
  i bootloader. Recovery i bootloader ostrzegają, że telefon wychodzi z Androida
  i nie wróci sam — trzeba go odzyskać ręcznie.
- Po restarcie podgląd nie zamiera już na ostatniej klatce: pokazuje
  „Restartuję…", a gdy telefon się podniesie, sam wznawia strumień (na nowym
  porcie, który dostaje po powrocie) i obraz wraca. Przy okazji naprawione jest
  odzyskiwanie podglądu po każdym zerwaniu — nie tylko po restarcie, ale też po
  chwilowym zniknięciu telefonu czy blipie sieci.

**Instalacja i pliki**

- Wgrywanie APK (i plików na telefon) działa — wcześniej odbijało się o błąd 415
  po stronie serwera, zanim plik w ogóle doszedł do telefonu.
- Nieudana instalacja pokazuje się teraz w oknie aplikacji, a nie w natywnym
  okienku przeglądarki.

**Sprzątanie po sesji**

- Nowa lista „Aplikacje, których nie odinstalowywać": pakiet na niej zostaje po
  zwolnieniu, mimo że wgrano go w trakcie sesji. Osobno od „nie zamykać".
- Listy pakietów w ustawieniach przyjmują Enter — każdy pakiet w osobnym
  wierszu, tak jak powinny (wcześniej Enter gubił nową linię).

## v0.4.1 — 2026-09-10

Wydanie naprawcze i drobne usprawnienia: sterowanie telefonem wymaga jego
trzymania, lista urządzeń przestaje gubić model/wersję/rozdzielczość, a przy
TalkBacku farma proponuje podsłuch z głośników.

**Bezpieczeństwo**

- Komendy wysyłane na telefon przez API (wpisywanie tekstu, klawisze, powłoka,
  operacje na plikach, zdalny ADB, restart i podobne) wymagają teraz trzymania
  aktywnej sesji na tym urządzeniu — samo uprawnienie i widoczność już nie
  wystarczą. Wcześniej ktoś uprawniony mógł słać wejście czy komendy na telefon
  zajęty przez kogoś innego: podglądu (scrcpy) bronił bilet strumienia, ale
  „ślepe" komendy HTTP go omijały. Administrator nadal działa bez przejmowania,
  a przejęcie, zwolnienie, zarządzanie, instalacja APK i bilet strumienia
  działają jak dotąd.

**Lista urządzeń**

- Model, wersja Androida, SDK i rozdzielczość nie znikają już z listy, gdy
  odczyt z telefonu chwilowo się nie powiedzie. Wcześniej jeden nieudany odczyt
  (np. na zajętym telefonie przy podłączaniu) kasował raz zebrane dane na stałe —
  telefon zostawał bez wersji i rozdzielczości aż do odpięcia. Teraz provider
  dozbiera braki przez kilka heartbeatów, a serwer nie nadpisuje dobrych wartości
  pustką; telefony odzyskują komplet same.
- Kto trzyma urządzenie widać jako badge z loginem (chip z ikoną osoby),
  wyraźnie odróżniony od sąsiedniego „Zwolnij" — wcześniej oba wyglądały jak
  kolorowy napis i myliły się w widoku administratora.

**Dostępność**

- Włączenie TalkBacka przy wyłączonym dźwięku proponuje włączenie podsłuchu
  z głośników („żeby usłyszeć, co czytnik czyta na głos") — czytnik włącza się
  niezależnie od decyzji. Przy wyłączaniu TalkBacka, jeśli podsłuch włączyła ta
  propozycja, farma proponuje jego zdjęcie; dźwięku włączonego w innym celu nie
  rusza.

## v0.4.0 — 2026-09-09

Wydanie o czytelniejszej analityce floty, rozróżnianiu telefonów i tabletów
w całej farmie oraz bogatszym i bezpieczniejszym widoku sesji — do tego
narzędzia do plików i schowka na telefonie.

**Analityka i dashboard**

- Dashboard mówi teraz, w jakim stanie jest flota, a nie tylko ile było sesji:
  skład floty (ile telefonów, ile tabletów, ile online), kondycja floty,
  mediana i p90 czasu sesji oraz procent wykorzystanej pojemności.
- Zakres czasu wybiera się selektorem, więc te same liczby da się obejrzeć dla
  ostatniego dnia, tygodnia czy dłużej. Doszedł procent sesji zakończonych
  timeoutem, a urządzenia wycofane liczą się osobno. Zniknęły mało przydatne
  „godziny szczytu".
- Puste stany i typy danych na dashboardzie są uporządkowane — pusty wykres
  mówi, że nic nie ma, zamiast wyglądać na błąd.

**Telefon czy tablet — w całej farmie**

- Farma rozpoznaje, czy urządzenie to telefon czy tablet (z charakterystyk i
  gęstości ekranu), i pokazuje to na liście urządzeń, w rankingu Top devices
  i na dashboardzie.
- Top devices dostały kolumnę systemu (OS) i znacznik telefon/tablet, a Top
  users pokazuje czas w minutach zamiast surowych sekund.

**Widok sesji i kafel urządzenia**

- Kafel urządzenia jest bogatszy i spójniejszy: wersja i wariant
  zainstalowanej aplikacji (versionCode), SSID sieci Wi-Fi oraz przycisk
  „Install APK”. Lista aplikacji czytelniejsza.
- Panel narzędzi uporządkowany — układ, zrzut ekranu, orientacja i spójne
  przełączniki w jednym miejscu.
- Ekran chroniony przez aplikację (FLAG_SECURE) dostaje wyraźną plakietkę,
  a pusty zrzut drzewa — ostrzeżenie, zamiast wyglądać na awarię.
- Bezpieczniejsza klawiatura ekranowa, dialog zwolnienia urządzenia i polskie
  napisy w widoku sesji. Nagranie ekranu zapisuje się w proporcjach telefonu
  i z lżejszym bitrate.

**Podgląd telefonu (osobne okno)**

- Podgląd wypełnia okno na pełną wysokość — strzałka wstecz przeniesiona nad
  zakładki, więc na ekran telefonu zostaje więcej miejsca.
- Filtr barw podglądu (np. inwersja kolorów, skala szarości) liczony jest na
  WebGL — bez migotania i wierniej niż wcześniej — a rogi ekranu są dociągnięte
  do kształtu telefonu.

**Automatyczne sprawdzenie ekranu (dostępność)**

- Audyt bada teraz apkę, którą widać na wierzchu, a nie okno, które akurat
  trzymało fokus — wcześniej przy ekranie chronionym albo tuż po przełączeniu
  potrafił opisać aplikację z tła. Nad wynikiem widać, którą apkę sprawdzono.
- Bierze też bieżący stan ekranu, a nie sprzed ostatniej nawigacji — dawniej
  bez kliknięcia w podgląd audyt pokazywał „poprzedni ekran".
- Ekran chroniony (FLAG_SECURE), którego nie da się odczytać, mówi to wprost,
  zamiast fałszywego „nic nie znaleziono".
- Dwie nowe kontrole: kontrast ikon i grafik przenoszących treść (WCAG 1.4.11,
  osobno od kontrastu tekstu) oraz etykieta wsadzona w opis pola do wpisywania
  (TalkBack jej nie przeczyta — trzeba podpowiedzi albo etykiety obok, WCAG 4.1.2).
- Pod opisem audytu można rozwinąć listę „co wchodzi w skład badania" —
  wszystkie kontrole pogrupowane, z odniesieniami do WCAG.

**Sesje — wygasanie**

- Przed wygaśnięciem sesji z bezczynności pojawia się ostrzeżenie z odliczaniem,
  a aktywna praca podtrzymuje sesję (keepalive). Serwer pilnuje limitu
  bezczynności po stronie klienta.

**Spójne potwierdzenia**

- Zniknęły natywne okienka przeglądarki („confirm”) — potwierdzenia (odinstalowanie,
  usunięcie pliku, wymuszone zwolnienie, wycofanie urządzenia) wyglądają teraz
  wszędzie tak samo, w dialogu aplikacji.

**Pliki na telefonie**

- Przeglądarka plików czytelniejsza: ikony wg typu, klikalny breadcrumb ścieżki,
  foldery na górze, sort naturalny i akcje w jednej linii.
- `/sdcard` i dowiązane katalogi pokazują swoją zawartość, a nie sam link.
  Pobieranie plików działa (z tokenem), także tych z nazwami ze spacjami —
  wcześniej kończyło się „plik niedostępny w witrynie”.

**Schowek telefonu**

- Odczyt schowka idzie przez scrcpy z fallbackiem na ostatnią wartość złapaną
  w trakcie sesji. Ograniczenie: łapie schowek zmieniony podczas aktywnego
  podglądu — nie tekst skopiowany wcześniej ani w aplikacji na pierwszym planie
  (to blokada Androida/One UI, nie farmy).

**Artefakty i dziennik akcji**

- W liście artefaktów sesji widać nazwę urządzenia obok seriala. Dziennik akcji
  ma znacznik czasu z milisekundami na początku wpisu i ujednolicone (angielskie)
  klucze.

**Dziennik użycia (Usage log)**

- Zdarzenia mają teraz ludzkie nazwy zamiast surowych kluczy i tras HTTP, a
  szczegóły to zdanie (czas trwania, usunięte pakiety, stan połączenia), nie
  zrzut JSON. Data z rokiem, „System" zamiast myślnika dla zdarzeń farmy.
- Domyślnie widać tylko zdarzenia znaczące; surowe żądania techniczne (jedno na
  każdy wpisany znak) chowa przełącznik, a kolejne identyczne wpisy zwijają się
  w jeden z licznikiem — koniec powodzi, która topiła to, co ważne.
- Kolumna „Kto" pokazuje nazwę logowania (adres w tooltipie), a obok seriala
  nazwę własną telefonu. Zdarzenia „dane opuściły urządzenie" (schowek, pliki,
  nagrania, zrzuty) są wyróżnione — to sedno śladu przy testach aplikacji
  utwardzonych. Filtrowanie zostaje szybkie mimo przyrostu dziennika.

**Zarządzanie i konta**

- Użytkowników w zarządzaniu da się filtrować po nazwie lub adresie e-mail.
  Etykieta parametru i komunikat o spacjach używają nazwy pola-identyfikatora,
  więc jest jasne, czego dotyczą.

**Zgodność**

- Adres IP i rozpoznanie launchera liczą się bez `grep -P` — toybox na telefonie
  go nie ma i wcześniej te odczyty potrafiły milczeć.

## v0.3.0 — 2026-09-08

Wydanie o nowej dużej funkcji — dzienniku akcji sesji — oraz o zarządzaniu
urządzeniami i kontami: samodzielnej rejestracji, zwalnianiu i wycofywaniu
telefonów, farmie po https bez domeny i bogatszym podglądzie ekranu.

**Dziennik akcji sesji** (nowość)

- Farma potrafi zapisać, co człowiek robił na telefonie: w co dotknął, co
  wpisał, gdzie przewinął. Do każdego dotknięcia dokłada nazwę trafionego
  elementu (np. „Zaloguj"), czytaną z drzewa ekranu. Domyślnie WYŁĄCZONE —
  włącza administrator w Ustawieniach farmy, bo dziennik niesie wpisywany tekst,
  a tester ma wiedzieć, że sesja jest zapisywana.
- Tekst wpisywany w pola hasła da się ukrywać osobnym przełącznikiem (domyślnie
  bez ukrywania — farma testowa ma widzieć wszystko). Uwaga: ekranowe
  klawiatury PIN to zwykłe przyciski z cyfrą, więc tego nie zasłania.
- Nazwy elementów liczy demon ze stałym połączeniem z ekranem telefonu —
  wgrywany jak scrcpy, bez instalowania aplikacji. Gdy go nie ma, zostaje sam
  ślad ze współrzędnymi.

**Dostępność**

- Automatyczne sprawdzenie ekranu pod kątem barier dostępności, liczone ze
  zrzutu drzewa i zrzutu ekranu — bez niczego instalowanego na telefonie. To
  sito na rzeczy oczywiste, nie certyfikat.

**Zarządzanie urządzeniami**

- Administrator zwalnia cudzy telefon wprost z listy — bez wchodzenia na
  urządzenie — gdy ktoś zostawił je zajęte.
- Telefon odpięty na stałe da się wycofać z listy (offline → „Wycofaj”),
  a wpięty z powrotem wraca sam. Wycofane są pod osobną zakładką „Wycofane”
  z przyciskiem „Przywróć”. Historia sesji zostaje.
- Zwolnienie i wygaśnięcie sesji zamyka też otwarte okno podglądu — wcześniej
  w osobnym oknie dało się klikać po telefonie już oddanym. Po końcu sesji oba
  okna wychodzą na listę z komunikatem „sesja wygasła”.
- Nazwę telefonu nadaje się wprost na liście, bez przejmowania urządzenia
  (a więc bez sprzątania po sesji przy czynności czysto opisowej).

**Artefakty sesji**

- Ekran artefaktów grupuje po sesji albo osobie i filtruje (rodzaj, osoba,
  szukanie) — zamiast jednej rosnącej listy, w której nic nie było widać.

**Konta i rejestracja**

- Można założyć sobie konto samemu i logować się nazwą albo adresem.
  Administrator zamyka rejestrację jednym przełącznikiem, gdy sieć przestaje
  być zaufana.
- Administrator nadaje hasło komuś, kto swoje zapomniał, oraz usuwa konto —
  wtedy jego nazwa i adres wracają do puli.
- Etykietę pola logowania („Nazwa") administrator może zmienić na własną
  (np. „Login", „Identyfikator") w ustawieniach farmy — dla całego formularza
  logowania i rejestracji.
- Nazwa konta nie może zawierać spacji: formularz mówi to wprost, zamiast
  ogólnikowego komunikatu przeglądarki.

**Farma po https bez domeny**

- Certyfikat wystawiany na adres IP — bez domeny, wpisu w DNS i zgody
  administratora sieci. Nowym osobom wysyła się jeden adres: stronę
  z certyfikatem i instrukcją. Adres strumienia da się podać przez odwrotne
  proxy z TLS-em.
- Gdy przeglądarka nie udostępnia WebCodecs, farma mówi o adresie (wejście po
  zwykłym http), a nie o „niewspieranej przeglądarce”.

**Podgląd ekranu**

- Podgląd symuluje to, czego zrzut nie oddaje: inwersję kolorów, korekcję barw
  i skalę szarości — z oknem wyjaśniającym i zmianą widoczną od razu. Obraz jest
  przycięty do kształtu ekranu (zaokrąglenia, wycięcie na aparat) i mówi wprost,
  czego nie pokazuje. Przełączniki nie zmieniają już rozmiaru obrazu.

**Rezerwacje**

- Kalendarz rezerwacji z kratką i zaznaczaniem zakresu przeciągnięciem.

**Telefony i połączenie**

- Agent-strażnik na telefonie sam restartuje `adbd`, gdy adb zamilknie — host,
  który stracił adb, nie ma już czym wysłać polecenia naprawy.
- Farma mierzy objawy problemów z połączeniem i sama próbuje odzyskać telefon
  z zawieszonym transportem. Osobne ostrzeżenie dla telefonu czekającego na
  zgodę na debugowanie — to wizyta przy ekranie, nie przy szafie.
- Adres providera widoczny w sieci wykrywany jest sam (z pominięciem mostków
  Dockera i tuneli) i ogłaszany na bieżąco po zmianie sieci. Pusty eSIM Pixela
  nie liczy się już jako karta SIM.

**Lista i drobne**

- Telefony offline da się ukryć przełącznikiem, zapamiętywanym przy koncie
  (a nie w przeglądarce), domyślnie według roli. Przy roli i przy jej wyborze
  widać opis, co wolno.
- Wersja farmy i komunikat o pracach widoczne przed zalogowaniem i po nim.
- Wyjście z ekranu telefonu nie czeka już na sprzątanie, a samo sprzątanie po
  sesji leci równolegle. Nieudany start podglądu mówi o awarii, zamiast czekać
  bez końca. Ustawienia farmy rozłożone na zakładki.
- Przycisk „Aparat" w sterowaniu otwiera aparat na każdym telefonie — wcześniej
  na Pixelu i czystym Androidzie nie robił nic (wysyłał klawisz, którego te
  telefony nie obsługują).
- Dziennik akcji pobiera się jako zwykły plik tekstowy, bez mylącego `.gz`,
  którego przeglądarki nie umiały poprawnie rozpakować.

## v0.2.0 — 2026-09-06

Pierwsze wydanie z numerem, który cokolwiek znaczy. Od 0.1.0 farma dostała
kontrolę dostępu, samodzielne zgłaszanie problemów i drogę instalacji na obcej
maszynie.

**Dostęp i role**

- Widoczność urządzeń oparta na pulach i zespołach: pula bez zespołu jest
  wspólna, pula zespołu prywatna, telefon bez puli widzi tylko administrator.
  Cudze urządzenie odpowiada `404`, żeby nie zdradzać składu cudzej szafy.
- Konta zakłada administrator — rejestracja z sieci jest zamknięta.
- Zespół istniejącej puli da się zmienić po jej założeniu, a telefon przenieść
  między pulami wprost z ekranu Pule.
- Rola bez prawa sterowania (`viewer`) nie trafia w ślepy zaułek: nie dostaje
  odnośnika do ekranu urządzenia, tylko wyjaśnienie i wskazówkę, o co poprosić.

**Sesje i sprzątanie**

- Sesja wygasa od bezczynności, a nie od wieku. Praca w podglądzie i ruch na
  moście ADB też ją przedłużają, choć nie zostawiają żadnego żądania na
  serwerze.
- Zwolnienie urządzenia ucisza telefon i zamyka aplikacje otwarte przez
  testera — film puszczony w sesji nie gra już po oddaniu sprzętu. Białą listę
  aplikacji, których nie zamykać, ustawia administrator.
- To samo dzieje się przy wygaśnięciu sesji, przejęciu przez rezerwację
  i wymuszonym zwolnieniu. Telefon nie wie, jak skończyła się sesja — dla
  następnej osoby ma wyglądać tak samo.
- Administrator może zwolnić cudzą sesję; wcześniej telefon przeniesiony
  w trakcie czyjejś pracy zostawał zablokowany do limitu bezczynności.

**Nadzór nad farmą**

- Farma sama zgłasza telefony wymagające uwagi: brak sygnału, rozładowana
  bateria (tylko gdy telefon się nie ładuje), przegrzanie, sesja trzymana zbyt
  długo. Progi są ustawieniem.
- Awaria providera to jedno ostrzeżenie, nie jedno na każdy jego telefon.
- Nadzorca `ops/farm.sh` podnosi usługę, która przestała odpowiadać — także
  taką, która żyje jako proces, ale nie obsługuje już telefonów.
- Dziennik użycia: kto, na którym telefonie i co robił.

**Praca z telefonem**

- Podgląd w osobnym oknie — sam ekran, bez reszty aplikacji.
- Obrót ekranu mówi, kiedy się nie udał (bo aplikacja na wierzchu wymusza
  pion), zamiast milczeć.
- scrcpy startuje przy pierwszym widzu, nie przy podłączeniu telefonu: telefon,
  na którego nikt nie patrzy, nie koduje obrazu.
- Karta SIM widoczna na liście, razem z operatorem i rozróżnieniem
  fizyczna/eSIM tam, gdzie Android je podaje.

**Instalacja i wersjonowanie**

- `git clone` i `./ops/install.sh` — bez obrazów aplikacji i rejestru
  artefaktów.
- Interfejs podaje serwer: jeden port zamiast dwóch.
- `/healthz` mówi, jaka wersja i który commit naprawdę działają.
- Provider zgłasza swoją wersję; przy rozjeździe z serwerem farma otwiera
  ostrzeżenie.

**Ważniejsze naprawy**

- Spóźniona porcja logu przestała kłaść cały proces providera razem ze
  wszystkimi telefonami.
- Zamknięcie karty przeglądarki naprawdę zwalnia urządzenie.
- Konto wyłączone nie zdradza się przy złym haśle, więc nie da się po kodzie
  odpowiedzi rozpoznać, które adresy istnieją na farmie.
- Ranking osób wymaga osobnego uprawnienia — wcześniej czytała go każda rola,
  łącznie z `viewer`.
- Ciemny motyw działa na wszystkich ekranach.

## v0.1.0

Pierwsza działająca wersja: podgląd ekranu przez scrcpy, sterowanie
z przeglądarki, przejmowanie i zwalnianie urządzeń, rezerwacje, artefakty
z sesji, zdalne ADB.
