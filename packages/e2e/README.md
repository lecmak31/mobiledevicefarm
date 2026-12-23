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

Scenariusze **nie** korzystają z `ADMIN_EMAIL`/`ADMIN_PASSWORD` z `.env` (z pliku
czytane są tylko porty `PORT`/`WEB_PORT`). Każdy plik zakłada własnego
administratora `e2e-<run>-admin@example.com` wprost w bazie, serwerowym
`registerUser` (tak jak `packages/gui-tests`), z losowym hasłem, i loguje się nim
prawdziwym `POST /auth/login`. Pozostałe konta zakłada ten administrator przez
`/auth/register`, też z losowymi hasłami. Baza to ta z `DATABASE_URL` w `.env`
(czyta ją moduł serwera), więc farma i scenariusze muszą wskazywać tę samą.

Pełny katalog scenariuszy całej aplikacji (z tym, co jest automatyczne, a co
ręczne) jest w `notes/pl/e2e-scenarios.md`.

## Co jest sprawdzane

| plik | pytanie |
|---|---|
| `widocznosc.test.ts` | kto widzi które telefony i czy zakres trzyma się poza listą urządzeń (rezerwacje, artefakty, ostrzeżenia, analityka) |
| `uprawnienia.test.ts` | macierz „rola × trasa", w obie strony: czy ktoś sięga za daleko i czy ktoś nie może zrobić tego, do czego został powołany |
| `interfejs.test.ts` | czy ekran pokazuje dokładnie to, na co pozwala API — zakładki, lista, ślepe zaułki |
| `przeniesienia.test.ts` | przenoszenie ludzi między zespołami i telefonów między pulami — krzyżówka „gdzie widać, gdzie nie" oraz telefon zabrany spod pracującego |
| `sciezki.test.ts` | całe drogi, którymi idą ludzie: założenie konta → pierwsze logowanie → zespół → praca z telefonem → zmiany po stronie administratora |

## Dane testowe

Wszystko z przedrostkiem `e2e-` (zespoły, pule, konta; w nazwach kont jest
losowy identyfikator przebiegu) oraz urządzenia `E2E-*`. Przedrostki
`e2e-gui-`/`E2E-GUI-` należą do `packages/gui-tests` i sprzątanie ich nie rusza.
Numerów prawdziwych telefonów farmy (`RZCW82JZ5EK`, `00008150-001131CA1AE1401C`)
harness odmawia zapisać.
Telefony testowe to atrapy wierszy w bazie: do sprawdzania widoczności
i uprawnień nie trzeba prawdziwego sprzętu, a **prawdziwy sprzęt nie znosi,
gdy mu się zabiera sesję w środku pracy**. Sprzątanie leci przed i po
każdym pliku, więc przerwany bieg nie blokuje następnego. Konta, do których
odwołuje się dziennik zdarzeń (`audit_logs`) albo `app_settings.updated_by`, nie
dają się usunąć (klucz obcy) — są **dezaktywowane** (bez hasła, z `deletedAt`,
więc znikają z listy administratora), a wpisy dziennika zostają jako dowód.
