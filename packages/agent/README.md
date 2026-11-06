# MDF Agent

Strażnik połączenia adb, działający **na telefonie**. Istnieje dla jednego
przypadku, w którym komputer jest bezradny: gdy adb przestaje działać, host
nie ma czym wysłać polecenia naprawy.

## Jak działa

Farma co minutę dotyka pliku na telefonie — tym samym kanałem, o który chodzi:

```
/sdcard/Android/data/dev.mdf.agent/files/heartbeat
```

Agent patrzy wyłącznie na czas modyfikacji. Brak zmian przez pięć minut znaczy
„adb nie działa", niezależnie od przyczyny. Wtedy przełącza `ADB_ENABLED`
(0 → przerwa → 1), co restartuje `adbd` i wymusza ponowną enumerację USB.

Sprawdzanie stanu USB zamiast pliku nie zadziała: z wnętrza Androida widać
najwyżej, że USB jest skonfigurowane z funkcją adb, a zawieszony transport
wygląda wtedy identycznie jak sprawny.

## Dlaczego aplikacja, a nie skrypt przez adb

Sprawdzone na żywo: proces odczepiony przez `setsid` **nie przeżywa** restartu
`adbd`. Skrypt wyłączyłby debugowanie i nie miał czym włączyć go z powrotem —
telefon wymagałby ręcznego klikania w Ustawieniach. Proces aplikacji nie jest
dzieckiem `adbd`, więc dokańcza robotę.

Do tego dochodzi siatka bezpieczeństwa: alarm ustawiany **przed** wyłączeniem
włącza debugowanie po 20 s, nawet gdyby proces agenta zginął w międzyczasie.

## Budowanie i instalacja

```bash
./build.sh                      # wymaga Android SDK (build-tools + platforma)

adb -s <serial> install -r build/mdf-agent.apk
adb -s <serial> shell pm grant dev.mdf.agent android.permission.WRITE_SECURE_SETTINGS
adb -s <serial> shell am start -n dev.mdf.agent/.StatusActivity
```

Uprawnienie `WRITE_SECURE_SETTINGS` nadaje się **raz**, przez adb — czyli
wtedy, gdy połączenie jeszcze działa. Bez niego agent wystartuje, ale nie
będzie miał czym naprawiać i powie to wprost w powiadomieniu.

Budowanie idzie bez Gradle: aplikacja ma cztery klasy i zero zależności, więc
wołamy `aapt2`, `javac`, `d8`, `zipalign` i `apksigner` wprost. Klucz podpisu
powstaje raz i zostaje w `mdf-agent.keystore` — nowy oznaczałby konieczność
odinstalowania agenta z każdego telefonu.

## Sprawdzone na żywo

```
19:03:19  agent:  Cisza 449 s — restartuję adbd
17:03:19  farma:  device → offline → removed
19:03:22  agent:  Debugowanie włączone z powrotem
17:03:22  farma:  offline → authorizing → device
19:03:54  agent:  Siatka bezpieczeństwa: debugowanie włączone
```

Przerwa: trzy sekundy, bez udziału człowieka i bez pomocy komputera.
