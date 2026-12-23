# Wsparcie iOS — projekt i plan wdrożenia

[English](../en/ios-support.md) · **Polski**

Projekt drugiej platformy: **sterowanie telefonem iPhone/iPad analogicznie do
Androida** (podgląd na żywo + wejście), wpięte w istniejącą farmę. Dokument jest
planem, nie zobowiązaniem: mówi, **co ponownie wykorzystać** z tego, co już mamy,
**co dobudować**, i **czego iOS nie pozwala obejść**.

Wnioski z rozeznania rynku (Sauce/BrowserStack/HeadSpin, open-source: Sonic,
GADS, ws-qvh, go-ios, idb) zestawione z realiami naszego przypadku: **prawdziwe
telefony, bez jailbreaka, aplikacja utwardzona**.

---

## 0. Stan wdrożenia — plan vs rzeczywistość (aktualizacja)

Poniższe fazy powstały **przed** budową. To, co faktycznie stoi (paczka
`@mdf/provider-ios` + `packages/ios-agent`, sesje serwera `routes/ios.ts`, ekran
`web/IosControl.tsx`), i gdzie rzeczywistość zmieniła plan:

| Założenie planu | Jak wyszło w praktyce |
|---|---|
| Tunel iOS 17+ = **RemoteXPC z rootem** | **Userspace, BEZ roota** (`ENABLE_GO_IOS_AGENT=user`, `ios tunnel start --userspace`) — obalone. |
| Obraz przez **QVH/H.264** (Faza 3) | **QVH zablokowany** (libusb/gousb vs macOS 26). Realny tor: **MJPEG z WDA** (30 fps), front `<img>`. To interim, nie cel. |
| Wejście: WDA → idb → własny agent (Faza 6) | Od razu **chudy kanał FastInput** — fork WDA (`FBFastInputServer`, binarny, trwałe połączenie), `iproxy`. WDA po HTTP tylko do zdrowia/MJPEG/sesji. |
| Pre-instalacja WDA ręczna (Faza 0) | **Zero-touch**: provider sam instaluje WDA (`xcodebuild test`, gdy runnera brak; potem lekkie `ios runwda`), stały przydział portów per udid. Wymaga `WDA_TEAM`. |
| Routing per-provider (Faza 1) + rejestracja (Faza 2) | **Gotowe**: `apiBaseUrl` + `providerBaseFor`, `platform:'ios'` w Redis, telefon we wspólnej puli. |
| Sesje iOS (Faza 4) | **Gotowe**: `acquire`/`release` + strażnik własności w `routes/ios.ts`. |

Szczegóły techniczne i pułapki: `packages/provider-ios/AGENTS.md` i `README.md`.
Reszta dokumentu (fazy 3/6/7, QVH, idb, gęstość) to **plan docelowy** — nadal aktualny
kierunek, do którego MJPEG/FastInput są mostem.

---

## 1. Realia iOS, które przesądzają projekt

Na Androidzie scrcpy robi jednym narzędziem obraz **i** wejście, na Linuksie. iOS
to dwie osobne, zamknięte warstwy plus twardy warunek sprzętowy:

- **Mac w pętli jest nieunikniony.** WebDriverAgent (warstwa wejścia) trzeba
  zbudować i podpisać w Xcode, a od **iOS 17+** usługi deweloperskie chowają się
  za tunelem RemoteXPC/RSD, który na Windows/Linux nie działa niezawodnie —
  nowoczesny iPhone realnie wymaga **hosta macOS**. Provider iOS = **Mac mini**.
- **Dwie warstwy zamiast jednej:**
  - **Obraz** — protokół QuickTime screen-mirroring po USB (H.264 kodowany
    sprzętowo na telefonie), „wydłubywany" narzędziem typu QVH.
  - **Wejście** — WebDriverAgent (XCUITest) albo idb (HID). Jedyna droga bez
    jailbreaka.
- **Podpisy wygasają.** Darmowe Apple ID → profil ważny 7 dni. **Płatne konto
  Apple Developer ($99/rok) → rok.** W farmie: płatne, plus automat do
  przepodpisywania.
- **Prywatne API na utrzymaniu.** Warstwa wejścia i tunel pękają na każdej dużej
  wersji iOS (17/18/26). To koszt stały, nie jednorazowy.
