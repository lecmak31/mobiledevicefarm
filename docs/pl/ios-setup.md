# Instalacja iOS — krok po kroku

[English](../en/ios-setup.md) · **Polski**

Konkretny przewodnik, jak podłączyć iPhone'a do farmy. Projekt/uzasadnienie jest
w [wsparcie-ios.md](ios-support.md) — tutaj tylko **co zrobić**.

Najpierw postaw rdzeń farmy (serwer+web) wg `README.md` → „Install on a new
machine". iOS to **dodatkowy provider na Macu**.

## Wymagania

- **macOS + Xcode** (do zbudowania WebDriverAgent).
- **go-ios** w PATH (`brew install go-ios` lub z repo).
- iPhone z **Developer Mode ON** (Ustawienia → Prywatność i bezpieczeństwo →
  Tryb programisty), odblokowany, zaufany dla tego Maca.
- **Apple Team** (do podpisu WDA). Darmowy „Personal Team" wystarcza do testu
  (cert ważny **7 dni**); do stałej farmy — płatne konto dev.

## Kroki

### 1. Zaloguj Apple ID w Xcode
Xcode → Settings → Accounts → „+" → Apple ID → zaloguj.
Bez tego build podpisze się błędem **„No Account for Team …"**.

### 2. Ustal swój Team ID
```bash
defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier
```
Szukaj `teamID` przy swoim „(Personal Team)". **To NIE jest** wartość w nawiasie
z `security find-identity` — tam jest nazwa certyfikatu, nie Team ID.

### 3. Przygotuj projekt WebDriverAgent
To repo zawiera tylko **nasz dodatek** (`FBFastInputServer`) + skrypt, nie cały
WDA. Sklonuj oficjalny WDA i nałóż dodatek:
```bash
git clone https://github.com/appium/WebDriverAgent /ścieżka/WebDriverAgent
packages/ios-agent/scripts/apply-to-wda.sh /ścieżka/WebDriverAgent
```
(Skrypt wymaga `ruby` + gem `xcodeproj`: `gem install --user-install xcodeproj`.)

### 4. Uzupełnij lokalny `.env`
```
WDA_TEAM=<Twój Team ID z kroku 2>
WDA_BUNDLE=com.mobiledevicefarm.wda
WDA_PROJECT=/ścieżka/WebDriverAgent/WebDriverAgent.xcodeproj
```

### 5. Uruchom farmę z providerem iOS
`farm.sh` domyślnie **nie** startuje provider-ios — podaj go jawnie (także przy
`stop`):
```bash
MDF_SERVICES="server provider provider-ios" ./ops/farm.sh start prod
```

### 6. Zero-touch install WDA
Po wpięciu telefonu provider sam zbuduje + podpisze + zainstaluje WDA
(`xcodebuild test`, ~kilka min; potem lekkie `ios runwda`). W logu:
`~/Library/Logs/mdf/provider-ios.log`.

### 7. Zaufaj certyfikatowi na telefonie
Przy pierwszym uruchomieniu iOS odmówi startu niezaufanej appki. Na iPhonie:
**Ustawienia → Ogólne → VPN i zarządzanie urządzeniem → (aplikacja dewelopera)
→ Zaufaj**. Przy darmowym teamie trzeba to powtórzyć **po każdym rebuildzie**.

Gotowe — urządzenie pojawi się na liście, podgląd i sterowanie działają.

## Typowe błędy

| Objaw | Przyczyna | Fix |
|---|---|---|
| `No Account for Team "XXX"` | brak Apple ID w Xcode albo zły Team ID | krok 1 i 2 |
| `failed to get PID: pidFromResponse` | certyfikat niezaufany na telefonie | krok 7 (Zaufaj) |
| `WDA project not found` | brak `WDA_PROJECT` / zły path | krok 3 i 4 |
| Urządzenie nie widoczne, port 27905 głuchy | provider-ios nie wystartował | krok 5 (`MDF_SERVICES`) |
| WDA pada w nocy co ~16 min („lost connection to testmanagerd”) | Mac zasypia | nadzorca trzyma Maca w czuwaniu (`caffeinate`); sprawdź, czy nie ustawiono `MDF_ALLOW_SLEEP=1` |
| „cannot install, set WDA_TEAM" | puste `WDA_TEAM` wyłącza zero-touch | krok 4 |

## Uwagi

- **Sterowanie (tap/swipe/press) idzie przez WDA** (`/actions`) — pewne na iOS 18
  i iOS 27. (Eksperymentalny „FastInput" na 8300 jest niezweryfikowany; nieużywany
  do wejścia.)
- **Podgląd**: domyślnie **MJPEG** z WDA (równo tempowany, płynny; front `<img>`).
  Natywny **H.264** przez USB (CoreMediaIO, wyższe fps) jest opcjonalny — włącz
  `IOS_VIDEO=1` w `.env`. Na części sprzętu H.264 przycina „na klatkach", dlatego
  nie jest domyślny; front i tak spada na MJPEG, gdy natywny nie daje klatek.
- **Gęstość**: ~10 telefonów na jednego Maca (każdy: tunel go-ios + WDA + porty).
- Firmowy/płatny team i stały Mac: zob. [przeniesienie-ios.md](ios-relocation.md).
