# Farma po https

[English](../en/https.md) · **Polski**

Bez tego obraz telefonu zobaczy wyłącznie przeglądarka na maszynie, na której
farma stoi. Z innego komputera czy telefonu podgląd nie ruszy - i nie jest to
ustawienie farmy, tylko reguła przeglądarek.

## Dlaczego

Podgląd dekoduje obraz w przeglądarce (WebCodecs). Ten mechanizm jest dostępny
**wyłącznie w bezpiecznym kontekście**: przez https albo przez `localhost`.
Zmierzone:

```
http://localhost:28000        secureContext=true    VideoDecoder=true
http://192.168.1.123:28001    secureContext=false   VideoDecoder=false
```

Z tego samego powodu po zwykłym http nie działa schowek - kopiowanie polecenia
`adb connect` i tokenów API.

Certyfikat wystawiamy **na adres IP**, nie na nazwę. Dzięki temu nie potrzeba
domeny, wpisu w DNS ani zgody administratora sieci. Ceną jest to, że adres musi
być stały: po zmianie IP certyfikat przestanie pasować.

## Na maszynie z farmą - raz

```bash
./ops/cert.sh 192.0.2.10        # adres, pod którym farma jest widoczna w sieci
```

Skrypt tworzy własny urząd certyfikacji (`var/tls/ca.crt`, ważny 10 lat)
i certyfikat farmy (`var/tls/farm.crt`, ważny 825 dni - tyle najwyżej akceptują
urządzenia Apple). Urząd zostaje między wywołaniami: raz zainstalowany na
telefonach działa dalej, gdy certyfikat farmy trzeba wydać na nowo.

Do `.env`:

```bash
TLS_CERT=/pełna/ścieżka/mobiledevicefarm/var/tls/farm.crt
TLS_KEY=/pełna/ścieżka/mobiledevicefarm/var/tls/farm.key
```

I przeładowanie farmy:

```bash
./ops/install.sh          # tylko w trybie prod: przebudowuje program
./ops/farm.sh restart
```

W trybie `prod` farma uruchamia ZBUDOWANY program, więc samo wgranie kodu nic
nie zmienia - trzeba przebudować. `restart` bez argumentów przeładowuje też
nadzorcę, co jest istotne po każdej zmianie w `ops/farm.sh`.

Od tej chwili:

- interfejs i API stoją pod `https://192.0.2.10:28001`,
- obraz telefonów idzie po `wss://` na tych samych portach co dotąd -
  provider rozpoznaje to sam po obecności certyfikatu i tak ogłasza adres
  przeglądarkom.

W dzienniku providera przy starcie stoi wtedy linia
`Adres strumieni podawany przeglądarkom  strumienie: "wss (szyfrowane)"`.
Jeśli mówi `ws (bez szyfrowania)`, certyfikat do providera nie dotarł.

## Co wysyłasz nowej osobie

Jeden adres - stronę z certyfikatem, która stoi po zwykłym http obok farmy:

```
http://192.0.2.10:28099
```

Jest tam przycisk pobierania certyfikatu, kroki dla każdego systemu i odnośnik
do farmy. Kto certyfikat już ma, zostanie z każdego innego adresu przekierowany
prosto na farmę i tej strony nawet nie zobaczy.

Ta strona musi stać po http, bo ktoś bez certyfikatu nie otworzy niczego po
https - a certyfikat leży właśnie na farmie. Wstaje razem z TLS-em i sama się
wyłącza, gdy farma stoi po http.

## Na każdym urządzeniu - raz

Plik `var/tls/ca.crt` trzeba wgrać na urządzenia, z których ktoś będzie
korzystał z farmy. To jedna operacja na urządzenie, na stałe.

- **macOS** - dwuklik w plik, w Pęku kluczy ustaw „Zawsze ufaj".
- **Windows** - dwuklik, „Zainstaluj certyfikat" → „Zaufane główne urzędy
  certyfikacji".
- **Android** - Ustawienia → Bezpieczeństwo → Szyfrowanie i dane logowania →
  Zainstaluj certyfikat → Certyfikat CA. Telefon pokaże ostrzeżenie; to normalne
  przy własnym urzędzie.
- **iPhone** - plik instaluje się jako profil, a potem OSOBNO trzeba go włączyć:
  Ustawienia → Ogólne → Informacje → Ustawienia zaufania certyfikatów. Bez tego
  drugiego kroku nie zadziała, a system o nim nie przypomni.
- **Firefox** - ma własny magazyn certyfikatów i nie patrzy na systemowy.
  Ustawienia → Prywatność i bezpieczeństwo → Certyfikaty → Wyświetl certyfikaty
  → Organy → Importuj.

## Sprawdzenie

Najpierw na maszynie z farmą - to rozdziela błąd konfiguracji od błędu sieci:

```bash
curl -sk https://localhost:28001/healthz    # ma odpowiedzieć
curl -s  http://localhost:28001/healthz     # ma NIE odpowiedzieć
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:28099/   # 200
curl -s http://localhost:28099/ca.crt | openssl x509 -noout -subject
```

Zamiana ról http i https to jedyny potrzebny dowód, że certyfikat został
wczytany. Jeśli `http` dalej odpowiada, farma stoi po staremu - sprawdź, czy
ścieżki w `.env` są PEŁNE i czy usługi faktycznie przeładowano.

Dopiero potem z telefonu: `https://192.0.2.10:28001`, dowolne urządzenie.
Obraz ma się pojawić bez żadnych dodatkowych ustawień w przeglądarce. Jeśli po
`localhost` działa, a z telefonu nie - zostaje zapora na maszynie z farmą.

- Jeśli przeglądarka ostrzega o certyfikacie - certyfikat główny nie jest
  zainstalowany albo na iPhonie brakuje drugiego kroku.
- Jeśli strona działa, a podgląd pisze o bezpiecznym połączeniu - strona idzie
  po http; sprawdź, czy adres zaczyna się od `https`.
- Jeśli podgląd wisi na „czekam na klatkę" - strona jest po https, ale strumień
  nie. Sprawdź linię o strumieniach w dzienniku providera.
- **Jeśli połączenie rwie się co kilkadziesiąt sekund** - interfejs traci
  łączność, telefony znikają z listy, żądania wracają z `ERR_CONNECTION_REFUSED`
  - to nadzorca restartuje serwer, bo pyta go o zdrowie po niewłaściwym
  protokole. Zdarza się, gdy nadzorca chodzi na starym kodzie: to długo
  działający proces bashowy i nie przeładuje zmian w `ops/farm.sh` sam z siebie.
  Zatrzymaj go i uruchom od nowa:

  ```bash
  ./ops/farm.sh stop && ./ops/farm.sh start
  tail ~/Library/Logs/mdf/nadzorca.log
  ```

  W dzienniku nie powinno przybywać linii „usługa server nie odpowiada -
  podnoszę", a uptime w `./ops/farm.sh status` ma rosnąć.

## Wariant z domeną, gdyby kiedyś była

Mając nazwę domenową i dostęp do jej DNS-a, można wziąć certyfikat z Let's
Encrypt (metodą DNS-01, więc farma nie musi być widoczna z internetu) i postawić
przed farmą odwrotne proxy. Wtedy nikt nie instaluje niczego u siebie. Provider
umie podać wtedy adres strumienia przez proxy - służy do tego
`EXTERNAL_STREAM_BASE`, np. `wss://farma.firma.pl/stream`; numer portu telefonu
dokleja się na końcu jako ścieżka, po której proxy rozpoznaje, dokąd kierować.
