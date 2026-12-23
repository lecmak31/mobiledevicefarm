# Reset hasła

[English](../en/password-reset.md) · **Polski**

Farma daje dwie drogi na odzyskanie dostępu, gdy ktoś zapomni hasła. Obie
kończą się tak samo: jednorazowym **kodem resetu**, który użytkownik wpisuje na
ekranie logowania w sekcji „Nie pamiętasz hasła?" i ustawia tam nowe hasło.

## Dwie drogi do kodu

1. **Kod od administratora (zawsze dostępny).** W panelu kont administrator
   wybiera „Wygeneruj kod resetu", kopiuje go i przekazuje poza pasmem (telefon,
   komunikator). Ta droga działa bez żadnej konfiguracji poczty.
2. **Kod na e-mail (samoobsługa).** Jeśli farma ma skonfigurowaną pocztę, na
   ekranie logowania pojawia się pole „Wyślij kod na e-mail". Użytkownik podaje
   adres, a kod przychodzi na skrzynkę. Adres to ten sam, którym ludzie logują
   się do farmy - więc nie trzeba niczego dodatkowo zapamiętywać.

Poczta jest wyłączona domyślnie. Dopóki jej nie włączysz, działa tylko droga
pierwsza, a pole „Wyślij kod na e-mail" się nie pokazuje.

## Właściwości kodu

- **jednorazowy** - po użyciu jest kasowany; drugi raz się nie przyjmie,
- **krótkoterminowy** - ważny 60 minut od wydania,
- wcześniejsze, niewykorzystane kody tego konta kasujemy przy wydaniu nowego,
- w bazie trzymamy wyłącznie jego skrót (SHA-256), nigdy samej wartości,
- reset podnosi *epokę hasła*, więc wszystkie dotychczasowe sesje tego konta
  (tokeny JWT) natychmiast przestają działać.

## Odporność na podsłuch istnienia konta

Zarówno `POST /auth/forgot-password`, jak i `POST /auth/reset-password` zwracają
**ten sam komunikat** niezależnie od tego, czy konto istnieje. Wysyłka maila na
nieznany adres kończy się tym samym „jeśli konto istnieje, wysłaliśmy kod" co
wysyłka na adres z kontem - endpoint nie jest wyrocznią „czy ten e-mail ma
konto". Oba endpointy mają ciasny limit zapytań (jak logowanie).

## Konfiguracja poczty

Typowy wewnętrzny przekaźnik bez uwierzytelniania i bez TLS. Funkcja e-mail
włącza się, gdy ustawione są **SMTP_HOST** i **SMTP_FROM**:

```
SMTP_HOST=smtp.example.internal
SMTP_PORT=25
SMTP_USE_TLS=false
SMTP_FROM=MobileDeviceFarm_Reporter@example.com
# SMTP_USER / SMTP_PASSWORD puste - przekaźnik nie wymaga logowania
```

| Klucz           | Domyślnie | Znaczenie |
|-----------------|-----------|-----------|
| `SMTP_HOST`     | *(puste)* | Adres przekaźnika. Puste = poczta wyłączona. |
| `SMTP_PORT`     | `25`      | Port przekaźnika. |
| `SMTP_FROM`     | *(puste)* | Adres nadawcy. Puste = poczta wyłączona. |
| `SMTP_USE_TLS`  | `false`   | `true` = połączenie od razu po TLS. Przekaźnik stoi po czystym 25. |
| `SMTP_USER`     | *(puste)* | Login do przekaźnika. Puste = bez uwierzytelniania. |
| `SMTP_PASSWORD` | *(puste)* | Hasło do przekaźnika. |

Wysyłkę obsługuje `packages/server/src/services/mailer.ts` - minimalny klient
SMTP bez zależności, celujący dokładnie w ten przekaźnik. Świadomie **nie**
robimy STARTTLS; przy `SMTP_USE_TLS=true` łączy się bezpośrednio po TLS.
