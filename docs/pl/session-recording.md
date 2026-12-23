# Dziennik akcji sesji

[English](../en/session-recording.md) · **Polski**

Zapis tego, co człowiek zrobił na telefonie w czasie sesji: co kliknął, co
wpisał, gdzie przewinął, na jaki ekran przeszedł — i pokazanie tego później
w czytelnej formie. To nie jest zaimplementowane; ten dokument opisuje drogę,
którą warto pójść, i granice, o które i tak się zahaczymy.

## Punkt wyjścia, którego nie ma na zwykłym telefonie

Na farmie **obraz steruje przeglądarka, a nie palec na szkle**. Każde
dotknięcie, klawisz, tekst i przewinięcie leci WebSocketem do providera
i przechodzi przez jedno miejsce:

- `packages/provider/src/worker.ts` → `handleInput(msg)` — gałęzie `touch`,
  `key`, `text`, `scroll`. Jest tam nawet `byloWejscie = true`: to samo
  miejsce już dziś wie, że użytkownik coś zrobił.
- Współrzędne przychodzą znormalizowane 0..1 (`web/.../ScreenViewer.tsx`),
  klawiatura fizyczna wchodzi przez `DeviceControl.tsx` jako `keyevent`
  albo `inputText`.

Znaczy to, że **prawdę o akcji — gest, współrzędne, wpisany tekst, czas —
mamy bez zgadywania**. To odwraca cały problem: na cudzym urządzeniu tę
informację trzeba mozolnie odzyskiwać, u nas ją wysyłamy.

Dwie drogi, które na zwykłym telefonie są oczywiste, u nas **nie działają** —
warto to zapisać, żeby nikt ich nie odkrywał drugi raz:

- **`adb shell getevent` nic nie zobaczy.** Widzi tylko zdarzenia z jądra
  (fizyczny dotyk, uinput, UHID). Dotknięcia wstrzyknięte przez scrcpy wchodzą
  przez `InputManager.injectInputEvent` z `deviceId=-1` i nigdy nie trafiają
  do `/dev/input`. Wprost mówi o tym man scrcpy: „*--show-touches … only shows
  physical touches (not clicks from scrcpy)*". Z tego samego powodu
  deweloperska nakładka `show_touches` naszych dotknięć nie narysuje
  (`pointer_location` owszem — rysuje się niżej, w InputDispatcherze).
- **`dumpsys input` też nie.** Trzyma ostatnie 10 zdarzeń, a na buildzie
  `user` każde jest zredagowane do gołego napisu `"MotionEvent"`.

## Co trzeba dorobić

Sam `(x, y)` to jeszcze nie „kliknął **Zaloguj**". Brakuje dwóch rzeczy:
nazwania elementu pod współrzędną i wykrycia przejścia między ekranami.

## Podejście A — bez instalowania czegokolwiek (wybrane na teraz)

Nazwę elementu bierzemy ze zrzutu drzewa UI, tak samo jak audyt dostępności.
Farma **umie to już dziś**:

- zrzut drzewa: `provider/src/api.ts`, trasa `/devices/:serial/accessibility/dump`
  (`uiautomator dump … ; cat …`),
- parser: `provider/src/android/a11y-audit.ts` → `parsujDrzewo(xml)` zwraca listę
  `Wezel` z `prostokat {x1,y1,x2,y2}` w pikselach, `id` (resource-id), `tekst`,
  `opis` (content-desc), `klasa`, `haslo`,
- nazwa dla człowieka: `nazwaElementu(w)` w tym samym pliku.

Trafienie w element: przeliczyć znormalizowane `(x, y)` na piksele, wybrać
**najmniejszy węzeł, którego `prostokat` zawiera punkt**, i opisać go w kolejności
`resource-id → tekst → content-desc → klasa → same współrzędne`. Ta kolejność nie
jest wymyślona: niezależnie doszły do niej Google (Robo) i Maestro.

Wpisany tekst **znamy wprost** — to my go wysłaliśmy przez `inputText`/`text`.
Nie trzeba go skądkolwiek odczytywać, więc redakcja haseł (patrz niżej) nas
w tym miejscu nie dotyczy.

### Pola elementu w dzienniku

Linia wzbogacenia (`{ time, id, ts, element: {…} }`, klucze po angielsku) niesie
tyle kontekstu, ile da drzewo — żeby z dziennika było widać *co* kliknięto, a nie
tylko *gdzie*:

