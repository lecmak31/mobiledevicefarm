# DevTools - inspekcja WebView (Android)

[English](../en/devtools-webview.md) · **Polski**

Zakładka **DevTools** na ekranie sterowania telefonem z Androidem pozwala badać
zawartość **WebView** jak w Chrome DevTools - bez wychodzenia z farmy i bez
konfiguracji po stronie developera. To warstwa **web** (HTML DOM, CSS, console,
storage), nie natywne widoki - tamte są pod uiautomatorem (zakładka „Dostępność"
i audyt).

Do pełnego debugowania (Network, Sources, breakpointy) jest przycisk **„Pełne
DevTools"** - otwiera prawdziwe Chrome DevTools dla tej strony w nowej karcie,
zob. [Pełne Chrome DevTools](#pełne-chrome-devtools).

## Wymagania

Działa tylko dla **debugowalnego WebView**:

- apka zbudowana z `WebView.setWebContentsDebuggingEnabled(true)` (buildy debug
  mają to zwykle włączone), albo
- Chrome / dowolna strona otwarta w Chrome na telefonie.

Gdy apka na wierzchu nie wystawia debugowalnego WebView, zakładka pokaże **„Brak
debugowalnego WebView"**. Po wejściu w ekran z WebView jest on **wykrywany
automatycznie** (albo kliknij „Połącz ponownie").

## Panele

### DOM tree
Uproszczone drzewo całej strony (limit ~4000 węzłów): same **elementy** z
`#id` i klasami. Nie ma w nim węzłów tekstowych (tekst tylko przy liściach),
komentarzy, **Shadow DOM**, zawartości **iframe'ów** ani pseudo-elementów - i jest
to migawka (↻ odświeża). Dlatego różni się od panelu Elements w Chrome DevTools;
pełne, żywe drzewo daje [Pełne Chrome DevTools](#pełne-chrome-devtools).

- **Filtr** po `tag` / `#id` / `.class` / tekst - pokazuje trafienia wraz z
  przodkami.
- **Kopiuj** - całe drzewo jako wcięty tekst.
- Klik węzła → podświetla element na podglądzie i otwiera go w panelu „Element".

### Element
Szczegóły zaznaczonego elementu: breadcrumb, `tag #id .class`, **Tekst**,
**Style**, **Computed**, **model pudełkowy**, **Atrybuty** oraz **Dostępność** -
policzona **rola** i **nazwa**, czyli to, co ogłasza czytnik ekranu (często od
razu widać braki: przycisk bez dostępnej nazwy).

### Console
- **Strumień logów**: `console.*`, niełapane wyjątki i wpisy przeglądarki -
  łapane **od momentu połączenia** (starsze zobaczysz po odświeżeniu strony).
- **REPL**: wpisz wyrażenie JS i Enter - uruchamia je w stronie i pokazuje wynik.
- „Wyczyść" czyści listę.

### Storage
`localStorage`, `sessionStorage` i **cookies** bieżącej strony. „Wyczyść storage"
kasuje wszystkie trzy naraz - wygodny **reset WebView między testami**.

## Pełne Chrome DevTools

Przycisk **„↗ Pełne DevTools"** (w wierszu statusu zakładki) otwiera w nowej karcie
**prawdziwe Chrome DevTools** dla strony w WebView: Elements z pełnym, żywym
drzewem, Console, **Network**, **Sources** z breakpointami, Application,
Performance - z podglądem ekranu telefonu. Bez adb i kabla po stronie
użytkownika, jednym kliknięciem, także na farmie **bez HTTPS**.

- **„⧉ Link do DevTools"** kopiuje ten sam adres - otworzysz go w dowolnej karcie
  albo przekażesz komuś. Link jest **jednorazowy i ważny 60 s**; każde kliknięcie
  któregoś z przycisków wydaje nowy i unieważnia poprzedni.
- **Jeden klient naraz.** WebView przyjmuje jedno połączenie DevTools, więc pełne
  DevTools **przejmują** je od inspektora MDF - zakładka pokazuje wtedy „Do tej
  strony są podłączone pełne DevTools" i przycisk „Rozłącz DevTools". Po zamknięciu
  karty DevTools inspektor **wraca sam** (do ~35 s: 30 s na ewentualne ponowne
  połączenie DevTools + cykl ponawiania).
- **Kilka telefonów** - każdy ma własny port i własne połączenie; drugie okno
  DevTools na tym samym telefonie przejmuje połączenie od pierwszego.
- **Kto może:** tylko osoba, która trzyma sesję na telefonie (DevTools wykonują
  dowolny JS w stronie) - bez wyjątku dla admina. Koniec sesji zamyka DevTools.
- **Internet na providerze** jest potrzebny przy pierwszym otwarciu danej wersji
  WebView (frontend jest pobierany i trzymany w pamięci, zob. niżej) - **chyba że
  frontend leży na dysku**: paczka offline (`ops/bundle.sh`) go zawiera, a ręcznie
  dokłada się go `node ops/fetch-devtools-frontend.mjs <rewizja>
  packages/provider/vendor/devtools-frontend`. Bez internetu provider bierze
  dokładnie tę wersję z dysku, a gdy jej nie ma - najnowszą dostępną (nowszy
  frontend dobrze obsługuje starsze WebView). `DEVTOOLS_FRONTEND_OFFLINE=1` w
  `.env` wyłącza próby łączenia z Google.

## Zaznaczanie vs sterowanie

Przełącznik **Zaznaczanie / Sterowanie** nad podglądem:

- **Zaznaczanie** - klik na podglądzie wybiera element pod kursorem.
- **Sterowanie** - tap/swipe normalnie prowadzą telefon (żeby donawigować do
  ekranu z WebView). Gdy nie ma wykrytego WebView, taps i tak sterują telefonem.

## Jak to działa

Provider łączy się z WebView przez **Chrome DevTools Protocol**:
`adb forward tcp:<port> localabstract:<…_devtools_remote>` → cel typu `page` →
jedno połączenie WS. Element pod punktem czyta `document.elementFromPoint`
(`Runtime.evaluate`), dostępność - `Accessibility.getPartialAXTree`, logi -
zdarzenia `Runtime.consoleAPICalled` / `Runtime.exceptionThrown` /
`Log.entryAdded`, storage - `Storage.getCookies` + `evaluate`. Przeglądarka nie
zna CDP - provider wystawia proste HTTP (`/inspect/*`), a web poluje.

**Pełne DevTools** idą tą samą drogą, ale bez tłumaczenia: provider serwuje
frontend Chrome DevTools z **portu strumienia telefonu**
(`/devtools-ui/@<wersja>/`, pliki z `chrome-devtools-frontend.appspot.com` dla
dokładnej wersji Chromium tego WebView, trzymane w pamięci) i na tym samym porcie
przepuszcza CDP bez zmian (`/devtools/<bilet>`, osobny jednorazowy bilet od
serwera). Ten sam origin jest konieczny: CSP frontendu wpuszcza WebSocket tylko do
`'self'` i `127.0.0.1`, więc strona Google otwarta wprost nie połączy się z farmą.
Bez TLS strona nie jest „secure context" i nie ma `crypto.randomUUID` - provider
dokłada mały polyfill. Link `devtools://…` (wbudowane DevTools Chrome) jest tylko
ostatecznością: łączy się wyłącznie z localhost, więc działa jedynie na samej
maszynie farmy.

Granice WebView na ekranie (do mapowania kliknięć na współrzędne strony) bierzemy
z drzewa UI (uiautomator); gdy jest puste (apki **Compose**/z zabezpieczonym UI) - szacujemy
je z viewportu CDP i insetów pasków systemowych. Stąd badge „obszar WebView
oszacowany" i możliwe drobne przesunięcie trafienia.

## Ograniczenia i kiedy użyć adb

- Łapiemy od momentu połączenia (logi startu strony - po odświeżeniu).
- Działa per WebView na wierzchu; na apkach Compose granice bywają szacowane.
- **Do ciężkiego debugowania** (breakpointy, panel Sources, pełny Network z
  timingiem) użyj przycisku **„Pełne DevTools"**. Alternatywa bez farmy w środku:
  **`chrome://inspect`** przez most remote-ADB (potrzebny lokalny `adb`), zob.
  [zdalny-debug-android.md](android-remote-debug.md).
