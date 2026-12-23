# Zdalne debugowanie telefonu Android (adb + Android Studio)

[English](../en/android-remote-debug.md) · **Polski**

Dev na swoim laptopie podłącza się po sieci do telefonu farmy i pracuje jak
lokalnie: `adb install` debug-buildu, `adb logcat`, `adb shell`, `adb forward`
i **attach debuggera z Android Studio / IntelliJ** (JDWP). Pod spodem jest most
TCP↔USB (adbkit `createTcpUsbBridge`) — „głupi" proxy protokołu adb, więc niesie
wszystko, co rozumie adbd, bez specjalnego kodu per funkcja.

## Jak się podłączyć
1. **Zarejestruj klucz adb** — wklej zawartość `~/.android/adbkey.pub`
   (Windows: `%USERPROFILE%\.android\adbkey.pub`, macOS/Linux: `~/.android/`)
   w ustawieniach konta (`POST /user/adb-keys`). Plik powstaje po pierwszym
   starcie serwera adb (`adb devices`). **Android Studio używa tego samego
   klucza** co CLI — jedna rejestracja wystarcza. Po regeneracji klucza wklej ponownie.
2. **Przejmij telefon** (sesja) i włącz zdalny debug — UI albo
   `POST /devices/:serial/remote-debug/enable`. Dostajesz gotowe
   `adb connect <host>:<port>`.
3. `adb connect <host>:<port>` → telefon pojawia się w `adb devices` i w Android
   Studio (Run/Debug → wybierz urządzenie, „Attach debugger to Android process").

## Co działa, a co nie
Działa: `adb shell`, `adb logcat`, `adb install` (debug-build), Run/Debug z AS,
**attach debuggera (JDWP)**, debug natywny (lldb/gdbserver), `adb forward`
(Flutter VM, lokalne usługi urządzenia).

**NIE działa `adb reverse`** — i nie da się tego naprawić w moście. adbd otwiera
połączenia zwrotne do *swojego* transportu, czyli do localhostu **providera**, nie
Twojego laptopa; komenda zwraca `OKAY`, ale ruch nigdy nie trafia do Ciebie.
Dotyka Metro/React Native (`adb reverse tcp:8081`) i lokalnych backendów na
laptopie. Obejście: jeśli jesteś z telefonem w tej samej sieci, wskaż usłudze
adres LAN laptopa zamiast `reverse`.

## Wymagania sieciowe
Most to **surowy adb po TCP** — **odwrotne proxy TLS z `docs/pl/https.md` go NIE
przenosi**. Potrzebujesz bezpośredniego dostępu L4 (TCP) do providera na porcie
z komendy `adb connect` (domyślnie zakres od 28100). Za NAT/VPN ustaw na
providerze `EXTERNAL_HOST` na adres faktycznie osiągalny z Twojej sieci.

## Utrzymanie sesji i sprzątanie
- **Otwarte połączenie `adb` liczy się jako praca** — debug stojący na
  breakpoincie (cisza w adb) nie zostanie ubity limitem bezczynności. Jest jednak
  twardy limit (`REMOTE_DEBUG_MAX_HOLD_MS`, domyślnie 8 h) na zapomniane
  `adb connect`, po którym telefon wróci do puli.
- **Przy zwolnieniu telefonu farma sprząta** — odinstalowuje aplikacje spoza
  migawki z chwili przejęcia, w tym **Twój debug-build**, i robi `force-stop`.
  To oczekiwane między testerami; pamiętaj, że zwolnienie = utrata wgranego buildu.

## Diagnostyka
`GET /devices/:serial/remote-debug/status` pokazuje `port`, liczbę otwartych
połączeń, `lastConnectionAt`/`lastRemote` i liczbę dopuszczonych kluczy —
pozwala odróżnić „zapora blokuje" (0 połączeń mimo prób) od „zły klucz"
(odrzucenia widoczne w logu providera). Jeden telefon = jedno konto trzymające
sesję; dwa laptopy tego samego konta mogą się podłączyć równolegle, cudzy klucz
w czasie Twojej sesji — nie.