| Klucz | Android | iOS | Znaczenie |
|-------|:---:|:---:|-----------|
| `name` | ✓ | ✓ | Nazwa dla człowieka („Button (login)"; na iOS label/name). |
| `resourceId` | ✓ | — | `resource-id` (Android). |
| `text` | ✓ | ✓ | Tekst/`value` elementu (nigdy dla pola hasła). |
| `description` | ✓ | — | `content-desc`. |
| `class` | ✓ | ✓ | Klasa / typ XCUIElement (bez prefiksu). |
| `package` | ✓ | — | Pakiet aplikacji — w jakiej apce/ekranie padło kliknięcie. |
| `hint` | ✓ | — | Podpowiedź pola — po co jest, nawet gdy puste. |
| `enabled` | ✓ | ✓ | Dopisywane **tylko gdy `false`** — ślad dotknięcia martwej kontrolki. |
| `bounds` | ✓ | ✓ | Prostokąt elementu `{x,y,w,h}` znormalizowany 0..1 (jak współrzędne akcji). |
| `password` | ✓ | ✓ | Pole hasła — tekst zredagowany. |
| `textField` | ✓ | ✓ | Pole do wpisywania. |

Android bierze to z `uiautomator dump` (bogate drzewo), iOS z WDA `/source` — stąd
`package`, `hint` i `description` tylko po stronie Androida: WDA nie podaje ich per
węzeł. Pola nieobecne wypadają z wpisu (żadnych `null`), więc dziennik zostaje
czytelny.

Przejście między ekranami bez instalacji: strumień zdarzeń WindowManagera
z logcatu, sterowany zdarzeniem, nie odpytywaniem:

```
adb logcat -b events -s wm_resume_activity:I wm_set_resumed_activity:I wm_task_to_front:I
```

Daje nazwę Activity przy każdej zmianie ekranu. W aplikacjach jedno-Activity
i w Compose nazwa niewiele mówi — tam przejście trzeba wykryć różnicą klatek.

### Granice podejścia A, które trzeba znać z góry

- **Zrzut jest wolny: 1–5 s.** `uiautomator dump` czeka na sekundę ciszy zdarzeń
  (`waitForIdle`) i startuje `app_process`. Na animowanym ekranie zwraca
  `ERROR: could not get idle state`. **Nie da się tego wołać w pętli
  per-dotknięcie.** Dwie odpowiedzi, w kolejności rosnącego kosztu:
  1. na start — zrzut po geście, z krótkim buforowaniem; akceptujemy, że przy
     szybkim klikaniu część akcji dostanie tylko współrzędne;
  2. docelowo — **jedno stałe połączenie `UiAutomation`** w procesie `app_process`
     obok scrcpy-server (tak działa atx-agent i serwer Appium); zrzut spada do
     ~100–300 ms. To wciąż drzewo dostępności, ale **bez instalowania usługi** —
     dlatego mieści się w podejściu A.
- **Ekran sprzed dotknięcia.** 200 ms po tapnięciu ekran często już się
  przełączył; do nazwania elementu potrzebny jest stan *sprzed* akcji. Mamy
  strumień H.264 — buforować klatki i brać tę z `t − ~100 ms`.
- **Wierność zależy od aplikacji.** Natywny Android z `resource-id` — bardzo
  dobrze. **Compose** — resource-id zwykle brak (jest tylko przy `testTag` +
  `testTagsAsResourceId`), zostają tekst/opis/bounds. **Flutter, gry, canvas** —
  drzewo puste albo szczątkowe, praktycznie tylko współrzędne. **WebView** —
  tekst jest, resource-id nie.
- **Ikony bez etykiety.** Ponad połowa klikalnych ikon w aplikacjach nie ma
  żadnego opisu — tego drzewo nie naprawi (usługa dostępności też nie).
  Dla takich trafień zostaje `resource-id` albo współrzędne; nazwa z obrazu
  (OCR/klasyfikator ikon) to osobny, późniejszy krok.

## Podejście B — usługa dostępności (na później, jeśli A nie wystarczy)

Instalujemy mały APK z `AccessibilityService`. Farma ma już wzorzec takiego
APK: `packages/agent/` (cztery klasy, build bez Gradle, uprawnienie nadawane
przez `pm grant … WRITE_SECURE_SETTINGS`). Włączenie **czysto przez adb, bez
okna zgody na telefonie**:

```
adb install -r usluga.apk
adb shell settings put secure enabled_accessibility_services pkg/pkg.MojaUsluga
adb shell settings put secure accessibility_enabled 1
```

Zapis wprost do `Settings.Secure` omija dialog zgody i blokadę „Restricted
setting" z Androida 13 (ta dotyczy tylko przełącznika w UI dla sideloadu;
`adb install` jest sesyjny, więc zwolniony). Przeżywa restart na większości
OEM-ów.

