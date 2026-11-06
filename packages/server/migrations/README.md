# Migracje bazy danych

Źródłem prawdy jest `src/db/schema.ts`. Pliki w tym katalogu są z niego
generowane i **commitowane** — to one, a nie schemat, są stosowane na bazie.

## Codzienna praca

```bash
# 1. zmieniasz src/db/schema.ts
# 2. generujesz migrację
pnpm db:generate
# 3. stosujesz ją lokalnie
pnpm db:migrate
# 4. commitujesz ZARÓWNO schema.ts, JAK I powstałe pliki z migrations/
```

Wygenerowanych plików nie edytuje się ręcznie po zacommitowaniu — hash treści
trafia do tabeli śledzącej, więc zmiana pliku, który gdzieś już zastosowano,
rozjeżdża bazy między środowiskami.

## Komendy

| komenda | co robi |
|---|---|
| `pnpm db:generate` | tworzy migrację z różnicy między `schema.ts` a ostatnią migracją |
| `pnpm db:migrate` | stosuje niezastosowane migracje (krok wdrożeniowy) |
| `pnpm db:drift` | sprawdza, czy `schema.ts` zgadza się z migracjami — **do CI** |
| `pnpm db:check` | sprawdza spójność samych plików migracji |
| `pnpm db:baseline` | **jednorazowo**, patrz niżej |

`db:push` został celowo usunięty. Wygodny w dewelopmencie, ale omija migracje —
baza po `push` różni się od bazy zbudowanej migracjami i nikt tego nie widzi.

## Istniejące bazy sprzed migracji

Projekt do marca 2026 utrzymywał schemat wyłącznie przez `drizzle-kit push`.
Na takich bazach tabele istnieją, ale drizzle nie ma o nich żadnego wpisu —
`db:migrate` próbowałby wykonać `CREATE TABLE` na istniejących tabelach i padł.

Dla każdej takiej bazy **jeden raz**:

```bash
pnpm db:baseline   # oznacza obecne migracje jako zastosowane, nie rusza danych
pnpm db:migrate    # od teraz normalny tryb
```

`db:baseline` jest idempotentny i sam nic nie zepsuje: na bazie już śledzonej
i na bazie pustej nie robi nic.

Nie jest częścią `db:migrate` świadomie. Gdyby wołał się automatycznie,
wdrożenie kodu z zaległą migracją na starą bazę oznaczyłoby tę migrację jako
wykonaną, choć nikt by jej nie zastosował — i rozjazd zostałby zamaskowany
na zawsze. Z tego samego powodu `db:baseline` **odmawia** działania, gdy migracji
jest więcej niż jedna, a baza nie ma żadnego wpisu; wymusza wtedy świadomą
decyzję przez `MDF_BASELINE_ALLOW_MULTIPLE=1`.

## Wdrożenie

`db:migrate` jest osobnym krokiem przed startem aplikacji, celowo nie częścią
`buildApp()`. Przy kilku instancjach serwera każda migrowałaby równolegle.
Jeden jawny krok daje się zalogować i zatrzymać, gdy padnie.

## Co pilnuje, żeby to nie zgniło

- `pnpm db:drift` — wywala build, gdy ktoś zmieni `schema.ts` bez wygenerowania
  migracji. **Powinien stać w CI**; bez niego migracje po kilku miesiącach
  przestają odpowiadać schematowi, a wygląda, że wszystko gra.
- `tests/migrations.test.ts` — buduje pustą bazę wyłącznie migracjami
  i sprawdza tabele, kolumny, klucze obce oraz idempotencję ponownego przebiegu.