- **`FLAG allowsScreenCapture` / DRM** — tak jak `FLAG_SECURE` na Androidzie,
  ekrany chronione (apki wrażliwe!) mogą wyjść czarne w przechwycie. Projektować z tym,
  oznaczać „ekran chroniony", nie zgłaszać jako awarię.

**Wniosek:** to nie „dodanie sterownika", tylko **druga platforma z własnym
hostem (Mac), łańcuchem podpisów i stackiem**. Dlatego plan jest fazowy, a
pierwszy krok to mierzalny PoC na jednym telefonie — zanim padnie decyzja o
pełnej integracji.

---

## 2. Zasada naczelna: maksymalnie ponownie użyć tego, co jest

Największa dobra wiadomość: **warstwa obrazu iOS jest bardzo blisko naszego
scrcpy**, a najdroższy element podglądu już mamy.

Co przenosi się wprost:

| Element, który mamy | Jak posłuży iOS |
|---|---|
| **Dekoder H.264 w przeglądarce** (`ScreenViewer`, WebCodecs) | QuickTime i scrcpy to oba H.264 Annex B — po znormalizowaniu ramek front dekoduje iOS tym samym kodem |
| **Ramkowanie WS** `[type:u8][pts:u64be][dane]` (`scrcpy-stream-parser`) | provider iOS oddaje obraz w tym samym formacie — front nie musi wiedzieć, że to iPhone |
| **Bilet strumienia** (Redis, jednorazowy, TTL) | bez zmian — dotyczy każdego providera |
| **Model hub + provider + wspólny Redis** | provider iOS rejestruje się identycznie; telefony wpadają do **tej samej puli** |
| **Kształt `DeviceWorker`** (jeden na urządzenie, `streamUrl` z własnym hostem, heartbeat, leniwy start) | provider iOS ma bliźniaczy cykl życia workera |
| **Sesje, rezerwacje, RBAC, audyt, pule** | warstwy serwera są platform-agnostyczne — działają na iOS bez zmian |
| **Lista urządzeń, dashboard** | te same, plus znacznik platformy (mamy już `formFactor` telefon/tablet — dokładamy iOS/Android) |

Co trzeba **dobudować od zera**: provider iOS (go-ios + QVH + WDA/idb), routing
komend per-provider na serwerze, platform-świadomy zestaw zakładek we froncie.

---

## 3. Architektura docelowa

```
Przeglądarka (istniejąca aplikacja web)
   │  UI, lista, sesje — bez zmian
   │  podgląd: WS H.264 wprost do providera (jak dziś)
   ▼
Serwer (@mdf/server, zdalny)  ── wspólny Redis ──┐
   │  routing komend PER-PROVIDER (nowość)         │ rejestracja urządzeń
   ▼                                               │ (pub/sub, jak dziś)
Provider Android (Linux, adb+scrcpy)  ────────────┤
Provider iOS (Mac mini)  ─────────────────────────┘
   ├─ go-ios: lista urządzeń, tunel iOS17+, install/launch WDA
   ├─ QVH: QuickTime H.264 po USB  →  WS do przeglądarki
   └─ WDA (:8100) / idb: wejście (tap/swipe/type)  ← komendy z serwera
```

Kluczowe: **podgląd leci przeglądarka → provider bezpośrednio** (jak dziś przy
scrcpy), więc Mac mini musi być osiągalny w sieci dla przeglądarek widzów —
dokładnie ten sam warunek co przy pomyśle „telefon na laptopie testera"
(patrz `dalszy-rozwoj.md` i analiza topologii). Na jednej LAN/VPN: OK.

### Gęstość: ~10 telefonów na jednego Maca

Cel: **~10 iPhone'ów na jeden Mac mini**. To realne i zgodne z naszą
architekturą — provider to jeden proces z **N workerami, po jednym na urządzenie**
(dokładnie jak provider Androida: każdy worker ma własny `wsPort` 28004+). Provider
iOS obsługuje 10 workerów, każdy z własnym QVH + WDA + tunelem. Czyli „10 na Maca"
to sprawa **sprzętu i konfiguracji**, nie przeprojektowania aplikacji.

Co decyduje przy tej gęstości (limitem **nie jest CPU** — wideo to skompresowany
H.264, enkod robią telefony, Mac tylko przekazuje):

