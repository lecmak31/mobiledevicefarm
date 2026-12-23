# Chudy kanał wejścia iOS (Fast Input) — dodatek do WebDriverAgent

Nasze „chude WDA": **nie** przepisujemy WebDriverAgent od zera, tylko forkujemy
oficjalny **appium/WebDriverAgent** i doklejamy mały binarny kanał wejścia dla
**gorącej ścieżki** (tap / swipe / long-press). Reszta WDA (HTTP) zostaje do
**zimnej ścieżki**: uruchamianie apek, drzewo elementów/inspektor, zrzut ekranu,
orientacja — tam opóźnienie nie ma znaczenia.

Dlaczego tak: opóźnienie, które chcemy zabić, siedzi w warstwie HTTP/JSON WDA +
oczekiwaniu na „quiescence". Nasz kanał to omija — trwałe gniazdo TCP + binarny
protokół + **to samo prywatne API zdarzeń**, które WDA już linkuje
(`XCPointerEventPath` + `XCSynthesizedEventRecord` +
`-[XCUIDevice eventSynthesizer]`). Zysk na opóźnieniu bez własnego, nowego
prywatnego API i bez przejmowania utrzymania przy nowych iOS (to zostaje po
stronie forka WDA).

> **Podgląd ekranu to osobna warstwa** — nie ten dodatek. Obraz na żywo idzie
> przechwytem H.264 z iPhone'a po USB (na Macu natywnie przez CoreMediaIO;
> alternatywa: QVH). Patrz `notes/pl/ios-support.md` §4. Ten pakiet dotyczy tylko
> **wejścia**.

## Status: v0, do zbudowania i zmierzenia

- **Kod** — kompletny szkielet gorącej ścieżki: TAP, SWIPE, PRESS, TEXT,
  BUTTON(home), INFO + host-side klient.
- **Zweryfikowane z kodu WDA** — symbole i recepta syntezowania zdarzeń pochodzą
  wprost z appium/WebDriverAgent (te same wywołania).
- **NIEzweryfikowane na urządzeniu** — nic z tego nie było u nas skompilowane ani
  uruchomione (brak Maca w środowisku, w którym powstało). Pierwszy build i
  pomiary robisz Ty; niżej dokładnie jak.
- **Jeszcze nie zrobione** (kolejne kroki po udanym v0): DOWN/MOVE/UP na żywo
  (płynny drag przez stan trwały zdarzenia — eksperymentalne, patrz
  `PROTOCOL.md`), klawisze Volume/Lock (brak publicznego API), orientacja z hosta.

## Zawartość

```
packages/ios-agent/
  README.md                          — ten plik
  PROTOCOL.md                        — binarny protokół (host ↔ agent)
  WebDriverAgentLib/
    FBFastInputServer.h/.m           — dodatek do wrzucenia do forka WDA
  host/
    thin-input-client.mjs            — klient providera (WejscieBackend) + smoke-test
```

## Krok po kroku

### 1. Fork WDA

```bash
gh repo fork appium/WebDriverAgent --clone
cd WebDriverAgent
```

### 2. Wrzuć dodatek do targetu WebDriverAgentLib

