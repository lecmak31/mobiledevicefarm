# Scenariusze E2E

Testy chodzą po **działającej farmie**: tym samym HTTP, którym rozmawia
przeglądarka, i prawdziwym Chrome dla części interfejsowej. Nie ma tu atrap —
chodzi o sprawdzenie, czy uprawnienia, widoczność i interfejs zgadzają się ze
sobą w prawdziwym uruchomieniu.

## Uruchamianie

```bash
./ops/farm.sh start     # farma musi działać
pnpm e2e                # wszystkie scenariusze
```

Konta administratora scenariusze biorą z `.env` (`ADMIN_EMAIL`, `ADMIN_PASSWORD`).

## Co jest sprawdzane

| plik | pytanie |
|---|---|
| `widocznosc.test.ts` | kto widzi które telefony i czy zakres trzyma się poza listą urządzeń (rezerwacje, artefakty, ostrzeżenia, analityka) |
| `uprawnienia.test.ts` | macierz „rola × trasa", w obie strony: czy ktoś sięga za daleko i czy ktoś nie może zrobić tego, do czego został powołany |
| `interfejs.test.ts` | czy ekran pokazuje dokładnie to, na co pozwala API — zakładki, lista, ślepe zaułki |
| `przeniesienia.test.ts` | przenoszenie ludzi między zespołami i telefonów między pulami — krzyżówka „gdzie widać, gdzie nie" oraz telefon zabrany spod pracującego |
| `sciezki.test.ts` | całe drogi, którymi idą ludzie: założenie konta → pierwsze logowanie → zespół → praca z telefonem → zmiany po stronie administratora |

## Dane testowe

Wszystko z przedrostkiem `e2e-` (zespoły, pule, konta) oraz urządzenia `E2E-*`.
Telefony testowe to atrapy wierszy w bazie: do sprawdzania widoczności
i uprawnień nie trzeba prawdziwego sprzętu, a **prawdziwy sprzęt nie znosi,
gdy mu się zabiera sesję w środku pracy**. Sprzątanie leci przed i po
przebiegu, więc przerwany bieg nie blokuje następnego.
