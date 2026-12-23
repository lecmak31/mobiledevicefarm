# Provider iOS na dedykowanym Macu

[English](../en/ios-relocation.md) · **Polski**

Obsługę iOS prowadzi osobny provider (`packages/provider-ios`) na macOS - Android
działa niezależnie i bez niego. Ten dokument opisuje, co wchodzi w skład wsparcia
iOS i jak uruchomić providera na Macu z podłączonymi urządzeniami.

## Zakres

- `packages/provider-ios`: odkrywanie urządzeń, Redis, HTTP API, cykl życia WDA,
  podgląd MJPEG, nagrywanie i dziennik akcji.
- `packages/ios-agent`: dodatek FastInput do WebDriverAgent i narzędzia hosta.
- Serwer: `/api/v1/ios`, rejestracja platformy i kierowanie artefaktów do
  właściwego providera.
- Interfejs: osobny ekran iOS (aplikacje, narzędzia, sesje).
- Nadzorca: usługa `provider-ios`, wybierana przez `MDF_USLUGI`.

## Konfiguracja

Podpisywanie WDA wymaga **Apple Developer Team ID**. Ustaw go w nieśledzonym `.env`:

```dotenv
WDA_TEAM=ABCDE12345
```

`ABCDE12345` to placeholder - wpisz swój 10-znakowy Team ID (odczytasz go np.
z pola `OU` lokalnego certyfikatu Apple Development). Jawnie pusta wartość
`WDA_TEAM` wyłącza auto-instalację WDA.

## Uruchomienie na Macu z urządzeniami

Wymagane: Xcode, go-ios, iproxy i fork WebDriverAgent z dodatkiem FastInput.
Nagrywanie wymaga ffmpeg. Domyślny katalog WDA to `~/WebDriverAgent`; jeśli projekt
leży gdzie indziej, ustaw `WDA_PROJECT` na pełną ścieżkę do `WebDriverAgent.xcodeproj`
w lokalnym `.env`. Build i testy pnpm nie budują ani nie podpisują dodatku Objective-C.

```bash
packages/ios-agent/scripts/apply-to-wda.sh /sciezka/WebDriverAgent
pnpm --filter @mdf/provider-ios build
pnpm --filter @mdf/web build
MDF_USLUGI="server provider provider-ios" ./ops/farm.sh restart
```

Serwer i `provider-ios` muszą działać na tej samej maszynie: API providera nie ma
własnego logowania, więc od v0.5.3 odpowiada tylko na połączenia z localhosta
(z sieci przechodzi wyłącznie podgląd MJPEG z jednorazowym biletem). Provider na
osobnej maszynie wymagałby wspólnego tokenu - dziś nie jest obsługiwany. Opis konfiguracji:
[`packages/provider-ios/README.md`](../../packages/provider-ios/README.md). Testy na
fizycznym iPhonie/iPadzie wymagają osobnej weryfikacji po przygotowaniu WDA.