Skopiuj oba pliki do źródeł biblioteki forka i dodaj je do targetu
`WebDriverAgentLib` w Xcode (przeciągnij do projektu albo dodaj w
„Build Phases → Compile Sources"):

```bash
cp packages/ios-agent/WebDriverAgentLib/FBFastInputServer.{h,m} \
   WebDriverAgent/WebDriverAgentLib/
```

Plik jest **samowystarczalny** — deklaruje prywatne API lokalnie, więc nie zależy
od ścieżek nagłówków forka.

### 3. Wystartuj serwer przy rozruchu WDA

Dołóż **jedną linię** tam, gdzie WDA startuje swój serwer HTTP — np. w
`WebDriverAgentLib/Routing/FBWebServer.m` w `-startServing`, albo w metodzie
runnera `UITestingUITests`:

```objc
#import "FBFastInputServer.h"
// ...
[[FBFastInputServer sharedServer] startOnPort:8300 error:nil];
```

Serwer żyje w tym samym procesie XCTest co WDA, więc `-[XCUIDevice
eventSynthesizer]` działa w tym samym kontekście.

### 4. Zbuduj i podpisz (Twój Mac + konto)

```bash
xcodebuild build-for-testing \
  -project WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination 'id=<UDID_TELEFONU>' \
  -allowProvisioningUpdates \
  DEVELOPMENT_TEAM=<TWÓJ_TEAM_ID>
```

Podpisy: automatyczne zarządzanie + Twój Development Team (konto deweloperskie →
profil roczny; darmowe Apple ID → 7 dni). Bundle id musi być zaakceptowany dla
konta.

### 5. Uruchom agenta (bez xcodebuild przy starcie)

W farmie pre-instalujemy WDA i uruchamiamy go szybko przez go-ios (pomijamy
~15 s narzutu `xcodebuild`). iOS 17+ wymaga tunelu:

```bash
sudo ios tunnel start                       # iOS 17+, jako usługa/root
ios runwda --udid=<UDID>                     # uruchamia WDA (i nasz serwer)
ios forward 8300 8300 --udid=<UDID>          # host:8300 → telefon:8300
```

### 6. Pierwszy test — „czy w ogóle wstrzykuje"

```bash
node packages/ios-agent/host/thin-input-client.mjs info
node packages/ios-agent/host/thin-input-client.mjs tap 100 200
node packages/ios-agent/host/thin-input-client.mjs swipe 200 600 200 200 300
```

`info` powinno oddać rozmiar ekranu; `tap`/`swipe` — poruszyć ekranem telefonu.
To jest bramka: jeśli to działa, technika jest potwierdzona i można mierzyć
opóźnienie oraz rozbudowywać.

## Pomiar opóźnienia (sedno całej roboty)

Zmierz to samo dwiema drogami i porównaj:

1. **Nasz kanał**: `tap` przez `thin-input-client` → czas do reakcji na ekranie
   (na nagraniu podglądu, licząc klatki).
2. **Zwykłe WDA (HTTP)**: ten sam tap przez `POST /session/.../wda/tap` → czas do
   reakcji.

Różnica to zysk z ominięcia HTTP + quiescence. Uczciwie: „milisekundy" dotyczą
**wstrzyknięcia na urządzeniu**. Odczuwalna pętla i tak jest zdominowana przez
**wideo + sieć** (zdalny serwer = skok WAN) — dlatego najpierw dopnij szybki
podgląd (CoreMediaIO), potem oceniaj czujność sterowania.

## Gdy nie linkuje / nie działa

- **Nieznane symbole `XCPointerEventPath`/`XCSynthesizedEventRecord`** przy
  budowaniu → sygnatury drgnęły między wersjami Xcode. Porównaj z
  `PrivateHeaders/XCTest/` w Twoim forku WDA i skoryguj deklaracje w
  `FBFastInputServer.m` (są tam zebrane w jednym miejscu na górze).
- **`eventSynthesizer` zwraca nil** → sprawdź, czy serwer startuje w procesie
  runnera (nie w osobnym), po tym jak WDA już wstał.
- **`tap` nic nie robi, brak błędu** → prawdopodobnie zła orientacja/punkty; na
  v0 zakładamy portrait. Zweryfikuj `info` i mapowanie punktów.
- **Połączenie odrzucone** → brak `ios forward` albo tunel iOS 17+ nie stoi.

## Integracja z providerem (później)

`host/thin-input-client.mjs` eksportuje `ThinInputClient` — to jest
`WejscieBackend` z `notes/pl/ios-support.md` §5. Provider iOS trzyma jedną instancję
na telefon (jeden worker = jedno połączenie), a front mapuje gesty myszy/dotyku na
`tap`/`swipe`/`press` (współrzędne wideo → punkty ekranu przez `info`). Zimna
ścieżka (drzewo elementów, launch, zrzut) idzie równolegle przez HTTP WDA.
