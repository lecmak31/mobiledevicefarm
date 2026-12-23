# Możliwe punkty dalszego rozwoju

[English](../en/roadmap.md) · **Polski**

Kandydaci na przyszłe funkcje, nie zobowiązania. Wnioski z rozeznania rynku
(farmy komercyjne: BrowserStack, Sauce Labs, LambdaTest, AWS Device Farm, Kobiton,
HeadSpin, Perfecto, pCloudy; emulatorowe: Genymotion, Appetize; open-source:
DeviceFarmer/STF, Appium) zestawione z tym, co farma **już ma**, i z realiami
naszego przypadku: **prawdziwe telefony, ADB bez roota, testy aplikacji utwardzonych**.

Uszeregowane wg (wartość dla użytkownika) × (wykonalność bez roota) × (jak blisko
temu do tego, co już działa). Każdy punkt mówi, na czym można się oprzeć.

> **Aktualizacja (po wejściu iOS do produkcji).** Ten dokument powstał jako
> „Android-only, iOS poza zakresem". To już nieaktualne: iOS żyje (go-ios + WDA +
> FBFastInput + MJPEG + sterowanie + VoiceOver + dźwięk na laptopie — patrz
> [ios-audio-voiceover.md](ios-audio-voiceover.md)), ale jest **cienki** wobec
> Androida. Dlatego największa oś rozwoju to teraz **parytet iOS** (Luka #1), a nie
> tylko nowe funkcje (Luka #2).

## Nasza przewaga (czego nie zepsuć)

Realny wyróżnik: **czyste, nierootowane, fizyczne urządzenie przechodzi kontrole
RASP / Play Integrity / wykrywanie Fridy** — tam, gdzie farmy emulatorowe
(Genymotion, Appetize) i zrootowane laby z definicji padają (utwardzona apka wykrywa je jako
nie-urządzenie). Interaktywne farmy open-source w zasadzie wymarły (STF ledwo
dyszy i jest Android-only, Sonic zarchiwizowany, appium-device-farm wyciął
streaming), więc nasza architektura (scrcpy + go-ios + WDA) to dziś głównie
składanki DIY. Do tego mamy warstwę, której duże chmury nie dają albo dają słabo:
dostępność/VoiceOver, zdalny ADB z kluczami per-użytkownik, kondycja floty,
dziennik akcji sesji, rezerwacje, RBAC. **Nie rootować** — biometria i MITM
pinningu nie są warte utraty tej przewagi.

## Uczciwa koperta — twarde limity KAŻDEJ czystej farmy

Potwierdzone rozeznaniem rynku: to nie są luki u nas, to granice fizyki. Nie
obiecywać ich interesariuszom.

- **`FLAG_SECURE` / iOS `isCaptured`** czernią obraz (scrcpy, `screenrecord`,
  `screencap`, MJPEG, CoreMediaIO) dokładnie na ekranach logowania/PIN/salda.
  Podgląd i nagranie ślepną tam, gdzie najbardziej by się przydały — projektować
  z tym, oznaczać „ekran chroniony", nie zgłaszać jako awarię.
- **MITM ruchu z pinningiem = niemożliwy na czystym urządzeniu.** Wszystkie
  „network logs/HAR" konkurencji to proxy + własny CA; apki wrażliwe pinują wielowarstwowo
  i ignoruje proxy. Każdy bypass (root / repackaging / Frida) wywala RASP.
  BrowserStack sam dokumentuje, że pinning psuje im capture. Uczciwy podsłuch
  ruchu wymaga buildu bez pinningu od zespołu aplikacji, nie sztuczek farmy.
- **Biometria (login) na realnym telefonie** — wstrzyknięcie działa tylko na
  symulatorze/emulatorze (który padnie na RASP). Na realnym = palec człowieka albo
  fallback PIN-em (`locksettings set-pin`).
- **Mock GPS dla apek wrażliwych** — Android wystawia `isFromMockProvider()`, iOS nie ma
  trwałego spoofu na realnym sprzęcie. Wartość głównie dla apek konsumenckich.
- **Plumbing jest częściowo wykrywalny** — USB-debugging/developer-options są
  czytelne dla apki (Appdome wykrywa ADB i screen-mirroring). Scrcpy wymaga
  włączonego debugowania. Niektóre utwardzone apki ostrzegają/degradują przy dev-options.

**Uczciwa koperta: testy funkcjonalne i eksploracyjne ścieżek NIE-utwardzonych,
na zaufanym urządzeniu zdającym atestację.** Nie: MITM pinningu, biometria,
trwały spoof GPS, podgląd ekranów secure.

## Zrobione

### ✅ W użyciu
- **Nagranie wideo sesji** — Android `screenrecord` → MP4; iOS ffmpeg z MJPEG
  → MP4. Oba przez potok artefaktów.
- **Launcher deep-linków** — Android `VIEW` intent + kamera-intent; iOS `open-url`.
- **Dźwięk urządzenia na laptopie** — Android Opus (scrcpy); iOS PCM przez
  CoreMediaIO ([ios-audio-voiceover.md](ios-audio-voiceover.md)).
- **Dostępność (bazowe)** — Android: TalkBack, skala czcionki, kontrast/daltonizm,
  rozmiar wyświetlacza, **audyt WCAG 2.2 + test przy 200% czcionki**; iOS: VoiceOver.

### 🧪 Zrobione — do testów na sprzęcie
Zaimplementowane, typecheck/testy/lint zielone, ale **nie zweryfikowane na żywo**
(każde ma w nawiasie, co sprawdzić na farmie):
- **Bezpieczeństwo strumienia iOS** — bilet MJPEG + `/stream/disconnect` w teardownie.
  (Sprawdzić: podgląd wymaga biletu i gaśnie po zwolnieniu; tylko trzymający sesję widzi.)
- **Sprzątanie sesji iOS** — powrót na pulpit + czyszczenie schowka (best-effort);
  `mediaPaused` zostaje `false` (brak pewnego mechanizmu na iOS). (Sprawdzić: schowek faktycznie czyszczony.)
- **Długie przytrzymanie (iOS)** — gest w UI (timer 500 ms) → `PRESS` chudym kanałem.
  (Sprawdzić: otwiera menu kontekstowe; nie koliduje z tap/swipe.)
- **Audyt dostępności iOS** — wspólny silnik WCAG (`@mdf/shared/a11y-audit`) + drzewo
  WDA + zrzut, bez wariantu 200%. Android nietknięty (33+203 testy zielone).
  (Sprawdzić: wyniki na realnych ekranach apki.)
- **Łapanie crashy/ANR** — Android: z logcatu `FATAL EXCEPTION`/`ANR in` **oraz
  natywne tombstone/SIGSEGV** (testy jednostkowe, 6); iOS: raporty go-ios
  (`crash ls`/`cp`, best-effort). Artefakt `kind:'crash'`, **podgląd w UI** (modal
  w „Artefaktach"). (Sprawdzić: realny crash w sesji; składnię `ios crash cp` per wersja go-ios.)
- **Czytnik SMS/OTP (Android)** — zakładka SMS w sterowaniu (`content query`
  content://sms/inbox, bez roota, przy karcie SIM), podświetlenie i kopiowanie kodu;
  za ustawieniem `sms.reader.enabled` (domyślnie off), `device:control` + audyt.
  (Sprawdzić: odczyt SMS na telefonie z kartą; włączyć flagę w Ustawieniach.)
- **Zdalne debugowanie Androida (adb + IDE/JDWP)** — naprawione trzy defekty, przez
  które sesja debug padała po ~30 min / przy zwolnieniu: keepalive (otwarte
  połączenie = praca, `userActivity` zamiast `data`, limit `REMOTE_DEBUG_MAX_HOLD_MS`),
  `stopRemoteDebug` (nie zwisa), zamknięcie mostu w `domknijUrzadzenie`
  (wygaśnięcie/rezerwacja). Dodatkowo: pula portów z reużyciem, admin nie podmienia
  kluczy właściciela, `status` z diagnostyką, `docs/pl/android-remote-debug.md`.
  (Sprawdzić na sprzęcie: `adb connect` + attach z Android Studio, breakpoint >30 min,
  zwolnienie, odpięcie/wpięcie telefonu. `adb reverse` z zasady nie działa.)

---

## Luka #1 — parytet iOS (Android ma, iOS nie ma). Największa tania wartość.

Najbliżej temu, co już działa — często przeniesienie istniejącej logiki/UI.

| Funkcja (Android ma) | Stan iOS | Wartość | Wysiłek | Oprzyj się na |
|---|---|---|---|---|
| **Drag „na żywo" w UI** (DOWN/MOVE/UP) | agent pomija 0x02–0x04 (jest tylko SWIPE i PRESS) | średnia (drag-and-drop) | średni (praca w agencie, nie samo UI) | `FBFastInputServer.m`, `PROTOCOL.md` |
| **Schowek get/set** (interaktywnie) | brak (czyszczenie przy sprzątaniu ✅ zrobione) | średnia (wklej OTP/URL) | średni (WDA pasteboard bywa kapryśny) | androidowa trasa `/clipboard` |
| **Szybsze wpisywanie tekstu** | per-klawisz WDA `/wda/keys` ~0,5 s | średnia (UX) | średni | — |
| **Zdalny dostęp (analog remote-adb)** → tunel remote-WDA/Appium | brak | wysoka (automatyzacja) | wysoki | androidowe remote-debug + klucze per-user; splata się z gridem (Luka #2) |

(Audyt dostępności iOS — ✅ zrobiony, do testów; patrz „Zrobione".)

**Świadomie odpuścić na iOS** (iOS tego nie daje bez jailbreaka, to nie luka):
wifi/bluetooth toggle, shell/pliki/forward, kamera-injection, reboot, screen-power.

**Znany trudny temat (nie teraz):** video H.264 zamiast MJPEG. CoreMediaIO video
re-enumeruje USB i zrywa tunel WDA. Ruszać tylko gdy fps MJPEG zacznie realnie
przeszkadzać.

---

## Luka #2 — net-new / wzmocnienia OBU platform (z rynku)

### Tanie wygrane (bazują na tym, co mamy)

1. **Rozszerzenie łapania wywrotek** (baza + natywne crashe + podgląd w UI ✅ zrobione —
   patrz „Zrobione"). Zostaje: `dumpsys dropbox` jako druga sieć bezpieczeństwa gdy
   logcat był wyłączony, oraz utwardzenie składni `ios crash cp` po weryfikacji na telefonie.
2. **Czytnik SMS/OTP (Android)** — ✅ zrobione (do testów), patrz „Zrobione". Pełna
   wartość dopiero z gridem automatyzacji (#11): programowy odczyt OTP w CI (w teście
   ręcznym alternatywą jest po prostu wejście w apkę Wiadomości przez podgląd).
3. **Bezpieczny reset danych aplikacji** (Android): `pm clear <pkg>` →
   `pm reset-permissions` → sprzątnięcie kont AccountManager i `/sdcard`; dla
   pewności reinstalacja. Mamy sprzątanie po sesji, ale apka zainstalowana przed
   sesją zostaje z powiązaniem urządzenia; `pm clear` kasuje klucze Keystore →
   wymusza ponowną rejestrację (pożądane między testerami). `ANDROID_ID`/SSAID
   przeżywa — pełny reset odcisku to reinstalacja albo osobni użytkownicy Androida.
4. **Interaktywny inspektor UI (tap-to-inspect).** Demon `packages/uidump` już
   utrzymuje szybkie drzewo `UiAutomation`; nałożyć prostokąty `bounds` na kanwę
   scrcpy. iOS: drzewo z `WDA /source` (uwaga: ~6 s latencji). Granice: `FLAG_SECURE`.

### Średnie zakłady

5. **Zsynchronizowany replay sesji (wideo + dziennik akcji).** Mamy już i nagranie
   MP4, i dziennik akcji (NDJSON ze znacznikami czasu) — ale osobno. Złożyć w jeden
   odtwarzacz: wideo + oś czasu zdarzeń (tap/swipe/press/tekst), klik w zdarzenie
   przewija film. Surowe artefakty → gotowy, współdzielony repro błędu. Czysto
   frontend nad tym, co już produkujemy. Granica: FLAG_SECURE czerni klatki, ale
   ślad akcji zostaje.
6. **Nakładka wydajności.** `dumpsys gfxinfo <pkg> framestats` (FPS/jank),
   `meminfo`, `top`, `netstats` próbkowane ~1 Hz na wykres. Mamy kondycję
   (bateria/temp/pamięć); to dokłada metryki czasu działania łapiące regresje.
   HeadSpin robi z tego całą kategorię premium (130+ KPI). iOS trudniej (instruments).
7. **Przełącznik lokalizacji / języka / strefy / czcionki** (Android). Per-apkę
   `cmd locale set-app-locales <pkg> --locales <bcp47>` (Android 13+), strefa,
   `font_scale`, `wm density`. Apki wrażliwe na formaty walut/dat.
8. **Regresja wizualna / screenshot-diff.** Mamy screenshoty; dołożyć baseline +
   diff percepcyjny. Bardziej funkcja automatyzacji niż ręcznej farmy.
9. **MCP server nad API sterowania** — agent AI (Claude Code/Cursor) prowadzi
   realne urządzenie i pisze testy. Dominujący trend 2025-26 (KaneAI, Maestro MCP,
   appium-mcp, Mobile MCP). Tanio na istniejącym REST (acquire/input/inspector/
   screenshot już są), a wprost gra przewagą: „agent testuje na prawdziwym telefonie
   zdającym RASP". Strategicznie wysoka wartość za niski-średni nakład.

### Zakłady strategiczne (większy nakład, największa wartość długoterminowo)

10. **Symulacja warunków sieci — na łączu, nie na telefonie.** Funkcja, którą mają
   wszyscy komercyjni, a której nie mamy. Bez roota `tc`/`iptables` na telefonie
   nie zadziała, a proxy blokuje pinning utwardzonej apki. Właściwe podejście: `tc netem` /
   Network Link Conditioner na uplinku telefonu (host/AP) — prawdziwe opóźnienie/
   straty/pasmo, **niewidoczne dla RASP, działa na każdej apce** (jedyna sieciówka
   działająca przeciw utwardzonej apce). iOS ma NLC (device-wide). Wersja „na już": offline/
   Wi-Fi/dane przez `svc wifi|data` (Android, mamy).
11. **Hostowany endpoint Appium/WebDriver + REST do przydziału/zwalniania urządzeń
   dla CI.** Automatyzacja to główny powód, dla którego organizacje kupują farmy, i
   największy wyróżnik płatny (BrowserStack/Sauce/LambdaTest sprzedają grid +
   orkiestrację). Fundament mamy (zdalne ADB + klucze per-user → Appium/UiAutomator2/
   Espresso/Maestro po ADB działają; tabela `deviceQueue` istnieje bez trasy);
   brakuje zarządzanego grida i programowego przydziału. Dla iOS wymaga tunelu
   remote-WDA (parytet z Luki #1). Odblokowuje skalę poza testy ręczne; dopiero po
   tym ma sens dashboard obserwowalności testów (flaky, Quality Gates).

## Czego świadomie nie robić

- **Wstrzykiwanie biometrii** — niemożliwe na realnym telefonie bez roota (TEE/
  Secure Enclave). Automatyzować fallback PIN-em.
- **MITM pinningu / HAR utwardzonej apki** — patrz „uczciwa koperta". Żaden
  konkurent tego nie robi na czystym urządzeniu.
- **Mock GPS dla apek wrażliwych** — wykrywalny, blokowany. OK dla apek konsumenckich.
- **Rootowanie / jailbreak** — zabija przewagę.

## Do przeanalizowania (zdalny debug Androida — kolejny krok)

Wynik analizy toru remote-adb; wymaga decyzji/pomiaru, nie jest pilne:
- **`acquire-any` dla debugowania** — `POST /devices/acquire-any` `{model?,sdk?,abi?,pool?, remoteDebug:true}`: „daj mi dowolny wolny telefon do debugowania", zwraca sesję + `adb connect`. Do reużycia: warunek widoczności, rezerwacje, atomowy zamek z `/:serial/control` — po wyciągnięciu logiki przejęcia do `services/allocation.service.ts`. Bez kolejki (brak wolnego = 409); tabela `device_queue` zostaje nieużyta.
- **`features=` w banerze CNXN mostu** — dziś most daje legacy `shell:` (bez `shell_v2`): install leci wolniejszą ścieżką, brak kodów wyjścia/stderr. Nadpisanie `_deviceId()` adbkita wartościami z `host-serial:<serial>:features` dałoby `shell_v2`/strumieniowy install/`abb_exec` → szybszy deploy z Android Studio. Do tego `-s <serial>` przy `pkill -f app_process` w `index.ts` (dziś bez `-s` rusza cudze procesy na wspólnym hoście).
- **Podgląd WebView przez `chrome://inspect` (HTTP/WS bez MITM)** — gdy apka ma `setWebContentsDebuggingEnabled(true)` (debug-buildy; release produkcyjny nie), DevTools przez most remote-adb pokazuje ruch HTTP i ramki WebSocket WebView **na poziomie aplikacji, już po TLS** — więc pinning nie przeszkadza i nie trzeba CA. Do przeanalizowania: czy most przenosi socket `localabstract:webview_devtools_remote_<pid>` (powinien — to zwykły `adb forward`), ergonomia (wystawić gotowy URL DevTools / „otwórz inspekcję WebView" zamiast ręcznego `chrome://inspect`), i granice (dotyczy tylko WebView, nie natywnego OkHttp; zależy od debuggowalności WebView). Komplement do logcatu (własne logi sieci apki) — patrz też `docs/pl/android-remote-debug.md`.

## Do przeanalizowania (dziennik akcji — kolejne kroki)

Dziennik `actions` zapisuje już trafiony element z drzewa (Android: `package`,
`hint`, `enabled`, `bounds`, `resourceId`/`text`/`description`; iOS: `enabled`,
`bounds`, `name`/`text`). Pełniejszy obraz *co* klikam jest — zostają trzy rzeczy
„na przyszłość", niepilne:

- **Widok dziennika w aplikacji (czytelna oś kliknięć).** Dziś `actions` tylko
  się pobiera jako NDJSON (`Artifacts.tsx` → `.jsonl`), nie ma podglądu. Wartość:
  oś/tabela „godzina → akcja → element (nazwa/pakiet/ekran)" wprost w MDF, zamiast
  surowego pliku. Do reużycia: modal podglądu jak przy crashach (`Artifacts.tsx`),
  parser NDJSON po stronie web. Łączy akcję z linią wzbogacenia po `id`.
- **Pełniejszy obraz GESTU (nie tylko elementu).** Android odrzuca dziś `move`
  (`recorder.ts` → `zeSterowania`), więc swipe wygląda jak down+up bez kierunku,
  a long-press nie jest rozróżniany (iOS już go znaczy `longPress`). Do zrobienia:
  klasyfikacja gestu (tap / long-press / swipe + kierunek/dystans / double-tap)
  spójnie na obu platformach, z progami czasu i odległości. To „co zrobiłem",
  komplement do „co kliknąłem".
- **Harness testowy recordingu iOS.** `provider-ios/src/recording.ts` nie ma
  testów, a nazywanie elementu (`nazwij`) jest `void`-async bez uchwytu do
  `await` — deterministyczny unit test (wstrzyknięte drzewo → asercja pól
  `bounds`/`enabled`/redakcja) wymaga drobnego refaktoru, żeby dało się poczekać
  na dopisanie linii przed `stopRecording`. Dziś iOS pokrywa typecheck + parytet
  logiki z androidowym `namer`/`recorder`.

## Na start (najwięcej wartości na jednostkę wysiłku)

**Zrobione — czeka na testy na sprzęcie** (patrz „Zrobione"): bezpieczeństwo
strumienia iOS, sprzątanie sesji iOS, long-press iOS, **audyt dostępności iOS**,
**łapanie crashy/ANR**. Najpierw potwierdzić je na farmie, potem domykać resztę.

**Quick wins (zostają):** czytnik SMS/OTP (Android), drag „na żywo" na iOS
(wymaga pracy w agencie), rozszerzenie wywrotek (#1: natywne crashe, utwardzenie iOS).

**Zakłady strategiczne (tygodnie):** symulacja sieci na łączu (#10), MCP server
(#9 — najwyższy stosunek wartości strategicznej do wysiłku), grid Appium +
przydział urządzeń (#11) z tunelem remote-WDA dla iOS.