- **Zasilany hub USB, jeden telefon na port.** To jest *ta* rzecz. Hub
  *bus-powered* resetuje się pod obciążeniem i pociąga telefony za sobą (znane
  odpięcia już przy 5 telefonach na słabym hubie). Potrzebny **powered hub** z
  realnym zasilaniem do ładowania pod obciążeniem.
- **Tunele iOS 17+ — najkruchsza warstwa.** Każde urządzenie = własny tunel
  RemoteXPC (root na Macu). 10 tuneli działa, ale to element do **pilnowania i
  auto-restartu** (demon + monitoring). Główne ryzyko operacyjne, nie moc Maca.
- **Strojenie macOS**: podnieść limit otwartych plików (`launchctl limit maxfiles`
  — WDA jest „plikożerne"), **wyłączyć usypianie**, telefony zaufane/supervised.
- **Zasilanie i ciepło**: 10 telefonów kodujących ekran + WDA grzeje się —
  wentylacja i zasilanie z huba, nie z baterii.
- **Sieć**: ~10 strumieni H.264 z Maca to kilka–kilkanaście Mbps (zwykle ≤1 widz
  na telefon) — gigabit na Mac mini z zapasem.

Sufit: USB robi się głównym problemem dopiero **powyżej ~20 urządzeń** — 10 jest
wyraźnie pod nim. Skala przemysłowa istnieje (Agoda: 200 Mac mini do iOS CI),
więc „N telefonów na Maca" to standard, nie egzotyka.

---

## 4. Warstwa obrazu — „jak najszybciej"

> **AKTUALIZACJA (weryfikacja na sprzęcie, macOS 26):** natywne przechwytywanie
> przez **CoreMediaIO/AVFoundation NIE DZIAŁA na macOS 26** — iPhone nie pojawia
> się jako urządzenie wideo, nawet z `kCMIOHardwarePropertyAllowScreenCaptureDevices`
> ustawionym in-process (sprawdzone: ffmpeg avfoundation, AVFoundation
> DiscoverySession, surowe CoreMediaIO). Apple usunął/zmienił wtyczkę DAL robiącą
> handshake QuickTime. **Wniosek: obraz idzie przez QVH** (poniżej), który sam robi
> handshake przez libusb, więc nie zależy od CoreMediaIO. Interim na już: MJPEG z WDA.

Cel: opóźnienie klasy scrcpy (dziesiątki ms), nie MJPEG (setki ms).

- **Źródło:** protokół QuickTime po USB → **QVH** (`quicktime_video_hack`).
  Referencja pod nasz model: **NetrisTV/ws-qvh** — streaming ekranu iOS po
  WebSocket (ta sama ekipa co ws-scrcpy). H.264 sprzętowy, ~<30 ms, do 60 fps,
  z audio (bonus — podgląd iOS może mieć dźwięk).
- **Adapter do naszego formatu:** provider iOS parsuje NAL-e z QVH i **przepakowuje
  je w istniejące ramki WS** (`PACKET_CONFIG`/`KEYFRAME`/`DELTA` + `pts`), tak by
  `ScreenViewer` dekodował je bez zmian. To najważniejszy punkt styku — cała
  reszta podglądu (kanwa, skalowanie, reconnect, bilet) jest już nasza.
- **Fallback:** MJPEG (WDA `:9100` albo `go-ios screenshot`) — prościej uruchomić,
  ale wyższe opóźnienie i CPU. Tylko na wypadek problemów z QVH; nie cel.

Status QVH: stabilny na macOS, na Linuksie „działa, ale trudno" — co i tak nie
ma znaczenia, bo host jest Makiem.

---

## 5. Warstwa wejścia — kolejność, nie jeden strzał

Projektujemy **abstrakcję backendu wejścia** w providerze (`WejscieBackend`), żeby
podmieniać implementację bez ruszania reszty:

```
interface WejscieBackend {
  tap(x, y); swipe(od, do, czas); dotknij(down|move|up, x, y, palec);
  wpiszTekst(s); klawisz(home|volume±|lock); orientacja(); ...
}
```

Kolejność wdrażania (od najprostszego do najszybszego):

1. **WDA** (`:8100`, XCUITest) — standard rynkowy, najlepiej udokumentowany.
   Wystarcza do sterowania ręcznego. Optymalizacje od razu: **pre-instalacja WDA**
   (pomijamy `xcodebuild`, ~15 s startu), **wyłączenie `waitForQuiescence`**,
   trzymanie procesu „ciepłym", trwałe połączenie zamiast żądania na tap.
2. **idb** (Meta) — wstrzykiwanie na poziomie **HID**, niższe opóźnienie niż WDA,
   niezależne od cyklu życia apki. Meta migruje z WDA właśnie na idb. Podmiana
   backendu, gdy WDA okaże się za wolne w gestach.
3. **Własny chudy agent XCTest** (binarny protokół + `IOHIDEvent` digitizer +
   współdzielony z torem wideo) — **dopiero gdy pomiar** pokaże, że idb dalej jest
   wąskim gardłem, a wideo/sieć już nie. Realny, ale to prywatne-API-na-utrzymaniu
   i **nie zdejmuje Maca/podpisów/tunelu** (agent i tak jest bundlem XCTest).

Ważne: „milisekundy" dotyczą **wejścia na urządzeniu**. Odczuwalna pętla i tak jest
zdominowana przez **wideo (enkod+sieć+dekod)** i topologię (zdalny serwer = skok
WAN). Najpierw dopnij szybkie wideo i lokalność sieci, potem wejście.

---

## 6. Prerekwizyt serwerowy: routing komend per-provider

Dziś serwer forwarduje **wszystkie** komendy urządzeń na jeden sztywny
`env.PROVIDER_API_URL` (zakłada jednego providera). Provider iOS to **drugi
provider na innym hoście (Macu)** — bez tego routingu jego komendy trafiałyby do
providera Androida.

Zmiana (odblokowuje też „telefon na laptopie testera"):

- Provider **ogłasza swój adres API** w heartbeacie (dokładnie jak już ogłasza
  `streamUrl`) — nowe pole, np. `apiBaseUrl`.
- Serwer **zapisuje je per-urządzenie/per-provider** (mamy kolumnę `providerId`;
  dokładamy adres) i forwarduje na **adres providera tego urządzenia**, nie na
  globalny env.
- `env.PROVIDER_API_URL` zostaje jako domyślka dla setupu jednomaszynowego
  (zgodność wstecz).

To zmiana **skupiona w warstwie forwardowania serwera** + jedno pole u providera.
Rusztowanie (`providerId`, per-urządzeniowy `streamUrl`, `externalHost`) już jest.

---

## 7. Mapa funkcji: co 1:1, co inne, co odpada

| Funkcja (Android dziś) | iOS |
|---|---|
| Lista/pula, sesje, rezerwacje, RBAC, audyt | **1:1** (serwer platform-agnostyczny) |
| Podgląd na żywo (H.264) | **1:1** po adapterze QVH→nasze ramki |
| Tap / swipe / długie przytrzymanie / tekst | **odpowiednik** przez WDA/idb |
| Klawisze sprzętowe | **inne** — iOS ma tylko Home/Volume/Lock (WDA) |
| Zrzut ekranu | WDA/`go-ios screenshot` |
| Instalacja aplikacji | **`.ipa`** (podpisany!) przez go-ios/ideviceinstaller — nie `.apk` |
| Restart | `go-ios`/idevicediagnostics reboot |
| Orientacja | WDA |
| Schowek | WDA (ograniczone) |
| Nagranie sesji | **łatwiejsze** — QVH i tak daje H.264 (+audio) do zapisu |
| `adb shell` / Powłoka | **odpada** — brak odpowiednika bez jailbreaka |
| Logcat | **inne** — `idevicesyslog`/os_log przez go-ios |
| Dostępność (skala czcionki, TalkBack…) | **inny model** — iOS Accessibility; częściowo przez WDA, częściowo brak |
| Pliki (`/sdcard`) | **odpada/ograniczone** — sandbox aplikacji, `afc` tylko dla własnych |
| Zdalny debug (ADB reverse/forward) | **inne** — brak; ewentualnie tunel usług |
| Inspektor UI (drzewo `UiAutomation`) | **odpowiednik** — `source` z WDA (drzewo XCUITest) |

Wniosek dla frontu: zakładki muszą być **świadome platformy** — na iOS chowamy
Android-only (Powłoka, Pliki, część Dostępności, ADB reverse), a to co ma
odpowiednik podłączamy pod inny backend.

---

## 8. Zmiany w danych i na serwerze

- **`devices.platform`** — kolumna już istnieje, ale `device-subscriber.ts` przy
  wstawianiu **wpisuje na sztywno `'android'`**. Provider ma podawać platformę,
  a subscriber ją przepisywać (`state.platform ?? 'android'`).
- **Adres API providera** — nowe pole (per-provider albo per-urządzenie), do
  routingu z §6.
- **Właściwości sprzętu** — te same kolumny (`model`, `osVersion`, `sdkVersion`→
  wersja iOS, `displayWidth/Height`, `formFactor`) wypełnia provider iOS z go-ios
  (`ProductType`, `ProductVersion`, rozmiar ekranu). Reguła „nie nadpisuj dobrego
  odczytu nullem" działa tak samo.
- Reszta serwera (sesje, bilety, audyt, ustawienia) — bez zmian.

---

## 9. Zmiany we froncie

- **Znacznik platformy** na liście i w `DeviceControl` (mamy już znaczniki
  telefon/tablet — dokładamy iOS/Android; ten sam wzorzec).
- **`DeviceControl` platform-aware**: zestaw zakładek zależny od `device.platform`
  (mapa z §7). Podgląd i mapowanie gestów myszy→wejście — wspólne; backend inny.
- **Mapowanie gestów** myszy/dotyku na komendy WDA/idb (współrzędne wideo →
  punkty ekranu) — analogiczne do dzisiejszego kodu scrcpy touch, inny odbiorca.
- Reszta (logowanie, nawigacja, feedback, ustawienia) — bez zmian.

---

## 10. Plan fazowy

Każda faza ma cel i **kryterium wyjścia** (co musi zadziałać, żeby przejść dalej).

**Faza 0 — Fundament (sprzęt/konto).**
Mac mini, konto Apple Developer, telefon(y) testowy z Developer Mode. **Zasilany
hub USB** (jeden port na telefon) — od początku, bo gęstość testujemy wcześnie.
Strojenie macOS: `launchctl limit maxfiles`, wyłączone usypianie, telefony zaufane.
Pipeline: go-ios (lista, `tunnel start` jako usługa **per-urządzenie**, z
monitoringiem/auto-restartem), zbudowany i **pre-zainstalowany WDA**, automat
przepodpisywania.
*Wyjście:* z Maca widać telefon(y), tunele stoją, WDA startuje bez `xcodebuild`.

**Faza 1 — Routing komend per-provider (serwer).**
Provider ogłasza `apiBaseUrl`; serwer forwarduje per-urządzenie. Platform-agnostyczne.
*Wyjście:* komenda do urządzenia trafia do właściwego providera (test z drugim
providerem Android na innym hoście). Odblokowuje też „laptop testera".

**Faza 2 — Szkielet providera iOS + rejestracja.**
Nowa paczka `@mdf/provider-ios` (albo tryb istniejącego providera). go-ios →
odczyt urządzeń → publikacja do wspólnego Redis z `platform:'ios'`. Poprawka
`device-subscriber` (platforma z providera).
*Wyjście:* iPhone **pojawia się we wspólnej puli/liście** z modelem i wersją iOS
(bez podglądu i sterowania).

**Faza 3 — Obraz (największa synergia).**
QVH/ws-qvh → adapter do naszych ramek WS → istniejący `ScreenViewer`.
*Wyjście:* **podgląd na żywo iPhone'a w naszej aplikacji**, zmierzone opóźnienie
i fps. To moment „widać, że działa".

**Faza 4 — Wejście (WDA) + sesje.**
Abstrakcja `WejscieBackend` z backendem WDA. Przejęcie/zwolnienie sesji dla iOS.
Mapowanie gestów we froncie. Optymalizacje WDA (bez quiescence, ciepły proces).
*Wyjście:* **klikanie/przeciąganie/pisanie na iPhonie z przeglądarki**.

**Faza 5 — Parytet, gdzie się mapuje.**
Zrzut ekranu, instalacja `.ipa`, restart, orientacja, inspektor (drzewo WDA).
Front: platform-świadome zakładki (chowanie Android-only).
*Wyjście:* iOS użyteczny do testów ręcznych na równi z Androidem w zakresie z §7.

**Faza 6 — Wydajność wejścia (opcjonalna).**
Podmiana backendu na **idb (HID)**; pomiar. Własny agent XCTest tylko jeśli
pomiar tego wymaga.
*Wyjście:* opóźnienie wejścia w pojedynczych–kilkunastu ms na urządzeniu.

**Faza 7 — Hartowanie / utrzymanie.**
Automat przepodpisywania WDA przed wygaśnięciem, odporność tunela (usługa,
restart), obsługa nowych wersji iOS, monitoring żywotności (WDA/tunel/QVH).
*Wyjście:* farma iOS stoi bez ręcznego dłubania między wersjami/tygodniami.

---

## 11. Ryzyka, koszty, decyzje

**Koszty stałe**
- **Mac mini** — cel **~10 telefonów na jednego** (patrz §3, „Gęstość"). Limitem
  jest USB/zasilanie/tunele, nie CPU; sufit ~20/Mac. Przy większej flocie: kolejne
  Maki (każdy = osobny provider w tej samej puli).
- **Zasilany hub USB** (jeden port na telefon) + zasilanie/wentylacja floty.
- **Apple Developer $99/rok** (inaczej przepodpisywanie co 7 dni).
- **Utrzymanie prywatnego API** — czas inżyniera przy każdej dużej wersji iOS.

**Ryzyka**
- **Gęstość (USB/tunele)**: przy ~10/Mac decyduje zasilany hub i stabilność 10
  tuneli iOS 17+ na jednym Macu — najkruchsza warstwa. Bus-powered hub pod
  obciążeniem odpina telefony. Mitygacja: powered hub, tunel jako usługa z
  auto-restartem, monitoring żywotności; skalować liczbę telefonów w PoC.
- **Churn iOS** (17/18/26): tunel/WDA/QVH pękają — Faza 7 to nie luksus.
- **Topologia sieci**: podgląd idzie wprost przeglądarka→Mac. Zdalny serwer +
  widzowie po internecie → potrzebny VPN albo pośredniczenie strumienia przez
  serwer (większa zmiana). To samo ograniczenie co przy „laptopie testera".
- **`FLAG allowsScreenCapture`/DRM**: ekrany utwardzonych apek mogą wyjść czarne — jak
  `FLAG_SECURE`. Oznaczać, nie zgłaszać jako błąd.
- **Podpis/provisioning**: wygaśnięcie profilu = martwe WDA. Automat + monitoring.

**Decyzje do podjęcia przed Fazą 0**
1. **Ile telefonów iOS** na start (przesądza liczbę Maców).
2. **Konto Apple Developer** — organizacyjne czy indywidualne.
3. **Zakres parytetu** — czy celujemy w „podgląd + podstawowe sterowanie", czy w
   pełną mapę z §7.
4. **Wejście**: start na WDA (szybciej dowieziemy) czy od razu idb (niżej, ale
   więcej roboty na starcie). Rekomendacja: **WDA → zmierz → idb, jeśli trzeba**.

---

## 12. Pierwszy krok: mierzalny PoC (jeden telefon)

Zanim padnie decyzja o pełnej integracji — **PoC poza kodem farmy**:

1. Mac mini + go-ios `tunnel start` + pre-zainstalowany WDA.
2. ws-qvh → podgląd w przeglądarce; podłącz pod nasz `ScreenViewer` (adapter ramek).
3. WDA tap/swipe/type sterowane myszą.
4. **Zmierz**: opóźnienie obrazu (klatka→ekran), opóźnienie wejścia (klik→reakcja),
   fps, stabilność WDA/tunela przez kilka godzin.
5. **Skaluj liczbę telefonów** (1 → 4 → 10 na tym samym Macu, przez zasilany hub) i
   szukaj, gdzie *u Was* pojawia się pierwszy ból USB/tunela/zasilania — to
   przesądza, ile telefonów na Maca faktycznie utrzymacie.

Wynik PoC (liczby + lista bólu + realna gęstość) jest **wejściem do decyzji**, czy
i w jakim zakresie robić Fazy 1–7. Nic w kodzie farmy nie rusza się do czasu tej
decyzji.

---

## Odnośniki

- QVH — `github.com/danielpaulus/quicktime_video_hack`
- ws-qvh (WS streaming ekranu iOS) — `github.com/NetrisTV/ws-qvh`
- go-ios — `github.com/danielpaulus/go-ios`
- idb (HID) — `github.com/facebook/idb`
- pymobiledevice3 (tunel iOS 17+) — `github.com/doronz88/pymobiledevice3`
- Sonic (referencja hub+provider iOS) — `github.com/SonicCloudOrg`
- GADS — `github.com/shamanec/GADS`
