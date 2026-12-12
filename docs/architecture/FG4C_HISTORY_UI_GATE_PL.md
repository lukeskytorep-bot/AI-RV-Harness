# FG-4C: bezpieczne rozdzielenie Dreaming 052/053 w produkcyjnym panelu

Status: REVIEW ONLY. To nie jest kompletne FG-4 ani paczka instalacyjna.

## Zmiana rzeczywistego UI

`DreamingPanel` odczytuje potwierdzony kontrakt pamięci przez `getFieldGuideStorageContractVersion` przed zamontowaniem starych hooków historii Dreaming. Kontrakt 052 korzysta z istniejącego panelu bez zmian; 053 korzysta z `SingleDreaming053Panel`. Błąd sprawdzenia kontraktu blokuje oba warianty, zamiast kierować bazę 053 do starszego writera. Zmiana profilu/Viewera resetuje stan komponentu 053.

Panel 053 odpytuje readonly `listSingleDreaming053` i `listLegacyDreaming053` po identyfikatorach profilu i Viewera. Wyświetla wersję protokołu, datę, status, rewizję, epokę oraz SHA nowego przebiegu, a także metadane zapisanych przebiegów historycznych w trybie readonly. Nie importuje historycznych writerów ani nie rozpoczyna operacji na modelu. Historia jest odświeżana z kontrolą życia komponentu.

## Kontrola danych

`SqliteSingleDreaming053Store.list` wymusza zakres, limit, `fieldGuideContractVersion=2` i ponownie odczytuje wszystkie wyniki przez istniejącą walidację pełnego SHA snapshotu. `listLegacy` odczytuje historyczne V1/V2 bez wywoływania starych writerów, sprawdza profil i Viewera oraz SHA. Niewłaściwy kontrakt, niespójny hash albo błędny format są odrzucane. Obie publiczne funkcje repozytorium działają dopiero po odczycie znacznika migracji 053, ich adapter nie ma operacji zapisu.

## Przeprowadzone testy

- 10 istniejących skryptów regresyjnych FG-4A/B/B2/B3/B4/B5: exit 0.
- Nowy skrypt `verify_fg4c_native_history.cjs`: rzeczywisty Node SQLite in-memory, dwie tożsamości, wykluczenie historycznych przebiegów z listy kontraktu 2, widoczność 052 w osobnej liście, odmowa przy zmianie hashy, brak wywołań write.
- Wszystkie zmienione pliki TS/TSX: transpile bez błędów składni.
- **Pełny typecheck niezaliczony**: `tsc -p tsconfig.app.json --noEmit` kończy się błędem `Cannot find type definition file for 'vite/client'`; brak `node_modules`. Samo `tsc --noEmit` na głównym tsconfig references nie stanowi testu aplikacji.
- Rust/Tauri/Cargo, IPC, rzeczywiste odtworzenie i Windows CI niewykonane.

## Co blokuje FG-4

1. Produkcyjne przygotowanie V1/V2 pod kontrakt 2: pełny preflight źródeł, limitów i providera wewnątrz ownership, zamrożone po Reveal source bundles, V2 hypothesis catalog/history. Stary `prepareDreaming/prepareDreamingV2` celowo odmawia na 053.
2. Pełny przebieg wieloetapowy: review, READ, reflection/reconsideration V2, walidacja wyników, zapisy attempt/retry, STOP, Resume i analiza hipotez. Obecny `executeSingleDreaming053ProviderSegment` to tylko pojedynczy zatwierdzony segment i oczekuje zewnętrznego validatora.
3. UI Start/Resume oraz pełna karta historii wykonania 053. Obecny panel pokazuje rekordy readonly i **celowo nie udostępnia Start/Resume**. Historyczne 052 przebiegi są widoczne readonly, ale wznowienie nie zostało przełączone na kompatybilny writer.
4. Fenced native settlement `updated` i V2 hypothesis settlement, rollback między etapami FG/VN, cross-process, lifecycle startup/restore. Brak dowodu z natywnego Tauri.

Nie wolno usuwać blokady Start/Resume 053 wyłącznie dlatego, że widok historii działa. Nie otwierać ponownie FG-1, faz migracji 053 ani Viewer Notes bez konkretnej regresji.