Co daje `onAccessibilityEvent` — czyli dokładnie „co, gdzie, jaki tekst":

- `TYPE_VIEW_CLICKED` / `TYPE_VIEW_LONG_CLICKED` — element z `resource-id`,
  tekstem, content-desc, bounds (przy `canRetrieveWindowContent` +
  `flagReportViewIds`),
- `TYPE_VIEW_TEXT_CHANGED` — pełny tekst pola oraz `beforeText`/indeksy zmiany,
  czyli faktycznie wpisywane znaki (dla nas i tak nadmiarowe — tekst znamy),
- `TYPE_VIEW_SCROLLED` — przewinięcia,
- `TYPE_WINDOW_STATE_CHANGED` — zmiana ekranu z nazwą Activity, celniej niż
  logcat z podejścia A.

Dlaczego mimo to **B jest na później**:

- **Aplikacje z RASP wykryją usługę i odmówią działania.** Ten sam mechanizm
  wykorzystują trojany nakładkowe, więc apki wrażliwe sprawdzają
  `enabled_accessibility_services` względem allowlisty i blokują. Usługi nie da
  się ukryć bez roota.
- **Android 14+** pozwala aplikacji oznaczyć pola `accessibilityDataSensitive` —
  wtedy zwykła usługa (nie `isAccessibilityTool`) ich nie widzi. W praktyce mało
  kto tego używa, ale to ryzyko.
- Dochodzi utrzymanie APK i cykl życia usługi na każdym urządzeniu.

Wariant pośredni `adb shell uiautomator events` (strumień zdarzeń z powłoki,
bez instalacji) odpada: bez node-detali, a jego działanie na Androidzie 10+
jest niepewne i nieudokumentowane.

## Pułapka wspólna dla A i B: FLAG_SECURE

Od Androida 12 scrcpy stawia niebezpieczny wirtualny wyświetlacz, więc ekrany
z `FLAG_SECURE` (ekrany logowania, płatności) **są w podglądzie czarne** — tam
ani klatka, ani OCR nic nie dadzą. Usługa dostępności `FLAG_SECURE` akurat
widzi (to nie jest ochrona przed a11y), ale w podejściu A nie mamy jak nazwać
elementu z czarnej klatki. Praktycznie: wykrywać czarne klatki i zapisywać
znacznik `secure_screen` zamiast błędnej etykiety. Na Androidzie 15+ na
buildzie `debuggable` zdejmuje to `settings put secure disable_secure_windows 1`.

## Gdzie to wpiąć w farmę

Wzorzec jest gotowy — logcat przechodzi dokładnie tą drogą:

1. **Przechwyt** — logowanie w `worker.ts:handleInput`, wzbogacone o nazwę
   elementu z trafienia w drzewo (podejście A). Gest, współrzędne i tekst mamy
   na miejscu.
2. **Cykl życia** — start przy przejęciu urządzenia, koniec przy zwolnieniu,
   jak `startLogcatCapture` / `finishLogcatCapture` w
   `server/src/routes/devices.ts` (trasy `/:serial/control`).
3. **Zapis** — nowy `kind` w `session_artifacts` (schema wprost to zapowiada:
   „*wideo dojdzie tą samą drogą*", `server/src/db/schema.ts`). Plik zostaje na
   providerze, serwer trzyma wskaźnik — jak w `services/artifact.service.ts`.
   Format wpisu warto wzorować na Robo: `eventType` + `elementDescriptors`
   uporządkowane od celu do przodków.
4. **Podgląd akcji** — nakładkę „tu kliknięto" rysować po stronie przeglądarki
   na kanwie; mamy dokładne współrzędne, a `show_touches` naszych dotknięć
   i tak nie pokaże.
