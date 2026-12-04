# Dreaming V2.1 — D2-0

Rozpoznanie i kontrakt do odbioru z 4 grudnia 2026 r. Baza `ai-rv-2`: `c4911af7340423781617c00913adaa044eba7691`, zgodna z `git ls-remote origin refs/heads/ai-rv-2`. Zawiera RUNTIME JSON FIX (`c38f2b5`), MEMORY REPAIR UI 1 (`43e3c75`) i poprawkę CI (`c4911af`). GitHub CI ma zielone zadania frontend i Rust. Zielony Release Windows potwierdza zbudowanie artefaktu. Zob. [CI](https://github.com/lukeskytorep-bot/AI-RV-Harness/actions/runs/47330889884) i [Release Windows](https://github.com/lukeskytorep-bot/AI-RV-Harness/actions/runs/47337881273).

## Ścieżki integracji na tej bazie

| Obszar | Implementacja i granice |
|---|---|
| Źródła i zakres | `src/dreaming/sources.ts`, `sourceHistory.ts`, `prepare.ts`, `preparationContract.ts`. Powiązanie z aktywnym Viewerem w `src/aiCenter/viewerIdentitySelection.ts` i `viewerIdentityRoute.ts`. Porównywać dokładne `modelRoute` z zapisanym snapshotem oraz istniejącą trasę i poświadczenie Viewera. Normalizacja bazowego URL pozostaje odrębna. |
| Preflight i generowanie | `src/dreaming/attemptExecution.ts`, `src/providers/{capacityPreflight,inputTokenEstimate,outputRecovery,operationResourceProfiles,requestExecutor}.ts`. Discovery/metadane są odczytem. Rezerwacja tylko po pozytywnej kontroli złożonych wiadomości, aktywnego scope, lease, wersji i slotu. `ollama_cloud` ma obecnie odmowę w tym preflight. OpenRouter wymaga świeżo potwierdzonego pasującego routingu i pełnego budżetu. |
| Review i pamięć | `src/dreaming/{review,reviewExecution,lexicon,responseJson,memoryExecution,memoryProposals,memoryReplyGuard}.ts`. Ponownie użyć istniejących ścieżek kompresji `renderFieldGuideCapacityRetry` i `renderViewerNotesCapacityRetry` oraz walidatorów `src/aiCenter/memoryValidation.ts`. Oba formatery już wyliczają cel `floor(0.9 × C)`. |
| Rejestr i granica SQLite | `src/dreaming/run.ts`, `src/storage/{dreamingRuns,dreamingSettlement}.ts`, `src/storage/contracts/dreamingRepository.ts`, `src/storage/sqlite/{dreamingRunStore,dreamingMemoryStore}.ts`. Nazwane operacje przez `src/storage/{databaseWriteOperations,databaseNative}.ts` do `src-tauri/src/database.rs`. D2-1 dodaje kontrolę wersji, kluczy i limitów po obu stronach, używa atomowej transakcji i pozostawia ochronę append-only z 042. |
| Browser | `src/storage/browser/{dreamingRunStore,dreamingMemoryStore,dreamingMemoryStorage}.ts`: wspólny Web Lock oraz pojedyncza publikacja atomowego zapisu obejmująca rejestr, FG i VN. Nowe klucze hipotez muszą uczestniczyć w tej samej publikacji z walidacją integralności i testem quota. |
| Migracja i backup | Ostatnia migracja to `src-tauri/migrations/044_dreaming_preparation.sql`. Następna na tej bazie to **045**, bez zmian 041–044. Rejestr w `src-tauri/src/migrations.rs`, kontrola integralności i kopii wewnętrznych/przenośnych w `src-tauri/src/storage.rs` (`validate_sqlite_database`, `backup_database_before_migrations`, `restore_backup`, `restore_portable_backup`), integracja komend przez `src-tauri/src/lib.rs`. Zaktualizować `src-tauri/src/ux_data_compatibility.rs` i obie bramki `scripts/verify-{ux-data-compatibility,v0.7.14-release-gate}.mjs`. Zweryfikować purge źródeł i zakresu razem z testami odtwarzania kopii. |
| Odczyt i interfejs | `src/dreaming/history.ts`, `src/exports/dreaming.ts`, `src/features/aiCenter/DreamingPanel.tsx` i jego CSS. Wersjonowany eksport ze sprawdzeniem spójności revision i dotychczasową redakcją danych trasy/poświadczeń. V2 bez wejścia w działającym UI do czasu integracji. |

## Zapis wersji i integralność

- V1 zachowuje istniejące rekordy i dokładną formułę `SHA-256(JSON.stringify(snapshot))`, parser, checkpointy, odtworzenie i eksport. Limit wynosi maksymalnie 12 slotów. Migracja zakłada obiekty V2 i reguły graniczne bez przepisywania dotychczasowych snapshotów lub receipt. Odmowa mutacji przy nieznanej wersji, z możliwością odczytu diagnostycznego.
- Dla nowego V2 obowiązują `snapshot.version: 2` i `preparation.version: 2`, z osobnymi `reviewProtocol: 1`, `reflectionProtocol: 2` i `reconsiderationProtocol: 2`. Numer Review określa schemat odziedziczonej odpowiedzi. Reguła normalizacji V2 ma własną wersję i nie zmienia odtwarzania V1. Nowy snapshot zawiera obowiązkowy katalog hipotez, łącznie z pustym katalogiem o rewizji 0, i hashe powiązanych zasobów.
- Kanoniczne artefakty V2 zapisywać jako kompaktowy JSON UTF‑8, z rekurencyjnie sortowanymi kluczami obiektów według porządku jednostek UTF‑16 i bez zmiany kolejności tablic ani wartości stringów. Tekst serializuje ECMAScript JSON; hash zapisanych bajtów SHA‑256 w postaci małych liter hex. Rust może sprawdzić hash zapisanych bajtów bez własnego formatowania liczb, a struktura podlega odrębnej walidacji. Raw receipt zachowuje oryginalną treść i osobny hash. Puste pole obowiązkowe, brak pola i pusty katalog mają odrębne znaczenie. Format i przypadki z Unicode, ucieczkami i liczbami utrwalić wspólnymi fixture TS/Rust przed zastosowaniem do danych.
- Limity długości pól hipotez liczyć jako punkty kodowe Unicode, z odmową dla samotnych surogatów w znormalizowanych danych. Limity serializowanych snapshotów i receipt liczyć w bajtach UTF‑8, z istniejącą granicą 2 000 000 bajtów w każdym miejscu już objętym tym ograniczeniem. Surowa odpowiedź zostaje zapisana zgodnie z kontraktem receipt nawet przy odmowie walidacji treści. Po próbie normalizacji kontrolować ponownie wszystkie pola, źródła, limity i zgodność planu.
- Klucz katalogu to `(profileId, viewerId, modelRoute, sessionLanguage)`. Wspólny Field Guide oznacza wybór PL **albo** EN. Hipotezy pozostają w języku sesji i trasie. Zgodność transakcji wiąże ten klucz, rewizję/hash katalogu, dokładny plan/receipt, lease i wersje dokumentów. Potwierdzenie promocji powstaje razem z aktywacją wersji FG albo VN. Ponowienie po utracie ACK zwraca wcześniej zapisane rozliczenie.
- Robocze hipotezy zostają wewnątrz Dreaming. Oddzielny magazyn obejmuje maks. 32 aktywne hipotezy, 8192 szac. tokenów zwartego katalogu wysyłanego modelowi (włącznie z indeksem do 16 terminalnych wpisów), do 8 nowych kandydatów na przebieg. Historia i oceny pozostają poza katalogiem przekazywanym modelowi. Przy przepełnieniu nie przycinać automatycznie.
- Parser V2 przechowuje oryginalny receipt przed jednoznaczną normalizacją BOM, pojedynczej otoczki fenced JSON, końcowych przecinków i udokumentowanego przypadku `content`. Odrzuca zduplikowane klucze z uwzględnieniem escape oraz ucięte odpowiedzi. Każda próba transportowa, walidacyjna i pojemnościowa współdzieli ten sam drugi slot, a normalizacja nie kosztuje generowania. Duży diff jest informacją do oceny.

## Budżet przedstawiony do odbioru

| Operacja | Liczba tur | Wyjście slot 0 / 1 | Maksymalny przyjęty materiał |
|---|---:|---:|---:|
| Review | 1–4 | 32 768 / 49 152 | 2 048 |
| Reflection | 1 | 32 768 / 49 152 | 4 096 |
| Reconsideration | 1 | 32 768 / 49 152 | 8 192 |
| Field Guide | 0–1 | 32 768 + C / 49 152 + C | pojemność FG |
| Viewer Notes | 0–1 | 32 768 + C / 49 152 + C | pojemność VN |

Prosty przebieg V2 ma 5 generowań, a przebieg z jedną turą Review i bez zadań FG/VN ma 3. Maksimum to 16 trwałych rezerwacji generowania, włączając wspólny drugi slot każdej tury. Limity V1 wynoszą odpowiednio 3 i 12 dla prostego pełnego przebiegu i maksymalnej liczby slotów. Kontrakt zasobów i jego aktywacja podlegają zatwierdzeniu przez właściciela.

Model wymiarowania z pakietu audytu korzysta z rzeczywistych plików słownika PL/EN oraz z syntetycznych tekstów. Zestaw CSV obejmuje 24 kombinacje języka, trybu, liczby sesji i długości materiału, po 6 ścieżek każda, w tym osobne Review synthesis. Wariant przykładowy niżej to PL z pełnym słownikiem i etapem Reconsideration. Osobno ujęto wejście (w pliku CSV), wyjście i rezerwę kontekstu. Pojemność FG/VN przyjęto odpowiednio 2048/1024, zapas instrukcji 4096, rezerwę kontekstu 1024, rezerwę diagnostyki 2048, rozmiar naprawianej odpowiedzi równy pełnemu limitowi slotu 0. Tryb pojęć szacuje trzy odczyty po 4096 i zapas katalogu 4096. To obliczenia projektowe według obecnego wzoru estymatora, z przyjętymi rezerwami, przed zbudowaniem formatterów V2.

| Sesje | Znaki tekstu na sesję | Bajty tablicy źródeł | Kontekst z pierwszym wyjściem | Kontekst z drugim wyjściem |
|---:|---:|---:|---:|---:|
| 10 | 4 096 | 48 061 | 95 944 | 147 144 |
| 20 | 4 096 | 96 141 | 109 909 | 161 109 |
| 30 | 4 096 | 144 221 | 123 873 | 175 073 |
| 10 | 18 000 | 206 061 | 141 629 | 192 829 |
| 20 | 18 000 | 412 141 | 201 278 | 252 478 |
| 30 | 18 000 | 618 221 | 260 927 | 312 127 |

W tym przykładzie 128 000 kontekstu wystarcza dla pierwszego żądania Reconsideration dla 30 krótszych sesji, ale cała ścieżka powinna zostać odrzucona już w Dry Run ze względu na wymagania slotu 1. Dla 30 dłuższych sesji 256 000 nie wystarcza nawet dla pierwszej próby. Podział Review na partie może pomóc tylko dla Review. Reflection i Reconsideration mają otrzymać pełny aktualny materiał. W D2-2 odwzorować wszystkie ścieżki i limit transportu na rzeczywistych PL/EN formatterach, użyć centralnego preflight i porównać obliczenia z serializowanymi wiadomościami. Przy runtime ocenić dokładne wejście drugi raz. Pełna odpowiedź do naprawy, która nie mieści się w kontekście lub granicy transportu, pozostaje w historii w ramach istniejącego kontraktu, z trwałą przyczyną odmowy kolejnego wywołania. Bez cichego cięcia, obniżenia budżetu ani przełączenia na V1.

## Weryfikacja i kolejność prac

Smoke V1 wykonano lokalnie z symulowanym transportem. Pakiet regresji obejmuje 10/20/30 źródeł w obu trybach słownika, naprawę pojemności, przekazanie dokładnego rozliczonego FG do VN, pomyłki pola dokumentu, restart, konflikt i odtwarzanie w SQLite i Browser. Płatnych wywołań 0. Rzeczywista aplikacja Windows, test dwóch okien i provider pozostają do odbioru wykonawczego. D2-0 nie instaluje migracji, nie zmienia kodu i nie dodaje trybu V2 w UI. Następny etap po odbiorze to D2-1 (magazyn, transakcje, backup i sloty). Załączona makieta rozmów telepatycznych dotyczy osobnej dostawy CLEAN/Telepathy. Jej punkty integracji to `TelepathicExchangePanel.tsx`, `TelepathicTrainingPanel.tsx`, `TelepathicSetupStep.tsx` i `TelepathicHistory.tsx`; zmiany telepatii są poza D2.
