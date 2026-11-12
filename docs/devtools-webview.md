# DevTools — inspekcja WebView (Android)

Zakładka **DevTools** na ekranie sterowania telefonem z Androidem pozwala badać
zawartość **WebView** jak w Chrome DevTools — bez wychodzenia z farmy i bez
konfiguracji po stronie developera. To warstwa **web** (HTML DOM, CSS, console,
storage), nie natywne widoki — tamte są pod uiautomatorem (zakładka „Dostępność"
i audyt).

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
Drzewo całej strony (limit ~4000 węzłów).

- **Filtr** po `tag` / `#id` / `.class` / tekst — pokazuje trafienia wraz z
  przodkami.
- **Kopiuj** — całe drzewo jako wcięty tekst.
- Klik węzła → podświetla element na podglądzie i otwiera go w panelu „Element".

### Element
Szczegóły zaznaczonego elementu: breadcrumb, `tag #id .class`, **Tekst**,
**Style**, **Computed**, **model pudełkowy**, **Atrybuty** oraz **Dostępność** —
policzona **rola** i **nazwa**, czyli to, co ogłasza czytnik ekranu (często od
razu widać braki: przycisk bez dostępnej nazwy).

### Console
- **Strumień logów**: `console.*`, niełapane wyjątki i wpisy przeglądarki —
  łapane **od momentu połączenia** (starsze zobaczysz po odświeżeniu strony).
- **REPL**: wpisz wyrażenie JS i Enter — uruchamia je w stronie i pokazuje wynik.
- „Wyczyść" czyści listę.

### Storage
`localStorage`, `sessionStorage` i **cookies** bieżącej strony. „Wyczyść storage"
kasuje wszystkie trzy naraz — wygodny **reset WebView między testami**.

## Zaznaczanie vs sterowanie

Przełącznik **Zaznaczanie / Sterowanie** nad podglądem:

- **Zaznaczanie** — klik na podglądzie wybiera element pod kursorem.
- **Sterowanie** — tap/swipe normalnie prowadzą telefon (żeby donawigować do
  ekranu z WebView). Gdy nie ma wykrytego WebView, taps i tak sterują telefonem.

## Jak to działa

Provider łączy się z WebView przez **Chrome DevTools Protocol**:
`adb forward tcp:<port> localabstract:<…_devtools_remote>` → cel typu `page` →
jedno połączenie WS. Element pod punktem czyta `document.elementFromPoint`
(`Runtime.evaluate`), dostępność — `Accessibility.getPartialAXTree`, logi —
zdarzenia `Runtime.consoleAPICalled` / `Runtime.exceptionThrown` /
`Log.entryAdded`, storage — `Storage.getCookies` + `evaluate`. Przeglądarka nie
zna CDP — provider wystawia proste HTTP (`/inspect/*`), a web poluje.

Granice WebView na ekranie (do mapowania kliknięć na współrzędne strony) bierzemy
z drzewa UI (uiautomator); gdy jest puste (apki **Compose**/bankowe) — szacujemy
je z viewportu CDP i insetów pasków systemowych. Stąd badge „obszar WebView
oszacowany" i możliwe drobne przesunięcie trafienia.

## Ograniczenia i kiedy użyć adb

- Łapiemy od momentu połączenia (logi startu strony — po odświeżeniu).
- Działa per WebView na wierzchu; na apkach Compose granice bywają szacowane.
- **Do ciężkiego debugowania** (breakpointy, panel Sources, pełny Network z
  timingiem) użyj **`chrome://inspect`** przez most remote‑ADB — masz wtedy
  pełne, natywne Chrome DevTools u siebie. Zob.
  [zdalny-debug-android.md](zdalny-debug-android.md).
